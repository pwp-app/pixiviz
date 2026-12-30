import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshots } from '../core/pixiv/storage';
import { parseQuery } from '../core/pixiv/query';
import { api, cacheKey, activePolicy } from '../core/pixiv/api';
import { reviewSearch, sampleRate, screen, type DecisionEnv } from '../core/pixiv/decisions';
import { art, database, local, mock } from './fixtures';

const noul = (noul: number) => ({ type: 'noul', noul });
const answers = (...values: unknown[]) =>
  Response.json({ answers: Object.fromEntries(values.map((item, i) => ['q' + i, item])) });

test('both search APIs and autocomplete reject invalid or blocked terms before any upstream call', async (t) => {
  const { DB, sqlite } = database(t);
  let calls = 0;
  const env: DecisionEnv = {
    DB,
    OPENROUTER_API_KEY: 'test-only',
    request: mock(() => {
      calls++;
      return answers(noul(0));
    }),
  };
  for (const path of ['illust/search?word=', 'user/search?keyword=', 'search/suggestions?keyword=']) {
    for (const word of [
      '\u200b',
      'x'.repeat(101),
      'lake\n',
      'x\u202ey',
      'Ｒ\u034f１８',
      'https://example.org/内衣',
    ]) {
      const response = await api(local('/v1/' + path + encodeURIComponent(word)), env, 'client');
      expectPrivate(response);
      assert.equal(response.status, /１８|内衣/.test(word) ? 403 : 400);
      assert.ok(!(await response.text()).includes(word));
    }
    const disabled = await api(local('/v1/' + path + 'lake'), { ...env, SEARCH_DISABLED: '1' });
    assert.equal(disabled.status, 503);
    expectPrivate(disabled);
  }
  assert.equal(calls, 0);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM api_snapshots').get()?.n, 0);

  function expectPrivate(response: Response) {
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
  }
});

test('mandatory search cannot show a locally reviewed result when the second check runs out of quota', async (t) => {
  for (const path of ['illust/search?word=内衣', 'user/search?keyword=内衣', 'illust/search?word=lake']) {
    const { DB, sqlite } = database(t);
    const env = {
      DB,
      OPENROUTER_API_KEY: 'test-only',
      PIXIV_MODE: 'app',
      PIXIV_ACCESS_TOKEN: 'test-only',
      DECISION_FREE_DAILY_LIMIT: '1',
      request: mock((url) => {
        if (url.hostname === 'openrouter.ai') return answers(noul(0));
        return Response.json({
          illusts: [art(1930)],
          user_previews: [{ user: art(1930).user, illusts: [art(1930)] }],
        });
      }),
    };
    const response = await api(local('/v1/' + path), env, path.includes('lake') ? '' : 'client');
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'moderation_budget');
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM api_snapshots').get()?.n, 0);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM art_cards').get()?.n, 0);
  }
});

test('search throttling and failed withdrawal checks cannot expose previous results', async (t) => {
  const { DB, sqlite } = database(t);
  const req = local('/v1/illust/search?word=lake');
  const env = { DB, PIXIV_MODE: 'web' };
  const store = snapshots(DB);
  const key = cacheKey(parseQuery(new URL(req.url)), activePolicy(env).policy);
  const data = { illusts: [art(1960)], has_more: false };
  await store.put(key, JSON.stringify({ source: 'web', created: Date.now() - 600_000, data }));
  const throttled = await api(req, {
    ...env,
    request: mock(() => new Response(null, { status: 429 })),
  });
  assert.equal(throttled.status, 429);
  assert.equal((await throttled.json()).error, 'rate_limited');
  sqlite.exec('DROP TABLE art_withdrawals');
  const unavailable = await api(req, {
    ...env,
    request: mock(() => Response.json({ body: { illustManga: { data: data.illusts, lastPage: 1 } } })),
  });
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).error, 'moderation_unavailable');
});

test('search sampling escalates to required review and does not send blocked text or partial input', async (t) => {
  const { DB, sqlite } = database(t);
  const requests: string[] = [];
  const client = '192.0.2.4';
  const env: DecisionEnv = {
    OPENROUTER_API_KEY: 'test-only',
    DECISION_SAMPLE: '0',
    DB,
    request: mock((url, init) => {
      assert.equal(url.href, 'https://openrouter.ai/api/v1/decisions');
      assert.equal(init.redirect, 'manual');
      assert.equal(init.credentials, 'omit');
      const body = JSON.parse(String(init.body));
      assert.deepEqual(body.provider, { data_collection: 'deny', zdr: true });
      assert.equal(body.questions.q0.type, 'noul');
      assert.match(body.questions.q0.instructions, /Chinese politically sensitive content/);
      assert.match(body.questions.q0.criteria.true, /Chinese political/);
      assert.equal(body.model, 'perplexity/pplx-decider-v1.3:free');
      requests.push(String(init.body));
      return answers(noul(0.1));
    }),
  };
  assert.deepEqual(
    [0, 1, 2, 3, 5, 6, 9].map((score) => sampleRate(score, 0.02)),
    [0.02, 0.15, 0.15, 0.5, 0.5, 1, 1],
  );
  await reviewSearch(env, 'blue sea', client, false);
  await reviewSearch(env, '青', client, true);
  assert.equal(requests.length, 0);
  for (let n = 0; n < 2; n++) await assert.rejects(reviewSearch(env, 'Ｒ－１８', client, false), /filtered/);
  await reviewSearch(env, 'sunset person@example.org 1223456789 https://art.test/secret', client, false);
  assert.equal(requests.length, 1);
  assert.match(requests[0], /sunset/);
  assert.doesNotMatch(requests[0], /person@|1223456789|192\.0\.2\.4|Ｒ－１８|secret|test-only/);
  await reviewSearch(env, '湖', client, true);
  assert.equal(requests.length, 1);
  await reviewSearch(env, 'sky', 'another', false);
  assert.equal(requests.length, 1);
  await reviewSearch(env, '内衣', 'another', false);
  assert.equal(requests.length, 2);
  const rows = sqlite.prepare('SELECT * FROM review_counters').all();
  assert.doesNotMatch(JSON.stringify(rows), /192\.0\.2\.4|sunset|内衣|another|person/);
  await assert.rejects(reviewSearch({ DECISION_MODE: 'required' }, 'R18', client, false), /filtered/);
  await assert.rejects(
    reviewSearch({ DECISION_MODE: 'required' }, 'clouds', client, false),
    /moderation_unavailable/,
  );
  await assert.rejects(reviewSearch({}, '内衣', client, false), /filtered/);
});

test('budget increment is atomic, exhausted checks never pass silently', async (t) => {
  const { DB } = database(t);
  let calls = 0;
  const env: DecisionEnv = {
    DB,
    OPENROUTER_API_KEY: 'test-only',
    DECISION_MODE: 'required',
    DECISION_DAILY_LIMIT: '2',
    DECISION_SAMPLE: '1',
    request: mock(() => {
      calls++;
      return answers(noul(0.1));
    }),
  };
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () => reviewSearch(env, 'clouds', 'local', false)),
  );
  assert.equal(calls, 2);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 2);
  assert.equal(
    results.filter((r) => r.status === 'rejected' && r.reason.code === 'moderation_budget').length,
    3,
  );
  assert.equal((await api(local('/v1/illust/search?word=clouds'), env, 'local')).status, 503);
});

test('rejected, refused, malformed and oversized answers cannot admit unchecked works', async (t) => {
  const { DB } = database(t);
  const safe = art(6001);
  const data = { illusts: [safe, art(6002), art(6003)], has_more: true };
  const env: DecisionEnv = {
    DB,
    OPENROUTER_API_KEY: 'test-only',
    request: mock(() => answers(noul(0.29), noul(0.3), { type: 'refusal' })),
  };
  await screen({ source: 'web', data }, env);
  assert.deepEqual(
    data.illusts.map((item) => item.id),
    [6001],
  );
  for (const make of [
    () => answers(noul(2)),
    () => answers({ type: 'noul', noul: '0' }),
    () => answers(),
    () => Response.json({ error: true }),
    () => new Response(null, { status: 401 }),
    () => new Response('X'.repeat(256001)),
  ]) {
    await assert.rejects(
      screen({ source: 'app', data: { illust: safe } }, { ...env, request: mock(make) }),
      /moderation_unavailable/,
    );
  }
  await assert.rejects(
    screen({ source: 'web', data: { illust: safe } }, { ...env, request: mock(() => answers(noul(0.99))) }),
    /filtered/,
  );
  const batch = { illusts: Array.from({ length: 43 }, (_, i) => art(6600 + i)), has_more: false };
  const sizes: number[] = [];
  await screen(
    { source: 'app', data: batch },
    {
      ...env,
      request: mock((_, opts) => {
        const length = JSON.parse(String(opts.body)).state.items.length;
        sizes.push(length);
        return answers(...Array(length).fill(noul(0.01)));
      }),
    },
  );
  assert.deepEqual(sizes, [40, 3]);
});

test('mandatory and elevated searches cannot use or populate ordinary snapshots or recommendation cards', async (t) => {
  const { DB, sqlite } = database(t);
  let calls = 0;
  const env: DecisionEnv = {
    DB,
    OPENROUTER_API_KEY: 'test-only',
    DECISION_SAMPLE: '1',
    request: mock((url) => {
      if (url.hostname === 'openrouter.ai') return answers(noul(0.01));
      return Response.json({ body: { illustManga: { data: [art(7900 + ++calls)], lastPage: 1 } } });
    }),
  };
  const get = (word: string, client: string) =>
    api(local('/v1/illust/search?word=' + encodeURIComponent(word)), env, client);
  assert.equal((await get('lake', 'normal')).headers.get('x-pixiviz-cache'), 'miss');
  for (const word of ['内衣', 'lake', '内衣']) {
    const response = await get(word, 'elevated');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-pixiviz-cache'), 'off');
    assert.notEqual((await response.json()).illusts[0].id, 7901);
  }
  assert.equal((await get('lake', 'normal')).headers.get('x-pixiviz-cache'), 'hit');
  assert.equal(calls, 4);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM api_snapshots').get()?.n, 1);
  assert.deepEqual(
    sqlite
      .prepare('SELECT id FROM art_cards')
      .all()
      .map((row) => row.id),
    [7901],
  );
});

test('model precedes both snapshot and index writes and search cache hits still undergo sampling', async (t) => {
  const { DB, sqlite } = database(t);
  const calls: string[] = [];
  const env: DecisionEnv = {
    DB,
    OPENROUTER_API_KEY: 'test-only',
    DECISION_SAMPLE: '1',
    request: mock((url, options) => {
      if (url.hostname === 'openrouter.ai') {
        const n = JSON.parse(String(options.body)).state.items.length;
        calls.push('model' + n);
        return n === 1 ? answers(noul(0.05)) : answers(noul(0.1), noul(0.98));
      }
      calls.push('pixiv');
      return Response.json({
        body: { illustManga: { data: [art(7101), art(7102), { ...art(7103), xRestrict: 1 }], lastPage: 1 } },
      });
    }),
  };
  const req = local('/v1/illust/search?word=clouds');
  for (let i = 0; i < 2; i++) {
    const response = await api(req, env, '127.0.0.1');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const body = await response.json();
    assert.deepEqual(
      body.illusts.map((item: { id: number }) => item.id),
      [7101],
    );
  }
  assert.deepEqual(calls, ['model1', 'pixiv', 'model2', 'model1']);
  const stored = sqlite
    .prepare('SELECT id FROM art_cards WHERE card IS NOT NULL')
    .all()
    .map((v) => v.id);
  assert.deepEqual(stored, [7101]);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM api_snapshots').get()?.n, 1);
});

test('an upstream restriction still takes effect during a decision outage and evicts old cards', async (t) => {
  const { DB, sqlite } = database(t);
  let down = false;
  const env: DecisionEnv = {
    DB,
    OPENROUTER_API_KEY: 'test-only',
    request: mock((url) => {
      if (url.hostname === 'openrouter.ai')
        return down ? Response.json({ error: true }, { status: 503 }) : answers(noul(0.1), noul(0.1));
      return Response.json({ contents: [{ ...art(8100), xRestrict: down ? 1 : 0 }, art(8101)] });
    }),
  };
  const req = local('/v1/illust/rank');
  const first = await api(req, env);
  assert.equal((await first.json()).illusts.length, 2);
  const store = snapshots(DB);
  const key = cacheKey(parseQuery(new URL(req.url)), activePolicy(env).policy);
  const snapshot = JSON.parse(await (await store.get(key))!.text());
  snapshot.created -= 3600_000;
  await store.put(key, JSON.stringify(snapshot));
  down = true;
  const result = await api(req, env);
  assert.equal(result.status, 503);
  assert.equal((await result.json()).error, 'moderation_unavailable');
  assert.equal(sqlite.prepare('SELECT id FROM art_cards WHERE id=8100').get(), undefined);
  assert.ok(sqlite.prepare('SELECT id FROM art_withdrawals WHERE id=8100').get());
  down = false;
  const refreshed = await api(req, env);
  assert.deepEqual(
    (await refreshed.json()).illusts.map((item: { id: number }) => item.id),
    [8101],
  );
});
