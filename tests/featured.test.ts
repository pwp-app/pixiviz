import assert from 'node:assert/strict';
import test from 'node:test';
import { featured } from '../src/lib/featured';
import { coverResponse } from '../src/lib/server/cover-response';
import { art } from './fixtures';

test('home hydration only needs five distinct covers and keeps the same ordering', async () => {
  const ranked = [art(41000, { height: 600 })];
  const related = Array.from({ length: 30 }, (_, i) => art(42000 + i, { height: 500 + i }));
  related[1].user = related[0].user;
  related[3].illust_ai_type = 2;
  const response = Response.json(
    { illusts: related, has_more: true },
    {
      headers: { 'access-control-allow-origin': 'https://gallery.test' },
    },
  );
  const compact = await coverResponse(Promise.resolve(response), () => assert.fail());
  assert.equal(compact.headers.get('access-control-allow-origin'), 'https://gallery.test');
  const { illusts } = await compact.json();
  assert.equal(illusts.length, 5);
  assert.deepEqual(featured(illusts, ranked), featured(related, ranked));
  const denied = new Response(null, { status: 403 });
  assert.equal(await coverResponse(Promise.resolve(denied), () => assert.fail()), denied);
});

test('late covers are discarded after cache warming without changing the first render', async () => {
  const pending = Promise.withResolvers<Response>();
  let warming: Promise<unknown> | undefined;
  const response = await coverResponse(
    pending.promise,
    (task) => {
      warming = task;
    },
    1,
  );
  assert.ok(warming);
  assert.deepEqual(await response.json(), { illusts: [], has_more: false });
  let cancelled = false;
  pending.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
    ),
  );
  await warming;
  assert.equal(cancelled, true);
});
