import assert from 'node:assert/strict';
import test from 'node:test';
import { database, mock } from './fixtures';
import { reviewSearch, screen } from '../core/pixiv/decisions';
import { pooledDecisions, signedReview, verifyReview } from '../core/pixiv/shared-review';
import { fresh, hold, monthly, reconcile, reserve, roll, settle } from '../services/review-pool/budget';
import service, { ReviewPool } from '../services/review-pool/worker';

const now = Date.UTC(2026, 11, 30, 5);
const start = (remaining = 0, spent = 0) => {
  const l = fresh(now);
  assert.ok(reconcile(l, { remaining, spent, checked: now }));
  return l;
};
test('one free balance moves with traffic, respects the rolling minute and reconciles external usage', () => {
  const l = start(1000);
  for (let i = 0; i < 20; i++) assert.equal(reserve(l, 'sample', now, false, 1), 'free');
  assert.equal(reserve(l, 'sample', now + 59999, false, 1), undefined);
  assert.equal(reserve(l, 'sample', now + 60000, false, 1), 'free');
  reconcile(l, { remaining: 999, spent: 500, checked: now + 60000 });
  assert.equal(l.remaining, 979);
  reconcile(l, { remaining: 0, spent: 500, checked: now + 61000 });
  assert.equal(reserve(l, 'art', now + 61000, true, 0.9), undefined);
  assert.equal(reserve(l, 'art', now + 61000, true, 0.1), 'paid');
  assert.equal(l.spent, 500 + hold);
  settle(l, l.day, 0.0000211);
  assert.equal(l.spent, 522);
});
test('reservations survive unknown charges, UTC day and month boundaries, and keep space for required checks', () => {
  const l = start(0, monthly - hold);
  assert.equal(reserve(l, 'sample', now, true, 0), undefined);
  assert.equal(reserve(l, 'high', now, true, 0), 'paid');
  settle(l, l.day, undefined);
  assert.equal(l.spent, monthly);
  assert.equal(reserve(l, 'high', now, true, 0), undefined);
  const tomorrow = roll(l, now + 86400000);
  assert.equal(tomorrow.today, 0);
  assert.equal(tomorrow.spent, monthly);
  const january = roll(tomorrow, now + 2 * 86400000);
  assert.equal(january.spent, 0);
  assert.equal(reserve(january, 'high', now + 2 * 86400000, true, 0), undefined);
  assert.equal(reconcile(january, { checked: now, remaining: 1, spent: 0 }), false);
  const day = start();
  day.today = 120000;
  assert.equal(reserve(day, 'art', now, true, 0), undefined);
  assert.equal(reserve(day, 'keyword', now, true, 0), 'paid');
  settle(day, day.day, 0.01);
  assert.ok(day.frozen);
  assert.equal(reserve(day, 'high', now, true, 0), undefined);
});
test('a signed batch cannot be altered or forwarded to another origin', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const token = signedReview('test', 'data');
  assert.ok(verifyReview('test', token, 'data'));
  assert.ok(!verifyReview('test', token, 'changed'));
  assert.ok(!verifyReview('wrong', token, 'data'));
  await assert.rejects(pooledDecisions('http://pool.test', 'test', 'data', fetch));
  t.mock.method(Date, 'now', () => now + 31000);
  assert.ok(!verifyReview('test', token, 'data'));
});

const payload = JSON.stringify({
  kind: 'keyword',
  items: [{ title: 'sample' }],
  questions: { q0: { type: 'noul', instructions: 'test' } },
});
const key = 'test-only';
function pool() {
  let ledger: ReturnType<typeof fresh> | undefined;
  const storage = {
    kv: {
      get: () => structuredClone(ledger),
      put: (_: string, v: ReturnType<typeof fresh>) => {
        ledger = structuredClone(v);
      },
    },
    sync: async () => {},
  };
  const env = { OPENROUTER_API_KEY: key, POOL: { idFromName: (s: string) => s, get: (): ReviewPool => obj } };
  let obj = new ReviewPool({ storage }, env);
  const call = (token = signedReview(key, payload)) =>
    service.fetch(
      new Request('https://pool.test/review', {
        method: 'POST',
        headers: { 'X-Pixiviz-Signature': token },
        body: payload,
      }),
      env,
    );
  return {
    call,
    ledger: () => ledger!,
    restart: () => {
      obj = new ReviewPool({ storage }, env);
    },
  };
}
const endpoint = (price = '0.00000002') =>
  Response.json({
    data: { endpoints: [{ context_length: 262144, pricing: { prompt: price, completion: '0' } }] },
  });
const account = (remaining = 0, usage_monthly = 0) =>
  Response.json({ data: { free_model_daily_requests: { limit: 1000, remaining }, usage_monthly } });
const answers = () =>
  Response.json({ answers: { q0: { type: 'noul', noul: 0.1 } }, usage: { cost: 0.000002 } });
test('concurrent nodes cannot both spend the final reservation, even across a replay', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const p = pool();
  let calls = 0;
  t.mock.method(
    globalThis,
    'fetch',
    mock(async (url, init) => {
      if (url.pathname.endsWith('/key')) return account(0, (monthly - hold) / 1e6);
      if (url.pathname.endsWith('/endpoints')) return endpoint();
      const b = JSON.parse(String(init.body));
      assert.equal(b.model, 'perplexity/pplx-decider-v1.2');
      assert.equal(b.provider.zdr, true);
      assert.equal(b.provider.data_collection, 'deny');
      assert.equal(b.provider.max_price.prompt, 0.02);
      assert.equal(p.ledger().spent, monthly);
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return answers();
    }),
  );
  const token = signedReview(key, payload);
  assert.equal((await p.call('invalid')).status, 404);
  const responses = await Promise.all([p.call(token), p.call(), p.call(token)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 204, 409]);
  assert.equal(calls, 1);
  assert.equal(p.ledger().spent, monthly - hold + 2);
  assert.equal((await p.call(token)).status, 409);
});
test('free quota 429 retries via decisions once, guardrails and price changes never enable payment', async (t) => {
  t.mock.method(Date, 'now', () => now);
  let guard = false;
  let increased = false;
  let paid = 0;
  t.mock.method(
    globalThis,
    'fetch',
    mock((url, init) => {
      if (url.pathname.endsWith('/key')) return account(3);
      if (url.pathname.endsWith('/endpoints')) return endpoint(increased ? '0.000000021' : '0.00000002');
      const model = JSON.parse(String(init.body)).model;
      if (model.endsWith(':free'))
        return Response.json(
          { error: { metadata: { limit_source: guard ? 'guardrail' : 'free_models_per_day' } } },
          { status: 429 },
        );
      paid++;
      return answers();
    }),
  );
  const p = pool();
  assert.equal((await p.call()).status, 200);
  assert.equal((await p.call()).status, 200);
  assert.equal(p.ledger().freeCalls, 1);
  assert.equal(paid, 2);
  guard = true;
  assert.equal((await pool().call()).status, 503);
  guard = false;
  increased = true;
  assert.equal((await pool().call()).status, 204);
  assert.equal(paid, 2);
});
test('a shared node never falls back to direct paid chat or indexes local-only results', async (t) => {
  const { DB } = database(t);
  const env = {
    OPENROUTER_API_KEY: key,
    DECISION_MODE: 'tiered',
    DECISION_POOL_URL: 'https://pool.test',
    DECISION_PAID_DAILY_LIMIT: '100',
    DB,
    request: mock((url, init) => {
      assert.equal(url.href, 'https://pool.test/review');
      const headers = new Headers(init.headers);
      assert.equal(headers.has('authorization'), false);
      assert.ok(verifyReview(key, headers.get('x-pixiviz-signature')!, String(init.body)));
      return new Response(null, { status: 204 });
    }),
  };
  await assert.rejects(reviewSearch(env, '内衣', 'visitor', false), /moderation_budget/);
  const result = { source: 'app' as const, data: ['clouds'], localReviewOnly: false };
  await screen(result, env);
  assert.ok(result.localReviewOnly);
  env.request = mock(() => {
    throw new Error('offline');
  });
  await assert.rejects(reviewSearch(env, '内衣', 'visitor', false), /moderation_unavailable/);
});

test('a lost provider response keeps the full reservation across object restarts', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const p = pool();
  let chargedCalls = 0;
  t.mock.method(
    globalThis,
    'fetch',
    mock((url, init) => {
      assert.equal(init.redirect, 'manual');
      if (url.pathname.endsWith('/key')) return account(0, (monthly - hold) / 1e6);
      if (url.pathname.endsWith('/endpoints')) return endpoint();
      chargedCalls++;
      throw new Error('timeout after dispatch');
    }),
  );
  assert.equal((await p.call()).status, 503);
  assert.equal(p.ledger().spent, monthly);
  p.restart();
  assert.equal((await p.call()).status, 204);
  assert.equal(chargedCalls, 1);
});

test('unknown account usage or a redirect prevents all model calls', async (t) => {
  t.mock.method(Date, 'now', () => now);
  let requests = 0;
  t.mock.method(
    globalThis,
    'fetch',
    mock((url, init) => {
      assert.equal(init.redirect, 'manual');
      assert.equal(url.pathname, '/api/v1/key');
      requests++;
      return requests === 1
        ? Response.redirect('https://example.org')
        : Response.json({ data: { free_model_daily_requests: { remaining: 0, limit: 1000 } } });
    }),
  );
  assert.equal((await pool().call()).status, 503);
  assert.equal((await pool().call()).status, 503);
  assert.equal(requests, 2);
});
