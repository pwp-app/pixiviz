import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { withdrawalCheck, withdrawalServer } from '../services/withdrawals';
import { verifyMedia, remember } from '../core/safety/media';
import { master, mock } from './fixtures';

test('private image check denies a newly withdrawn ID even for a warm proxy', async (t) => {
  let blocked = false;
  const server = withdrawalServer((id) => {
    if (id !== 83001) throw Error('db busy');
    return blocked;
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const mediaVerdict = withdrawalCheck(origin);
  assert.equal(await mediaVerdict(83001), undefined);
  await assert.rejects(mediaVerdict(83002), /moderation_unavailable/);
  assert.equal((await fetch(origin + '/withdrawn/123?extra')).status, 404);
  assert.equal((await fetch(origin + '/withdrawn/83001', { method: 'POST' })).status, 404);
  const env = { mediaVerdict, request: mock(() => assert.fail('must not call upstream')) };
  remember(83001, true);
  await verifyMedia(master(83001), env, AbortSignal.timeout(2000));
  blocked = true;
  await assert.rejects(verifyMedia(master(83001), env, AbortSignal.timeout(2000)), /filtered/);
});

test('missing and redirected checks cannot approve images or redirect the private check', async () => {
  assert.throws(() => withdrawalCheck('https://other.example/private'), /Invalid/);
  const check = withdrawalCheck(
    'http://api:8081',
    mock((url, opts) => {
      assert.equal(url.href, 'http://api:8081/withdrawn/1111');
      assert.equal(opts.credentials, 'omit');
      assert.equal(opts.redirect, 'manual');
      return Response.redirect('https://unexpected.example/');
    }),
  );
  await assert.rejects(check(1111), /moderation_unavailable/);
  await assert.rejects(
    withdrawalCheck(
      'http://api:8081',
      mock(() => {
        throw Error('private error');
      }),
    )(1),
    /moderation_unavailable/,
  );
});
