import test from 'node:test';
import assert from 'node:assert/strict';
import { refundFor } from '../src/refunds.js';

test('offers a full refund within the first month', () => {
  assert.deepEqual(refundFor({ amount: 1200, soldOn: '2025-01-01', openedFood: false }, new Date('2025-01-11T12:00:00Z')),
    { amount: 1200, reason: 'within 30 days' });
});

test('offers a half refund later in the return window', () => {
  assert.deepEqual(refundFor({ amount: 1200, soldOn: '2025-01-01', openedFood: false }, new Date('2025-02-10T12:00:00Z')),
    { amount: 600, reason: 'within 60 days' });
});

test('declines an old sale', () => {
  assert.deepEqual(refundFor({ amount: 1200, soldOn: '2025-01-01', openedFood: false }, new Date('2025-04-01T12:00:00Z')),
    { amount: 0, reason: 'outside return window' });
});
