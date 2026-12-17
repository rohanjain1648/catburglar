import test from 'node:test';
import assert from 'node:assert/strict';
import { reorderList } from '../src/stock.js';

test('lists stock at its reorder point and skips orders already placed', () => {
  assert.deepEqual(reorderList([
    { name: 'Tea', onShelf: 2, reorderAt: 3, full: 10, onOrder: false },
    { name: 'Coffee', onShelf: 1, reorderAt: 3, full: 10, onOrder: true },
    { name: 'Milk', onShelf: 5, reorderAt: 3, full: 10, onOrder: false }
  ]), [{ name: 'Tea', quantity: 8 }]);
});

test('returns no entries for a well-stocked shelf', () => {
  assert.deepEqual(reorderList([{ name: 'Bread', onShelf: 8, reorderAt: 2, full: 10, onOrder: false }]), []);
});

test('compares multiple reorder candidates', () => {
  assert.equal(reorderList([
    { name: 'Rice', onShelf: 2, reorderAt: 3, full: 10, onOrder: false },
    { name: 'Beans', onShelf: 1, reorderAt: 3, full: 10, onOrder: false }
  ]).length, 2);
});
