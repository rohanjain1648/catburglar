import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const sourceFiles = ["hours.js", "pricing.js", "stock.js", "refunds.js", "till.js"];

test("stand-in locksmith writes one prepared test for every corner-shop source", () => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  const shop = join(root, "corner-shop");
  const source = fileURLToPath(new URL("../demo/corner-shop", import.meta.url));
  const standin = fileURLToPath(new URL("./fixtures/standin-locksmith.mjs", import.meta.url));
  cpSync(source, shop, { recursive: true });
  mkdirSync(join(shop, "test", "nightshift"), { recursive: true });
  try {
    for (const file of sourceFiles) {
      const testFile = `test/nightshift/${file.replace(".js", ".test.js")}`;
      const result = spawnSync(process.execPath, [standin], {
        cwd: shop, encoding: "utf8", input: `Write at exactly: ${testFile}.\nFile: demo/corner-shop/src/${file};\n`,
        env: { ...process.env, CATBURGLAR_STANDIN_DELAY_MS: "0" },
      });
      assert.equal(result.status, 0, result.stderr);
      const prepared = readFileSync(join(shop, testFile), "utf8");
      assert.ok(prepared.includes(`../../src/${file}`), `${file} has no prepared test`);
      assert.ok(prepared.includes("test("), `${file} test was not written`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
