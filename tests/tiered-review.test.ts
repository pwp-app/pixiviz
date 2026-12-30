import assert from 'node:assert/strict';
import test from 'node:test';
import { api } from '../core/pixiv/api';
import { decisionPolicy, reviewSearch, type DecisionEnv } from '../core/pixiv/decisions';
import { art, database, local, mock } from './fixtures';

const flash = 'perplexity/pplx-decider-flash-v1.3:free';
const full = 'perplexity/pplx-decider-v1.3:free';
const hy = 'tencent/hy4.1-flash';
const deepseek = 'deepseek/deepseek-v4-flash';
const config = { OPENROUTER_API_KEY: 'test-only', DECISION_SAMPLE: '1' };
const quota = () =>
  Response.json(
    { error: { code: 429, message: 'Rate limit exceeded: free-models-per-minute' } },
    { status: 429, headers: { 'retry-after': '120' } },
  );
const decision = (scores: number[]) =>
  Response.json({
    answers: Object.fromEntries(scores.map((noul, i) => ['q' + i, { type: 'noul', noul }])),
  });
const chat = (message: object = { content: '{"block":false}' }, finish_reason = 'stop') =>
  Response.json({ choices: [{ finish_reason, message }] });

test('a free-model 429 pauses both tiers across instances and never charges for sampled searches', async (t) => {
  const { DB } = database(t);
  let now = Date.UTC(2026, 11, 1, 12);
  t.mock.method(Date, 'now', () => now);
  const models: string[] = [];
  const env = {
    ...config,
    DB,
    DECISION_PAID_DAILY_LIMIT: '3',
    request: mock((_, init) => {
      const { model } = JSON.parse(String(init.body));
      models.push(model);
      if (models.length === 1) return quota();
      return model === hy ? chat() : decision([0]);
    }),
  };
  await reviewSearch(env, 'clouds', 'a', false);
  now += 119_000;
  await reviewSearch({ ...env }, 'sky', 'b', false);
  assert.deepEqual(models, [flash]);
  await reviewSearch({ ...env }, '内衣', 'b', false);
  assert.deepEqual(models, [flash, hy]);
  now += 1_000;
  await reviewSearch(env, '内衣', 'c', false);
  await reviewSearch(env, 'sky', 'd', false);
  assert.deepEqual(models, [flash, hy, full, flash]);
});

test('daily exhaustion lasts through the UTC date and the per-minute quota is shared', async (t) => {
  const { DB } = database(t);
  let now = Date.UTC(2026, 11, 1, 11);
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  const env = {
    ...config,
    DB,
    request: mock(() => {
      calls++;
      return calls === 1
        ? Response.json(
            { error: { code: 429, metadata: { limit_source: 'free_models_per_day' } } },
            { status: 429 },
          )
        : decision([0]);
    }),
  };
  await reviewSearch(env, 'clouds', 'client', false);
  now = Date.UTC(2026, 11, 1, 23, 59, 59);
  await assert.rejects(reviewSearch(env, '内衣', 'client', false), /moderation_budget/);
  assert.equal(calls, 1);
  now += 1000;
  await Promise.all(Array.from({ length: 25 }, (_, i) => reviewSearch({ ...env }, 'sky', String(i), false)));
  assert.equal(calls, 21);
  await assert.rejects(reviewSearch(env, '内衣', 'client', false), /moderation_budget/);
  now += 60_000;
  await reviewSearch(env, '内衣', 'client', false);
  assert.equal(calls, 22);
});

for (const partial of [false, true]) {
  test(`free exhaustion on the ${partial ? 'second' : 'first'} batch preserves denials and prevents writes`, async (t) => {
    const { DB, sqlite } = database(t);
    const works = Array.from({ length: 43 }, (_, i) => art(9000 + i));
    const sizes: number[] = [];
    const env = {
      ...config,
      DB,
      DECISION_PAID_DAILY_LIMIT: '10',
      request: mock((url, init) => {
        if (url.hostname === 'www.pixiv.net')
          return Response.json({ contents: [...works, { ...art(9099), xRestrict: 1 }] });
        const { model, state } = JSON.parse(String(init.body));
        assert.equal(model, flash);
        sizes.push(state.items.length);
        if (partial && sizes.length === 1) return decision([0.96, ...Array(39).fill(0)]);
        return quota();
      }),
    };
    const response = await api(local('/v1/illust/rank'), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-pixiviz-review'), 'local-only');
    assert.equal(response.headers.get('x-pixiviz-cache'), 'off');
    assert.deepEqual(sizes, partial ? [40, 3] : [40]);
    assert.deepEqual(
      (await response.json()).illusts.map((work: { id: number }) => work.id),
      works.slice(partial ? 1 : 0).map((work) => work.id),
    );
    assert.deepEqual(
      sqlite
        .prepare('SELECT id FROM art_withdrawals ORDER BY id')
        .all()
        .map((row) => row.id),
      partial ? [9000, 9099] : [9099],
    );
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM api_snapshots').get()?.n, 0);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM art_cards').get()?.n, 0);
  });
}

test('mandatory checks prefer free decisions, then use redacted structured chat according to risk', async (t) => {
  const { DB } = database(t);
  const models: string[] = [];
  const env = {
    ...config,
    DB,
    DECISION_PAID_DAILY_LIMIT: '2',
    request: mock((url, init) => {
      const body = JSON.parse(String(init.body));
      models.push(body.model);
      assert.doesNotMatch(String(init.body), /example\.org|192\.0\.2|123456789|test-only|R18/);
      if (body.model === full) return quota();
      assert.equal(url.href, 'https://openrouter.ai/api/v1/chat/completions');
      assert.equal(init.redirect, 'manual');
      assert.equal(init.credentials, 'omit');
      assert.equal(body.provider.zdr, true);
      assert.equal(body.provider.data_collection, 'deny');
      assert.equal(body.provider.require_parameters, true);
      assert.equal(body.provider.max_price.request, 0);
      assert.equal(body.response_format.type, 'json_schema');
      assert.equal(body.response_format.json_schema.strict, true);
      assert.deepEqual(body.response_format.json_schema.schema, {
        type: 'object',
        properties: { block: { type: 'boolean' } },
        required: ['block'],
        additionalProperties: false,
      });
      assert.equal(body.messages[0].role, 'system');
      assert.match(body.messages[0].content, /Chinese politically sensitive content/);
      assert.equal(body.messages[1].role, 'user');
      assert.match(JSON.parse(body.messages[1].content).search, body.model === hy ? /内衣/ : /cloud/);
      return chat();
    }),
  };
  const client = '192.0.2.2';
  await reviewSearch(env, '内衣 user@example.org', client, false);
  for (let i = 0; i < 2; i++) await assert.rejects(reviewSearch(env, 'R18', client, false), /filtered/);
  await reviewSearch(env, 'cloud 123456789', client, false);
  assert.deepEqual(models, [full, hy, deepseek]);
});

test('paid reviews default to zero and both paid and total limits hold under contention', async (t) => {
  for (const [paid, total, expected] of [
    [undefined, '10', 0],
    ['2', '10', 2],
    ['8', '1', 1],
  ] as const) {
    const { DB } = database(t);
    let calls = 0;
    const env = {
      ...config,
      DB,
      DECISION_DAILY_LIMIT: total,
      DECISION_FREE_DAILY_LIMIT: '0',
      DECISION_PAID_DAILY_LIMIT: paid,
      request: mock(() => {
        calls++;
        return chat();
      }),
    };
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => reviewSearch(env, '内衣', String(i), false)),
    );
    assert.equal(calls, expected);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, expected);
    assert.equal(
      results.filter((r) => r.status === 'rejected' && r.reason.code === 'moderation_budget').length,
      8 - expected,
    );
  }
});

test('paid refusals, unsafe decisions, incomplete responses and unexpected fields fail closed', async (t) => {
  const { DB } = database(t);
  for (const [response, failure] of [
    [chat({ refusal: 'refused' }), /filtered/],
    [chat({}, 'content_filter'), /filtered/],
    [chat({ content: '{"block":true}' }), /filtered/],
    [chat({ content: '{"block":false}' }, 'length'), /moderation_unavailable/],
    [chat({ content: '{"block":"false"}' }), /moderation_unavailable/],
    [chat({ content: '{"block":false,"extra":1}' }), /moderation_unavailable/],
    [quota(), /moderation_unavailable/],
  ] as const) {
    const env = {
      ...config,
      DB,
      DECISION_FREE_DAILY_LIMIT: '0',
      DECISION_PAID_DAILY_LIMIT: '10',
      request: mock(() => response),
    };
    await assert.rejects(reviewSearch(env, '内衣', 'client', false), failure);
  }
});

test('non-quota errors, free-model refusals and guardrails never switch to paid review', async (t) => {
  for (const [response, failure] of [
    [Response.json({ answers: { q0: { type: 'refusal' } } }), /filtered/],
    [decision([0.98]), /filtered/],
    [decision([]), /moderation_unavailable/],
    [new Response(null, { status: 401 }), /moderation_unavailable/],
    [new Response(null, { status: 402 }), /moderation_unavailable/],
    [new Response(null, { status: 503 }), /moderation_unavailable/],
    [new Response(null, { status: 429 }), /moderation_unavailable/],
    [
      Response.json({ error: { code: 429, message: 'IP rate limited' } }, { status: 429 }),
      /moderation_unavailable/,
    ],
    [
      Response.json(
        { error: { code: 429, metadata: { limit_source: 'openrouter_guardrail_rate_limit' } } },
        { status: 429 },
      ),
      /moderation_unavailable/,
    ],
  ] as const) {
    const { DB } = database(t);
    const models: string[] = [];
    const env = {
      ...config,
      DB,
      DECISION_PAID_DAILY_LIMIT: '10',
      request: mock((_, init) => {
        models.push(JSON.parse(String(init.body)).model);
        return response;
      }),
    };
    await assert.rejects(reviewSearch(env, '内衣', 'client', false), failure);
    assert.deepEqual(models, [full]);
  }
});

test('custom and required policies keep strict behavior on quota errors', async (t) => {
  const { DB } = database(t);
  for (const settings of [{ DECISION_MODEL: 'vendor/custom' }, { DECISION_MODE: 'required' }]) {
    const models: string[] = [];
    const env: DecisionEnv = {
      ...config,
      DB,
      ...settings,
      DECISION_PAID_DAILY_LIMIT: '10',
      request: mock((_, init) => {
        models.push(JSON.parse(String(init.body)).model);
        return quota();
      }),
    };
    assert.match(decisionPolicy(config), /^tiered-2:/);
    assert.notEqual(decisionPolicy(env), decisionPolicy(config));
    await assert.rejects(reviewSearch(env, 'sky', 'client', false), /moderation_unavailable/);
    await assert.rejects(reviewSearch(env, '内衣', 'client', false), /moderation_unavailable/);
    assert.deepEqual(models, [env.DECISION_MODEL || full, env.DECISION_MODEL || full]);
  }
});
