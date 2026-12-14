# Task 02: the bugs a burglar can plant

Read `AGENTS.md` and `docs/DESIGN.md` first. Create `src/mutants.ts` and `test/mutants.test.ts`. Create nothing else.

```ts
export interface Mutant {
  id: string;        // stable: first 10 hex digits of SHA-256 of `${file}\0${kind}\0${enclosingFunction}\0${original}\0${replacement}\0${occurrence}`
  file: string;      // repo-relative, forward slashes, as passed in
  line: number;      // 1-based
  kind: MutantKind;
  label: string;     // plain words: `">=" became ">"`, `"true" became "false"`, `returned nothing`, `the call was removed`
  functionName: string; // nearest named enclosing function/method/variable, or "module"
  start: number; end: number;           // character offsets in the source
  original: string; replacement: string; // the exact text swapped
  before: string; after: string;         // the whole source line, trimmed, before and after (multi-line edits: first line)
}
export type MutantKind = "boundary" | "comparison" | "arithmetic" | "logic" | "boolean" | "number" | "negation" | "return" | "statement";
export function listMutants(file: string, source: string): Mutant[]
export function applyMutant(source: string, mutant: Mutant): string   // throws if source.slice(start, end) !== original
```

Use the `typescript` package's parser (`ts.createSourceFile`, `ScriptKind` by extension: js, mjs, cjs, jsx, ts, mts, cts, tsx). Parsing only, no type checker.
`occurrence` counts identical (kind, function, original, replacement) tuples, so ids survive edits elsewhere in the file.

Mutations:
- boundary: `<`↔`<=`, `>`↔`>=`
- comparison: `===`↔`!==`, `==`↔`!=`
- arithmetic: `+`↔`-`, `*`↔`/`, `%`→`*`, and the compound forms `+=`↔`-=`, `*=`↔`/=`; `++`↔`--`. Skip `+` when either side is a string literal, a template, or another `+` with one.
- logic: `&&`↔`||`; `??`→`&&`
- boolean: `true`↔`false`
- number: `0`→`1`, `1`→`0`, any other numeric literal `n`→`n + 1` (keep it a literal: `10`→`11`; `0.2`→`1.2`). Skip big ints and anything that isn't plain decimal.
- negation: `!x`→`x` for a prefix `!`; but never turn `!!x` into two mutants
- return: in a function whose `return` has an expression that isn't already `undefined`/`null`, → `return undefined`
- statement: delete an expression statement that is a call (`audit.log(x);` → empty statement `;`)

Never mutate: type annotations, interfaces, enums, `import`/`export ... from` declarations, object keys, `"use strict"`, anything inside a call to
`console.*`; the code between `// catburglar:off` and `// catburglar:on` comments, and the
statement after a `// catburglar:skip` comment.

Results are sorted by `start`, then `kind`. Ids are unique in a file.

Tests must include: every kind above; every exclusion; `applyMutant` refusing a drifted source; ids unchanged after unrelated lines are added above; a property
test over `src/mutants.ts` itself proving that every mutant it lists parses without syntax errors and changes exactly one span.
