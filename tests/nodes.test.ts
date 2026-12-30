import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { activePolicy, api } from '../core/pixiv/api';
import { withdraw } from '../core/pixiv/catalog';
import { verifyMedia } from '../core/safety/media';
import { download } from '../src/lib/client/media';
import { healthChecks, NodeHealth, nodes, terminal } from '../src/lib/client/nodes';
import { publicDirectory } from '../src/lib/directory';
import { publicSource } from '../src/lib/server/public-node';
import { art, database, local, master, mock, pagePath } from './fixtures';

const a = 'https://a.test';
const b = 'https://b.test';
const auto = { api: '', images: '', downloads: '' };
const directory = (services = { api: [a, b], images: [a, b], downloads: [a, b] }) =>
  publicDirectory({ services }, 1);
const pong = () => Response.json({ pong: 1 });
const media = () => Response.json({ ok: true, service: 'image-proxy' });

const pinned = () => publicSource(a, directory(), new URL('https://gallery.test'))!;
const nodeReply = (data: unknown, localOnly = false) =>
  Response.json(data, {
    headers: {
      'access-control-allow-origin': 'https://gallery.test',
      ...(localOnly ? { 'x-pixiviz-review': 'local-only' } : {}),
    },
  });

test('a locally reviewed node response cannot authorize media, snapshots or recommendations', async (t) => {
  const { DB, sqlite } = database(t);
  const env = { DB, publicSource: pinned() };
  await withdraw(DB, [8902]);
  const calls = t.mock.method(globalThis, 'fetch', async () =>
    nodeReply({ illusts: [art(8901), art(8902), { ...art(8903), x_restrict: 1 }], has_more: false }, true),
  );
  const req = local('/v1/illust/rank');
  const live = await api(req, env);
  assert.equal(live.status, 200);
  assert.equal(live.headers.get('cache-control'), 'no-store');
  assert.equal(live.headers.get('x-pixiviz-review'), 'local-only');
  assert.equal(live.headers.get('x-pixiviz-cache'), 'off');
  const body = await live.json();
  assert.deepEqual(
    body.illusts.map((item: { id: number }) => item.id),
    [8901],
  );
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM api_snapshots').get()?.n, 0);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM art_cards').get()?.n, 0);
  await assert.rejects(
    verifyMedia(
      master(8901),
      { request: mock(() => new Response(null, { status: 403 })) },
      new AbortController().signal,
    ),
    /unavailable/,
  );
  calls.mock.mockImplementation(async () => nodeReply({ illusts: [art(8904)], has_more: false }));
  const approved = await api(req, env);
  assert.equal(approved.headers.get('x-pixiviz-cache'), 'miss');
  assert.equal(approved.headers.get('x-pixiviz-review'), null);
  assert.equal((await api(req, env)).headers.get('x-pixiviz-cache'), 'hit');
  assert.equal(calls.mock.callCount(), 2);
  assert.equal(sqlite.prepare('SELECT id FROM art_cards').get()?.id, 8904);
});

test('changing the pinned node revision isolates snapshots and recommendation cards at the same origin', async (t) => {
  const { DB } = database(t);
  const guest = { DB, publicSource: pinned() };
  const app = { ...guest, PUBLIC_NODE_REVISION: 'hk-app-tiered-1' };
  const rank = local('/v1/illust/rank');
  const related = local('/v1/illust/related?id=9200&local=1');
  const calls = t.mock.method(globalThis, 'fetch', async () =>
    nodeReply({ illusts: Array.from({ length: 14 }, (_, i) => art(9200 + i)), has_more: false }),
  );
  assert.ok(activePolicy(guest).policy.endsWith('/5/node/' + a + '/local-1'));
  assert.equal((await api(rank, guest)).headers.get('x-pixiviz-cache'), 'miss');
  assert.equal((await api(related, guest)).headers.get('x-pixiviz-source'), 'catalog');
  assert.equal(calls.mock.callCount(), 1);

  calls.mock.mockImplementation(async () => nodeReply({ illusts: [art(9300)], has_more: false }));
  for (const env of [app, { ...app, PUBLIC_NODE_REVISION: 'hk-app-tiered-2' }]) {
    const fresh = await api(rank, env);
    assert.equal(fresh.headers.get('x-pixiviz-cache'), 'miss');
    assert.equal((await fresh.json()).illusts[0].id, 9300);
    assert.equal((await api(rank, env)).headers.get('x-pixiviz-cache'), 'hit');
    assert.equal((await api(related, env)).headers.get('x-pixiviz-source'), 'node');
  }
  for (const revision of ['bad/value', ' space', '-invalid', 'a'.repeat(65)])
    assert.equal((await api(rank, { ...app, PUBLIC_NODE_REVISION: revision })).status, 503);
  assert.equal(calls.mock.callCount(), 5);
});

test('the Worker always sends a search back through the pinned node risk checks', async (t) => {
  const { DB } = database(t);
  const env = { DB, publicSource: pinned() };
  const calls = t.mock.method(globalThis, 'fetch', async () =>
    nodeReply({ illusts: [art(8905)], has_more: false }),
  );
  const req = local('/v1/illust/search?word=clouds');
  assert.equal((await api(req, env)).status, 200);
  calls.mock.mockImplementation(async () => Response.json({ error: 'moderation_budget' }, { status: 503 }));
  const denied = await api(req, env);
  assert.equal(denied.status, 503);
  assert.equal((await denied.json()).error, 'moderation_budget');
  assert.equal((await api(local('/v1/illust/search?word=R18'), env)).status, 403);
  assert.equal(calls.mock.callCount(), 2);
});

test('animation caching requires both the node detail and the animation to pass review', async (t) => {
  const { DB } = database(t);
  const env = { DB, publicSource: pinned() };
  const id = 8906;
  const req = local('/v1/ugoira/meta?id=' + id);
  let weak = '/v1/illust/detail';
  const calls = t.mock.method(
    globalThis,
    'fetch',
    mock(({ pathname }) =>
      nodeReply(
        pathname === '/v1/illust/detail'
          ? { illust: art(id, { type: 'ugoira' }) }
          : {
              ugoira_metadata: {
                zip_urls: {
                  medium: 'https://i.pximg.net/img-zip-ugoira' + pagePath(id) + '_ugoira1920x1080.zip',
                },
                frames: [{ file: '000.jpg', delay: 25 }],
              },
            },
        pathname === weak,
      ),
    ),
  );
  assert.equal((await api(req, env)).headers.get('x-pixiviz-review'), 'local-only');
  weak = '/v1/ugoira/meta';
  assert.equal((await api(req, env)).headers.get('x-pixiviz-review'), 'local-only');
  weak = '';
  assert.equal((await api(req, env)).headers.get('x-pixiviz-cache'), 'miss');
  assert.equal((await api(req, env)).headers.get('x-pixiviz-cache'), 'hit');
  assert.equal(calls.mock.callCount(), 6);
});

test('only public health paths, two concurrent requests, separate API ranking and shared media ranking', async () => {
  let now = Date.now();
  const pending = new Map<string, (response: Response) => void>();
  const requests: RequestInit[] = [];
  const checks = new NodeHealth(
    mock((url, init) => {
      requests.push(init);
      return new Promise((resolve) => pending.set(url.href, resolve));
    }),
    () => now,
  );
  const site = directory();
  const running = checks.refresh(site, auto);
  await checks.refresh(site, auto);
  assert.equal(pending.size, 2);
  const finish = async (key: string, response: Response) => {
    now += 10;
    pending.get(key)!(response);
    pending.delete(key);
    await setImmediate();
    assert.ok(pending.size <= 2);
  };
  await finish(b + '/v1/ping', pong());
  await finish(a + '/image/health', media());
  await finish(a + '/v1/ping', pong());
  await finish(b + '/image/health', media());
  await running;
  assert.equal(requests.length, 4);
  for (const init of requests) {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.equal(init.method ?? 'GET', 'GET');
    assert.ok(init.signal);
  }
  assert.equal(checks.status('api', b), 10);
  assert.deepEqual(nodes(site, 'api', '', checks), [b, a]);
  assert.deepEqual(nodes(site, 'images', '', checks), [a, b]);
  assert.deepEqual(nodes(site, 'downloads', '', checks), [a, b]);
  assert.deepEqual(nodes(site, 'api', a, checks), [a, b]);
  assert.deepEqual(nodes(site, 'downloads', 'local', checks), ['', a, b]);
  assert.equal(healthChecks, undefined);
  assert.deepEqual(nodes(site, 'api'), [a, b]);
  const archived = { ...site, viaSite: a };
  assert.deepEqual(nodes(archived, 'api', '', checks), ['', b]);
  assert.deepEqual(nodes(archived, 'api', a, checks), [a, b]);
  assert.deepEqual(nodes(archived, 'images', '', checks), [a, b]);
  assert.deepEqual(nodes({ ...site, viaSite: 'https://revoked.example' }, 'api', '', checks), [b, a]);
});

test('single nodes, manual choices, disabled probes, maintenance and expired directories are quiet', async () => {
  let requests = 0;
  const checks = new NodeHealth(
    mock(() => {
      requests++;
      return pong();
    }),
  );
  const site = directory();
  await checks.refresh(directory({ api: [a], images: [a], downloads: [b] }), auto);
  await checks.refresh(site, { api: b, images: a, downloads: 'local' });
  await checks.refresh(site, auto, false);
  await checks.refresh({ ...site, settings: { ...site.settings, maintenance: 'offline' } }, auto);
  await checks.refresh({ ...site, expiresAt: Date.now() - 1 }, auto);
  assert.equal(requests, 0);
  assert.deepEqual(nodes({ ...site, expiresAt: 0 }, 'api', b, checks), []);
});

test('timeouts, invalid probes and transfer failures cool down, then only expired targets are retried', async (t) => {
  let now = Date.now();
  const paths: string[] = [];
  const timeout = t.mock.method(AbortSignal, 'timeout', () =>
    AbortSignal.abort(new DOMException('Timeout', 'TimeoutError')),
  );
  const checks = new NodeHealth(
    mock((url, init) => {
      paths.push(url.href);
      if (url.origin === a && paths.length <= 2) init.signal?.throwIfAborted();
      if (url.origin === a && paths.length <= 4) return pong();
      return url.pathname === '/v1/ping' ? pong() : media();
    }),
    () => now,
  );
  const site = directory();
  await checks.refresh(site, auto);
  assert.equal(timeout.mock.calls[0].arguments[0], 2500);
  timeout.mock.restore();
  assert.equal(checks.status('api', a), 'cooldown');
  assert.equal(checks.status('images', a), 'cooldown');
  assert.deepEqual(nodes(site, 'api', '', checks), [b]);
  assert.deepEqual(nodes(site, 'images', '', checks), [b]);
  checks.failed('downloads', b);
  assert.deepEqual(nodes(site, 'images', '', checks), []);
  assert.deepEqual(nodes(site, 'api', '', checks), [b]);
  assert.deepEqual(nodes(site, 'images', b, checks), [b, a]);
  now += 59000;
  await checks.refresh(site, auto);
  assert.equal(paths.length, 4);
  now += 2000;
  await checks.refresh(site, auto);
  assert.deepEqual(paths.slice(4), [a + '/v1/ping', a + '/image/health', b + '/image/health']);
  assert.deepEqual(nodes(site, 'api', '', checks), [a, b]);
  assert.deepEqual(nodes(site, 'downloads', '', checks), [a, b]);
});

test('directory replacement aborts obsolete probes without blacklisting nodes or trusting late results', async () => {
  const signals: AbortSignal[] = [];
  const checks = new NodeHealth(
    mock((_, init) => {
      const signal = init.signal!;
      signals.push(signal);
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve(pong())));
    }),
  );
  const running = checks.refresh(directory(), auto);
  await checks.refresh(directory({ api: [], images: [], downloads: [] }), auto);
  await running;
  assert.equal(signals.length, 2);
  assert.ok(signals.every((signal) => signal.aborted));
  assert.equal(checks.status('api', a), undefined);
  assert.equal(checks.status('api', b), undefined);
});

test('explicit denials, authorization failures and moderation responses never trigger download failover', async (t) => {
  const file = art(113).image_urls.large;
  const attempts = t.mock.method(globalThis, 'fetch', async () => new Response('denied', { status: 403 }));
  for (const [status, error] of [
    [403, ''],
    [404, ''],
    [429, ''],
    [503, 'moderation_budget'],
    [503, 'authorization_expired'],
    [503, 'rate_limited'],
    [500, 'filtered'],
  ] as const) {
    assert.equal(terminal(status, error), true);
    attempts.mock.mockImplementation(async () =>
      error ? Response.json({ error }, { status }) : new Response('denied', { status }),
    );
    const count = attempts.mock.callCount();
    await assert.rejects(download(file, [a, b], new AbortController().signal), /download_failed/);
    assert.equal(attempts.mock.callCount(), count + 1);
  }
  attempts.mock.mockImplementation(async (path) =>
    String(path).startsWith('https:')
      ? new Response(null, { status: 502 })
      : new Response('jpg', { headers: { 'content-type': 'image/jpeg' } }),
  );
  const blob = await download(file, [a, b], new AbortController().signal);
  assert.equal(await blob.text(), 'jpg');
});
