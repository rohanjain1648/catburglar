# House rules for anyone (human or agent) writing code here

Cat Burglar is a crew of Omega agents that plants bugs in a codebase overnight, sees which ones the
test suite misses, and has Tirion write a test for each. Read `docs/DESIGN.md` before you start.

- Node 22.18+. TypeScript run natively by Node's type stripping, so there is NO build step. Use only
  erasable syntax: no `enum`, no `namespace`, no constructor parameter properties. Relative imports
  carry the `.ts` extension. Type-only imports use `import type`.
- ES modules only. No new npm dependencies. Runtime ones are `@future-agi/omega-core`,
  `@future-agi/omega-sdk`, `@future-agi/omega-memory` and `typescript`. NEVER install from `@omega`.
- Tests use `node:test` and `node:assert/strict`, in `test/<module>.test.ts`. Write the test first and
  watch it fail. Use real files in a temp directory, a real git repo and a real local HTTP server
  instead of mocks. Tests need no network and no API key.
- Temp directories come from `mkdtempSync(join(tmpdir(), "catburglar-"))` and are removed afterwards.
- It must work on Windows, macOS and Linux. Build paths with `node:path`; store repo-relative paths
  with forward slashes. Run programs with argument arrays, never a shell string.
- Keep functions short and flat (SonarQube cognitive complexity limit is 15). No nested ternaries, no
  empty catch blocks, no unused exports, `node:` prefix on builtins, `replaceAll` and `.at(-1)` where they fit.
- Never log a token. Never weaken, skip or delete an existing test to get to green.
- Comments say why, not what. Plain words.

Check your work with `npm test` and `npm run typecheck`. Both must pass before you finish.
