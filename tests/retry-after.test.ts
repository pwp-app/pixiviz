import test from 'node:test';
import assert from 'node:assert/strict';
import { statusFailure } from '../core/http';

test('provider rate limits preserve delay seconds and absolute deadlines', (t) => {
  const now = Date.UTC(2026, 11, 29, 6);
  t.mock.method(Date, 'now', () => now);
  const retry = (value: string) =>
    statusFailure(new Response(null, { status: 429, headers: { 'Retry-After': value } })).retry;
  assert.equal(retry('86400'), 86400);
  assert.equal(retry(new Date(now + 7200000).toUTCString()), 7200);
  assert.equal(retry(new Date(now - 1000).toUTCString()), 60);
  for (const invalid of ['invalid', '', '-1', '0', '0.9', 'Infinity']) assert.equal(retry(invalid), 60);
});
