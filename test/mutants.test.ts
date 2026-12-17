import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { applyMutant, listMutants } from "../src/mutants.ts";

test("lists the mutation kinds and applies exactly the selected span", () => {
  const source = "function f(a: number) { if (a < 2 && true) return a + 1; return; }";
  const mutants = listMutants("sample.ts", source);
  assert.deepEqual(new Set(mutants.map(({ kind }) => kind)), new Set(["boundary", "logic", "boolean", "number", "arithmetic", "return"]));
  for (const mutant of mutants) {
    const changed = applyMutant(source, mutant);
    assert.equal(changed.slice(mutant.start, mutant.start + mutant.replacement.length), mutant.replacement);
    const drifted = `${source.slice(0, mutant.start)}X${source.slice(mutant.start + 1)}`;
    assert.throws(() => applyMutant(drifted, mutant), /drift/i);
  }
});

test("covers operators, numbers, negation, statement removal, and exclusions", () => {
  const source = `// catburglar:skip\nignored();\nconst x = 0; const y = 10; const z = 0.2;\nconst s = "a" + "b";\nfunction g(v: number) { if (v >= 1 || v == 2 || v === 3 || v * 2 > 4) audit.log(v); return !v; }\nconsole.log(1 < 2 && true);\n// catburglar:off\nconst hidden = false;\n// catburglar:on\n"use strict";`;
  const mutants = listMutants("sample.ts", source);
  const texts = mutants.map((mutant) => `${mutant.original}->${mutant.replacement}`);
  assert.ok(texts.includes(">=->>"));
  assert.ok(texts.includes("==->!="));
  assert.ok(texts.includes("===->!=="));
  assert.ok(texts.includes("*->/"));
  assert.ok(texts.includes("!->"));
  assert.ok(texts.includes("10->11"));
  assert.ok(texts.includes("0.2->1.2"));
  assert.ok(mutants.some(({ kind }) => kind === "statement"));
  assert.equal(mutants.some(({ original }) => original === "0"), true);
  assert.equal(mutants.some(({ original }) => original === "true"), false);
  assert.equal(mutants.some(({ original }) => original === "false"), false);
  assert.equal(mutants.some(({ original, start }) => original === "1" && source.slice(start - 2, start) === "< "), false);
  assert.equal(mutants.some(({ original }) => original.includes("\"a\" + \"b\"")), false);
  assert.equal(mutants.some(({ original }) => original === "ignored()"), false);
});

test("covers updates, templates, type syntax, enums, keys, skip statements and all disabled regions", () => {
  const source = `let i = 0; i++; --i;\nconst s = \`a${"${b}"}\` + c;\nlet a: true = x; function f(b: 1 | 2) {}\ninterface I { ok: true }\ntype T = 3;\nenum E { A = 5 }\nconst o = { 7: y, [8]: z };\n// catburglar:skip\nif (a < b) go();\nif (c < d) go();\n// catburglar:off\nconst one = 9;\n// catburglar:on\nconst two = 10;\n// catburglar:off\nconst three = 11;\n// catburglar:on\nconst after = 12`;
  const mutants = listMutants("sample.ts", source);
  assert.ok(mutants.some(({ original, replacement }) => original === "++" && replacement === "--"));
  assert.ok(mutants.some(({ original, replacement }) => original === "--" && replacement === "++"));
  assert.ok(!mutants.some(({ original }) => original === "true" || ["1", "2", "3", "5", "7", "8"].includes(original)));
  assert.equal(mutants.filter(({ kind }) => kind === "boundary").length, 1);
  assert.deepEqual(mutants.filter(({ original }) => ["9", "11"].includes(original)).map(({ original }) => original), []);
  assert.ok(mutants.some(({ original }) => original === "10"));
  assert.ok(mutants.some(({ original }) => original === "12"));
});

test("uses the specified labels and validates every self-mutated source", () => {
  const source = "function f(a: number) { if (a >= 2) audit.log(true); return a; }";
  const labels = listMutants("sample.ts", source).map(({ label }) => label);
  assert.ok(labels.includes('\">=\" became \">\"'));
  assert.ok(labels.includes('\"true\" became \"false\"'));
  assert.ok(labels.includes("returned nothing"));
  assert.ok(listMutants("sample.ts", "!x;").some(({ label }) => label === 'the "!" was removed'));
  assert.ok(listMutants("sample.ts", "audit.log(x);").some(({ label }) => label === "the call was removed"));
});

test("IDs survive unrelated lines above and are unique", () => {
  const source = "function f() { return 1 < 2; }";
  const first = listMutants("src/a.ts", source);
  const second = listMutants("src/a.ts", `// added\n${source}`);
  assert.deepEqual(first.map(({ id }) => id), second.map(({ id }) => id));
  assert.equal(new Set(first.map(({ id }) => id)).size, first.length);
});

test("every self-listed mutant remains parseable and changes its selected span", () => {
  const source = readFileSync(new URL("../src/mutants.ts", import.meta.url), "utf8");
  for (const mutant of listMutants("src/mutants.ts", source)) {
    const changed = applyMutant(source, mutant);
    const parsed = ts.createSourceFile("mutated.ts", changed, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    assert.deepEqual((parsed as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics, []);
    assert.equal(changed.slice(0, mutant.start), source.slice(0, mutant.start));
    assert.equal(changed.slice(mutant.start + mutant.replacement.length), source.slice(mutant.end));
  }
});
