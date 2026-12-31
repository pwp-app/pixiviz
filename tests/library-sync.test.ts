import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { encrypt, unsealKey } from '../src/lib/client/crypto';
import { Storage } from '../src/lib/client/vault';
import {
  applyChange,
  collected,
  emptyLibrary,
  FOLDER_LIMIT,
  parseLibrary,
  parseSyncedLibrary,
  snapshot,
  stampChange,
  type Change,
  type Library,
} from '../src/lib/library';
import { planImport } from '../src/lib/library-import';
import { art } from './fixtures';

const start = 1800000000000;
const item = (id: number, delta: number) => snapshot(art(id), start + delta);
const view = (delta: number): Change => ({ kind: 'view', item: item(1, delta) });
const forget = (delta: number): Change => ({ kind: 'forget', id: 1, at: start + delta });
const save = (delta: number, folder = '旅行'): Change => ({ kind: 'save', item: item(1, delta), folder });
const remove = (delta: number, folder?: string): Change => ({
  kind: 'remove',
  id: 1,
  folder,
  at: start + delta,
});
const clear = (delta: number): Change => ({ kind: 'clear', before: start + delta });

function replay(library: Library, ...changes: Change[]) {
  for (const change of changes) {
    // Round-trip the snapshot in the same format as a decrypted download.
    library = parseSyncedLibrary(JSON.parse(JSON.stringify(applyChange(library, change, 'replay'))));
  }
  return library;
}

test('late saves, views and deletes converge in both upload orders, with delete winning ties', () => {
  for (const time of [9, 10, 11]) {
    for (const [add, del] of [
      [view(time), forget(10)],
      [view(time), clear(10)],
      [save(time), remove(10)],
      [save(time), remove(10, '旅行')],
    ]) {
      for (const changes of [
        [add, del],
        [del, add],
      ]) {
        const library = replay(emptyLibrary(), ...changes, ...changes);
        const surviving = add.kind === 'view' ? library.history : collected(library);
        assert.deepEqual(surviving, time > 10 ? [item(1, time)] : []);
      }
    }
  }
});

test('folder, account-wide favorite and history deletion scopes are independent, including stale imports', () => {
  const original = replay(emptyLibrary(), save(1), save(1, '山'), view(1));
  const first = replay(original, remove(3, '旅行'), forget(5), view(4), save(2));
  assert.deepEqual(first.history, []);
  assert.deepEqual(first.folders.旅行, []);
  assert.deepEqual(first.folders.山, [item(1, 1)]);
  assert.equal(planImport(first, original, true, true).changed, false);
  assert.equal(parseLibrary(first).removed, undefined);
  assert.equal(parseLibrary(first).clock, undefined);
  const later = replay(first, remove(6), save(5, '海'), save(7, '山'), view(7), clear(6), forget(5));
  assert.deepEqual(later.history, [item(1, 7)]);
  assert.deepEqual(later.folders.山, [item(1, 7)]);
  assert.deepEqual(Object.keys(later.folders), ['default', '旅行', '山']);
  assert.deepEqual(later.folders.旅行, []);
  assert.ok(!Object.keys(later.removed!).some((key) => key.startsWith('h:')));
  assert.throws(() => parseSyncedLibrary({ ...later, removed: { 'h:1': 'oops' } }), /invalid_library/);
});

test('same-millisecond edits and slow device clocks cannot undo a causally newer action', () => {
  let current = replay(emptyLibrary(), remove(100), clear(101));
  for (const action of [save(0), view(0), forget(0), remove(0), save(0), view(0)]) {
    const change = stampChange(current, action, start);
    const next = applyChange(current, change, 'local');
    assert.equal(next.clock, current.clock! + 1);
    assert.deepEqual(next, replay(current, change));
    current = next;
  }
  assert.deepEqual(current.history, [item(1, 107)]);
  assert.deepEqual(collected(current), [item(1, 106)]);
});

test('a full folder on another device spills the accepted save once without blocking history', () => {
  const full = emptyLibrary();
  full.folders.旅行 = Array.from({ length: FOLDER_LIMIT }, (_, i) => item(i + 2, i));
  assert.throws(() => applyChange(full, save(2), 'local'), /folder_full/);
  const next = replay(full, save(2), view(3), save(2));
  assert.equal(next.folders.旅行.length, FOLDER_LIMIT);
  assert.deepEqual(next.folders['旅行（导入 2）'], [item(1, 2)]);
  assert.equal(collected(next).length, FOLDER_LIMIT + 1);
  assert.deepEqual(next.history, [item(1, 3)]);
  const accepted = applyChange(emptyLibrary(), save(2), 'local');
  const undo = stampChange(accepted, remove(4, '旅行'), start + 4);
  const undone = replay(next, save(2, '山'), undo, save(2));
  assert.deepEqual(undone.folders['旅行（导入 2）'], []);
  assert.deepEqual(undone.folders.山, [item(1, 2)]);
  assert.equal(undone.folders.旅行.length, FOLDER_LIMIT);
});

test('a lost acknowledgement followed by a freed slot cannot duplicate a diverted favorite', async (t) => {
  const id = 'library';
  const vaultKey = randomBytes(32).toString('base64');
  const key = await unsealKey(vaultKey);
  const full = emptyLibrary();
  full.folders.旅行 = Array.from({ length: FOLDER_LIMIT }, (_, i) => item(i + 2, i));
  const remote = { id, revision: 1, resetRevision: 0, library: await encrypt(key, id, 1, full) };
  let loseNextResponse = true;
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/account/unlock') return Response.json({ vaultKey });
    if (init.method === 'GET') return Response.json(remote);
    const put = JSON.parse(String(init.body));
    assert.equal(put.revision, remote.revision);
    remote.library = put.library;
    remote.revision++;
    if (loseNextResponse) {
      loseNextResponse = false;
      throw new TypeError('connection closed');
    }
    return Response.json({ revision: remote.revision });
  });
  async function device(name: string) {
    const store = new Storage();
    await store.update((state) => {
      state.account = { id, device: name, email: 'reader@example.org' };
    });
    return store;
  }
  const a = await device('a');
  const b = await device('b');
  await a.change(id, save(1));
  await assert.rejects(a.exchange(id), /connection closed/);
  await b.exchange(id);
  await b.change(id, { kind: 'remove', id: 2, folder: '旅行' });
  await b.exchange(id);
  await a.change(id, view(5));
  const { vault } = await a.exchange(id);
  assert.equal(vault.synced.folders.旅行.length, FOLDER_LIMIT - 1);
  assert.equal(vault.synced.folders['旅行（导入 2）'].length, 1);
  assert.equal(vault.synced.history.length, 1);
  assert.equal(vault.pending.length, 0);
  assert.deepEqual((await b.exchange(id)).vault.synced, vault.synced);
});

test('time calibration survives offline edits and invalid replies never acknowledge them', async (t) => {
  const id = 'calibration';
  const store = new Storage();
  const vaultKey = randomBytes(32).toString('base64');
  const serverTime = Date.now() - 3600000;
  const state = { id, revision: 0, resetRevision: 0, serverTime, library: null };
  let read = () => Response.json(state);
  let writes = 0;
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/account/unlock') return Response.json({ vaultKey });
    if (init.method === 'GET') return read();
    writes++;
    return Response.json({ revision: 9 });
  });
  await store.update((local) => {
    local.account = { id, email: 'offline@example.org', device: 'offline' };
  });
  await store.exchange(id);
  const local = await store.change(id, view(1));
  assert.ok(Math.abs(local.synced.history[0].at - serverTime) < 5000);
  await assert.rejects(store.exchange(id), /sync_unavailable/);
  read = () => Response.json({ error: 'session_expired' }, { status: 401 });
  await assert.rejects(store.exchange(id), /session_expired/);
  read = () => Response.json({ ...state, revision: 1, library: 'invalid' });
  await assert.rejects(store.exchange(id), /invalid_ciphertext/);
  assert.deepEqual(await store.latest(), local);
  assert.equal(writes, 1);
  read = () => Response.json({ ...state, revision: 2, resetRevision: 2 });
  const reset = await store.exchange(id);
  assert.deepEqual(reset.vault.synced, emptyLibrary());
  assert.equal(reset.vault.pending.length, 0);
  assert.equal(writes, 1);
});
