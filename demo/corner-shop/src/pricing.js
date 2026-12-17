/** @typedef {{ price: number, quantity: number }} BasketLine */

/** @param {BasketLine[]} lines @param {{ member: boolean }} options */
export function basketTotal(lines, { member }) {
  let total = 0;
  for (const line of lines) {
    if (line.quantity < 0 || !Number.isInteger(line.quantity)) {
      throw new RangeError('Quantity must be a non-negative integer');
    }
    const lineTotal = line.price * line.quantity;
    total += line.quantity >= 10 ? Math.round(lineTotal * 0.9) : lineTotal;
  }
  if (member && total >= 5000) total = Math.round(total * 0.95);
  return Math.max(0, total);
}
