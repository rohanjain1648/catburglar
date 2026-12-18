import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Ledger } from "../src/ledger.ts";
import { verifyNight } from "../src/cli.ts";

test("verify reads the latest real night and detects ledger tampering", () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    const runs = join(root, "runs");
    mkdirSync(join(runs, "2025-01-01"), { recursive: true });
    mkdirSync(join(runs, "2025-01-02"), { recursive: true });
    mkdirSync(join(runs, "zzz-incomplete"), { recursive: true });
    Ledger.open(join(runs, "2025-01-01", "events.jsonl")).append("trouble", { what: "old" });
    const latest = Ledger.open(join(runs, "2025-01-02", "events.jsonl"));
    latest.append("trouble", { what: "latest" });
    assert.deepEqual(verifyNight(root), { ok: true });
    writeFileSync(join(runs, "2025-01-02", "events.jsonl"), "tampered\n");
    assert.equal(verifyNight(root).ok, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("verify only reads a night inside runs, by its real name", () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  try {
    // A perfectly good ledger outside runs/ must not be reachable by climbing out of it.
    mkdirSync(join(root, "runs"), { recursive: true });
    mkdirSync(join(root, "elsewhere"), { recursive: true });
    Ledger.open(join(root, "elsewhere", "events.jsonl")).append("trouble", { what: "outside" });
    assert.deepEqual(verifyNight(root, "../elsewhere"), { ok: false, seq: 0, reason: "not a night: ../elsewhere" });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
