import test from 'node:test';
import assert from 'node:assert/strict';
import { changeFor } from '../src/till.js';

test('returns the fewest British coins and notes', () => {
  assert.deepEqual(changeFor(714, 2000), [
    { coin: 1000, count: 1 }, { coin: 200, count: 1 }, { coin: 50, count: 1 },
    { coin: 20, count: 1 }, { coin: 10, count: 1 }, { coin: 5, count: 1 },
    { coin: 1, count: 1 }
  ]);
});

test('rejects insufficient payment', () => {
  assert.throws(() => changeFor(300, 200), RangeError);
});
