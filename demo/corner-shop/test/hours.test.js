import test from 'node:test';
import assert from 'node:assert/strict';
import { isOpen } from '../src/hours.js';

test('opens on a weekday in the middle of the day', () => {
  assert.equal(isOpen(new Date('2025-01-06T12:30:00Z')), true);
});

test('opens on a Sunday afternoon', () => {
  assert.equal(isOpen(new Date('2025-01-05T12:30:00Z')), true);
});

test('is closed on a Sunday morning', () => {
  assert.equal(isOpen(new Date('2025-01-05T08:30:00Z')), false);
});

test('opens on a weekday evening', () => {
  assert.equal(isOpen(new Date('2025-01-06T18:30:00Z')), true);
});

test('is closed on Saturday morning before opening', () => {
  assert.equal(isOpen(new Date('2025-01-04T06:30:00Z')), false);
});
