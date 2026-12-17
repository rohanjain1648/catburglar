/** @param {Date} date */
export function isOpen(date) {
  const day = date.getUTCDay();
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
  if (day === 0) return minutes >= 600 && minutes < 960;
  return minutes >= 420 && minutes < 1320;
}
