# Task 04: the corner shop

Read `AGENTS.md` and `docs/DESIGN.md` first. Create a small, honest, well-written package in `demo/corner-shop/`: plain JavaScript (ES modules), JSDoc types, no dependencies.

It is the house the burglar breaks into on stage. Every line is run by a test, SonarQube finds nothing wrong with it, and it still has windows open, because its tests check that
things happen and not that they happen *correctly at the edges*. That's how real suites look. Don't make the tests silly: each one should look reasonable in review.

`package.json` (`"name": "corner-shop"`, private, `"test": "node --test"`), a 10-line `README.md`, and in `src/`:
- `pricing.js`: `basketTotal(lines, { member })` in whole pence. 10 or more of one item gets 10% off that line; members get 5% off baskets of £50 or more; never below zero; rejects a negative or fractional quantity with a `RangeError`.
- `till.js`: `changeFor(totalPence, paidPence)` returns the fewest coins and notes as `[{ coin, count }]`; throws when too little is paid.
- `stock.js`: `reorderList(shelves)` lists items at or below their reorder point that aren't already on order, with the quantity to reach `full`, most urgent first (smallest share of `full` left).
- `refunds.js`: `refundFor(sale, today)`: full refund up to and including 30 days, half up to and including 60, nothing after; opened food is never refunded; records the decision through an injected `audit` function.
- `hours.js`: `isOpen(date)`: Mon to Sat 07:00 to 22:00, Sunday 10:00 to 16:00 (closing minute is closed), using the date's UTC fields.

Tests in `demo/corner-shop/test/<module>.test.js`: 2 to 4 cases a module, using comfortable middle values (12 items, day 10, 12:30). Together they must give 100% line AND 100% function coverage
(check with `node --test --experimental-test-coverage`). Never test a boundary value, and leave at least: one boundary per module, the audit call, one `&&`/`||`, and the sort order not checked.
No comment anywhere may hint that gaps were left on purpose, except the README, which says plainly that this is the demo target and why its 100% coverage is misleading.
