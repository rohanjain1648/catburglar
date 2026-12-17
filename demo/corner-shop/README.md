# Corner shop

This package is the demo target that Cat Burglar breaks into.
It provides pricing, change, stock reordering, refunds, and opening hours.
The package uses only Node.js and has no dependencies.
Run its tests with `npm test` from this directory.

Its 100% line coverage is misleading: tests cover the main paths,
but never check the edges of its rules. Executing every line
does not prove tests catch incorrect behavior at those edges.
