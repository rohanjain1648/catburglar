import test from 'node:test';
import assert from 'node:assert/strict';
import { basketTotal } from '../src/pricing.js';

test('applies a bulk discount to a line', () => {
  assert.equal(basketTotal([{ price: 100, quantity: 12 }], { member: false }), 1080);
});

test('adds ordinary lines without discounts', () => {
  assert.equal(basketTotal([{ price: 125, quantity: 2 }], { member: false }), 250);
});

test('discounts a member basket over fifty pounds', () => {
  assert.equal(basketTotal([
    { price: 2000, quantity: 1 },
    { price: 2000, quantity: 1 },
    { price: 2000, quantity: 1 }
  ], { member: true }), 5700);
});

test('rejects a negative quantity', () => {
  assert.throws(() => basketTotal([{ price: 100, quantity: -1 }], { member: false }), RangeError);
});
