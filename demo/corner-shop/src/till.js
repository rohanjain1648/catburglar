/** @param {number} totalPence @param {number} paidPence */
export function changeFor(totalPence, paidPence) {
  if (paidPence < totalPence) throw new RangeError('Payment is too small');
  let remaining = paidPence - totalPence;
  const change = [];
  for (const coin of [5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1]) {
    const count = Math.floor(remaining / coin);
    if (count > 0) change.push({ coin, count });
    remaining %= coin;
  }
  return change;
}
