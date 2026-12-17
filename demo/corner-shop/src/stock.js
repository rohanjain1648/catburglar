/** @typedef {{ name: string, onShelf: number, reorderAt: number, full: number, onOrder: boolean }} Shelf */

/** @param {Shelf[]} shelves */
export function reorderList(shelves) {
  return shelves
    .filter((shelf) => shelf.onShelf <= shelf.reorderAt && !shelf.onOrder)
    .map((shelf) => ({
      name: shelf.name,
      quantity: shelf.full - shelf.onShelf,
      share: shelf.onShelf / shelf.full
    }))
    .sort((left, right) => left.share - right.share)
    .map(({ name, quantity }) => ({ name, quantity }));
}
