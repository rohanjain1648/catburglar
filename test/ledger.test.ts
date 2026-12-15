import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Ledger, readLedger, verifyLedger } from "../src/ledger.ts";

test("ledger chains events across reopen and repairs a torn tail", () => {
  const dir = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const file = join(dir, "runs", "events.jsonl");
    const first = Ledger.open(file, {
      now: () => new Date("2025-01-01T00:00:00Z"),
    }).append("one", { gone: undefined, value: 1 });
    writeFileSync(file, readFileSync(file, "utf8") + "{torn");
    const ledger = Ledger.open(file, { now: () => new Date("2025-01-02T00:00:00Z") });
    assert.equal(ledger.repaired, true);
    const second = ledger.append("two");
    assert.equal(second.seq, 2);
    assert.equal(second.prev, first.hash);
    assert.deepEqual(readLedger(file), [first, second]);
    assert.deepEqual(verifyLedger([first, second]), { ok: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("repeated repairs retain multibyte events before a torn tail", () => {
  const dir = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const file = join(dir, "events.jsonl");
    const ledger = Ledger.open(file, { now: () => new Date("2025-01-01T00:00:00Z") });
    ledger.append("story", { text: "a long dash —" });
    ledger.append("story", { text: "café" });
    writeFileSync(file, readFileSync(file, "utf8") + "{\"seq\":3,\"at\"");

    const firstOpen = Ledger.open(file);
    assert.equal(firstOpen.events.length, 2);
    const secondOpen = Ledger.open(file);
    assert.equal(secondOpen.events.length, 2);
    const thirdOpen = Ledger.open(file);
    assert.equal(thirdOpen.events.length, 2);
    assert.deepEqual(verifyLedger(thirdOpen.events), { ok: true });
    assert.equal(readFileSync(file, "utf8").endsWith("\n"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readLedger ignores a torn tail without modifying it; open rejects middle corruption", () => {
  const dir = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const file = join(dir, "events.jsonl");
    const ledger = Ledger.open(file, { now: () => new Date("2025-01-01T00:00:00Z") });
    const first = ledger.append("one");
    writeFileSync(file, readFileSync(file, "utf8") + "{torn");
    const before = readFileSync(file, "utf8");
    assert.deepEqual(readLedger(file), [first]);
    assert.equal(readFileSync(file, "utf8"), before);
    writeFileSync(file, `${JSON.stringify(first)}\nnot-json\n${JSON.stringify(first)}\n`);
    assert.throws(() => Ledger.open(file), /line 2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verification detects edited, deleted and reordered events", () => {
  const dir = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const file = join(dir, "events.jsonl");
    const ledger = Ledger.open(file, { now: () => new Date("2025-01-01T00:00:00Z") });
    ledger.append("one");
    ledger.append("two");
    const events = readLedger(file);
    assert.equal(verifyLedger([{ ...events[0]!, kind: "edited" }, events[1]!]).ok, false);
    assert.equal(verifyLedger([events[1]!]).ok, false);
    assert.equal(verifyLedger([...events].reverse()).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
