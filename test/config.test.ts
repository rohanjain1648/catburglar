import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadConfig, loadEnvFile } from "../src/config.ts";

function repo(): string { return mkdtempSync(join(tmpdir(), "catburglar-")); }
function room() { return { id: "app", dir: ".", src: ["src"], tests: "test", test: { command: "node", args: ["--test"] }, timeoutMs: 5000 }; }

test("defaults, room mapping, env-selected sonar settings and invalid fields", () => {
  const root = repo();
  try {
    writeFileSync(join(root, "catburglar.config.json"), JSON.stringify({ rooms: [room()], merge: "auto", limits: { locksPerNight: 5 } }));
    const config = loadConfig(root, { SONAR_PROJECT_KEY: "project", SONAR_TOKEN: "secret" });
    assert.equal(config.base, "main");
    assert.equal(config.home, join(root, ".catburglar"));
    assert.equal(config.runs, join(root, "runs"));
    assert.equal(config.merge, "auto");
    assert.equal(config.limits.locksPerNight, 5);
    assert.equal(config.rooms[0]?.id, "app");
    assert.deepEqual(config.sonar, { host: "https://sonarcloud.io", project: "project", token: "secret" });
    writeFileSync(join(root, "catburglar.config.json"), JSON.stringify({ merge: "unknown" }));
    assert.throws(() => loadConfig(root, {}), /merge/);
    writeFileSync(join(root, "catburglar.config.json"), "{");
    assert.throws(() => loadConfig(root, {}), /catburglar.config.json/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("reads sonar config values and lets env override each one", () => {
  const root = repo();
  try {
    writeFileSync(join(root, "catburglar.config.json"), JSON.stringify({ sonar: { host: "http://file", project: "file-project", organization: "file-org" } }));
    assert.deepEqual(loadConfig(root, {}).sonar, { host: "http://file", project: "file-project", organization: "file-org" });
    assert.deepEqual(loadConfig(root, { SONAR_HOST_URL: "http://env", SONAR_PROJECT_KEY: "env-project", SONAR_ORGANIZATION: "env-org" }).sonar,
      { host: "http://env", project: "env-project", organization: "env-org" });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test(".env fills unset variables, skips blank lines and never overrides the shell", () => {
  const root = repo();
  try {
    const file = join(root, ".env");
    writeFileSync(file, [
      "# a comment", "MORNING_WEBHOOK_URL=http://127.0.0.1:9/hook", "TIRION_BIN=", "SONAR_PROJECT_KEY=",
      "SONAR_TOKEN=from-file", 'OMEGA_MODEL="openai:gpt-4o-mini"', "",
    ].join("\n"));
    const env: Record<string, string | undefined> = { SONAR_TOKEN: "from-shell" };
    loadEnvFile(file, env);
    assert.deepEqual(env, {
      SONAR_TOKEN: "from-shell", MORNING_WEBHOOK_URL: "http://127.0.0.1:9/hook", OMEGA_MODEL: "openai:gpt-4o-mini",
    });
    // A copied .env.example is all blank lines, and must leave the config as if it weren't there.
    assert.equal(loadConfig(root, env).sonar, undefined);
    const untouched: Record<string, string | undefined> = {};
    loadEnvFile(join(root, "missing.env"), untouched);
    assert.deepEqual(untouched, {});
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("only passes allowlisted variables and validates tirion env values", () => {
  const root = repo();
  try {
    writeFileSync(join(root, "catburglar.config.json"), JSON.stringify({ tirionEnv: ["CUSTOM_PROVIDER"], tirion: { env: { FILE_VALUE: "yes" } } }));
    const config = loadConfig(root, { TIRION_HOME: "home", LOCALAPPDATA: "local", APPDATA: "app", XDG_CACHE_HOME: "cache", TIRION_VORTEX_HOST: "vortex", CUSTOM_PROVIDER: "custom", ANTHROPIC_API_KEY: "a", GH_TOKEN: "gh", GITHUB_TOKEN: "github", SONAR_TOKEN: "sonar" });
    assert.deepEqual(config.tirion.env, { TIRION_HOME: "home", LOCALAPPDATA: "local", APPDATA: "app", XDG_CACHE_HOME: "cache", TIRION_VORTEX_HOST: "vortex", CUSTOM_PROVIDER: "custom", FILE_VALUE: "yes" });
    writeFileSync(join(root, "catburglar.config.json"), JSON.stringify({ tirion: { env: { BAD: 42 } } }));
    assert.throws(() => loadConfig(root, {}), /tirion.env.BAD/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
