/**
 * @param {string | Date} soldOn
 * @param {Date} today
 */
function daysBetween(soldOn, today) {
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const saleUtc = Date.UTC(
    new Date(soldOn).getUTCFullYear(),
    new Date(soldOn).getUTCMonth(),
    new Date(soldOn).getUTCDate()
  );
  return Math.floor((todayUtc - saleUtc) / 86400000);
}

/**
 * @param {{ amount: number, soldOn: string | Date, openedFood: boolean }} sale
 * @param {Date} today
 * @param {(record: object) => void} [audit]
 */
export function refundFor(sale, today, audit = () => {}) {
  const age = daysBetween(sale.soldOn, today);
  let decision;
  if (sale.openedFood) decision = { amount: 0, reason: 'opened food' };
  else if (age <= 30) decision = { amount: sale.amount, reason: 'within 30 days' };
  else if (age <= 60) decision = { amount: Math.floor(sale.amount / 2), reason: 'within 60 days' };
  else decision = { amount: 0, reason: 'outside return window' };
  audit({ ...decision, age });
  return decision;
}
