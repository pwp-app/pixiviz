import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlacements, placements, ratio } from '../src/lib/masonry';

const sample = () =>
  [12, 38, 2, 39, 18, 12, 15, 27, 5, 19, 43, 17, 11, 21].map((height, id) => ({ id, width: 15, height }));

test('masonry keeps the original two to six column offsets, ties and aspect limits', () => {
  const items = sample();
  assert.equal(ratio(items[1]), 2.45);
  assert.equal(ratio(items[2]), 0.57);
  const styles = placements(items);
  assert.equal(
    styles[0],
    '--x2:1;--y2:0;--n2:0;--x3:1;--y3:0;--n3:0;--x4:1;--y4:0;--n4:0;--x5:1;--y5:0;--n5:0;--x6:1;--y6:0;--n6:0;',
  );
  assert.equal(
    styles[13],
    '--x2:2;--y2:8.7;--n2:5;--x3:3;--y3:5.55333;--n3:4;--x4:3;--y4:3.57;--n4:3;--x5:5;--y5:3;--n5:2;--x6:4;--y6:2.45;--n6:1;',
  );
});

test('appending pages matches a single pass at every prefix without changing earlier snapshots', () => {
  const items = Array.from({ length: 1080 }, (_, i) => ({
    width: 320 + ((i * 67) % 1200),
    height: 150 + ((i * 231) % 2100),
  }));
  const expected = placements(items);
  const place = createPlacements();
  let previous = place([]);
  for (let count = 30; count <= items.length; count += 30) {
    const batch = items.slice(0, count);
    const result = place(batch);
    assert.deepEqual(result, expected.slice(0, count));
    assert.deepEqual(previous, expected.slice(0, count - 30));
    assert.equal(place(batch), result);
    previous = result;
  }
});

test('changing dimensions, deleting, sorting and restoring reset only the affected gallery', () => {
  const left = createPlacements();
  const right = createPlacements();
  const items = sample();
  const saved = items.map((tile) => ({ ...tile }));
  const original = right(saved);
  assert.deepEqual(left(items), original);
  items[0].height *= 2;
  assert.deepEqual(left(items), placements(items));
  items.splice(3, 1);
  assert.deepEqual(left(items), placements(items));
  items.reverse();
  assert.deepEqual(left(items), placements(items));
  items.length = 3;
  assert.deepEqual(left(items), placements(items));
  assert.deepEqual(left(saved), original);
  assert.equal(right(saved), original);
  const reset = left([]);
  assert.deepEqual(reset, []);
  assert.deepEqual(left(saved), original);
});
