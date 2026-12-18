#!/usr/bin/env node
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { workShift } from "./shift.ts";
import { isNightName, newestNight, readLedger, verifyLedger } from "./ledger.ts";
import type { Ledger } from "./ledger.ts";
import { loadConfig, loadEnvFile } from "./config.ts";
import { crewModel } from "./model.ts";

export interface NightParentOptions {
  command?: string;
  args?: string[];
  cwd?: string;
  restartDelayMs?: number;
  maxRestartDelayMs?: number;
  maxDeaths?: number;
  maxStarts?: number;
  once?: boolean;
  onRestartWait?: (milliseconds: number) => void;
}
type CommandArgs = { positionals: string[]; hours: number; once: boolean; port: number; repo: string };
type Command = (args: CommandArgs) => Promise<void>;

export async function runNightParent(
  options: NightParentOptions = {},
): Promise<{ starts: number; stopped: boolean }> {
  let delay = options.restartDelayMs ?? 5000;
  const maxDelay = options.maxRestartDelayMs ?? 300_000;
  const deathTimes: number[] = [];
  let starts = 0;
  let stopping = false;
  let interrupts = 0;
  while (starts < (options.maxStarts ?? Number.POSITIVE_INFINITY)) {
    starts++;
    const code = await runShiftChild(options, () => {
      interrupts++;
      if (interrupts > 1) process.exit(130);
      stopping = true;
    });
    if (options.once || stopping || code === 0) return { starts, stopped: true };
    if (!recordDeath(deathTimes, options.maxDeaths ?? 10)) return { starts, stopped: false };
    options.onRestartWait?.(delay);
    await wait(delay);
    delay = Math.min(delay * 2, maxDelay);
  }
  return { starts, stopped: true };
}

function runShiftChild(options: NightParentOptions, requestStop: () => void): Promise<number | null> {
  const isCustom = options.command !== undefined;
  const child = spawn(options.command ?? process.execPath, options.args ?? defaultShiftArgs(), {
    cwd: options.cwd ?? process.cwd(),
    stdio: isCustom ? "inherit" : ["inherit", "inherit", "inherit", "ipc"],
  });
  return new Promise((resolveExit, reject) => {
    const stop = () => {
      requestStop();
      if (isCustom) child.kill("SIGTERM");
      else child.send?.("stop");
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    child.once("error", reject);
    child.once("exit", (code) => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolveExit(code);
    });
  });
}
function recordDeath(times: number[], limit: number): boolean {
  const now = Date.now();
  times.push(now);
  while (times.length && now - times[0]! > 3_600_000) times.shift();
  return times.length < limit;
}
function wait(milliseconds: number): Promise<void> {
  return new Promise((resolveWait) => setTimeout(resolveWait, milliseconds));
}
function defaultShiftArgs(): string[] {
  const script = fileURLToPath(import.meta.url);
  const args = process.argv.slice(2).filter((arg) => arg !== "night");
  return ["--experimental-strip-types", script, "shift", ...args];
}

export function verifyNight(
  repo: string, night?: string,
): { ok: true } | { ok: false; seq: number; reason: string } {
  const runs = join(repo, "runs");
  const selected = night ?? newestNight(runs);
  if (!selected) return { ok: false, seq: 0, reason: "no night ledger found" };
  // A name from the command line must not climb out of runs/.
  if (!isNightName(selected)) return { ok: false, seq: 0, reason: `not a night: ${selected}` };
  const file = join(runs, selected, "events.jsonl");
  if (!existsSync(file)) return { ok: false, seq: 0, reason: `no ledger for ${selected}` };
  try { return verifyLedger(readLedger(file)); }
  catch { return { ok: false, seq: 1, reason: "invalid JSON" }; }
}

async function handleShift(args: CommandArgs): Promise<void> {
  const fileReport = async (ledger: Ledger) => {
    const report = await import("./report.ts");
    const config = loadConfig(args.repo, process.env);
    await report.fileReport({ config, ledger, model: crewModel(config, config.tirion.env) });
  };
  await workShift({ repo: args.repo, hours: args.hours, once: args.once, fileReport });
}
async function handleNight(args: CommandArgs): Promise<void> {
  await runNightParent({ once: args.once });
}
async function handleVerify(args: CommandArgs): Promise<void> {
  const check = verifyNight(args.repo, args.positionals[1]);
  if (check.ok) { console.log("Ledger chain intact."); return; }
  console.error(`Invalid ledger at ${check.seq}: ${check.reason}`);
  process.exitCode = 1;
}
async function handleDrill(): Promise<void> {
  try {
    const { runDrill } = await import("./drill.ts");
    if (!await runDrill()) process.exitCode = 1;
  } catch (error) {
    console.error(`Drill failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
async function handleDoctor(args: CommandArgs): Promise<void> {
  const { doctor } = await import("./doctor.ts");
  process.exitCode = await doctor(args.repo);
}
async function handleOptional(args: CommandArgs): Promise<void> {
  const command = args.positionals[0]!;
  const paths: Record<string, string> = { dashboard: "./dashboard.ts", report: "./report.ts" };
  const names: Record<string, string> = { dashboard: "dashboard", report: "report" };
  try {
    const module = await import(paths[command]!) as Record<string, unknown>;
    const handler = module[names[command]!];
    if (typeof handler !== "function") throw new Error(`No ${command} handler is exported.`);
    const input = command === "dashboard"
      ? { repo: args.repo, port: args.port }
      : { repo: args.repo, night: args.positionals[1] };
    await handler(input);
  } catch (error) {
    console.error(`${command} unavailable: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
function printHelp(): void {
  console.log([
    "catburglar commands:",
    "  night      Run and supervise shifts",
    "  shift      Work one shift",
    "  dashboard  Serve the live dashboard",
    "  report     Write a morning report",
    "  verify     Check a night ledger chain",
    "  drill      Prove crash recovery",
    "  doctor     Check setup and integrations",
    "  help       Show this help",
  ].join("\n"));
}
async function main(): Promise<void> {
  const parsed = parseArgs({
    options: {
      hours: { type: "string", default: "8" },
      once: { type: "boolean", default: false },
      port: { type: "string", default: "4747" },
    },
    allowPositionals: true,
  });
  const args: CommandArgs = {
    positionals: parsed.positionals,
    hours: Number(parsed.values.hours),
    once: parsed.values.once,
    port: Number(parsed.values.port),
    repo: process.cwd(),
  };
  // Loaded once here; the shift the night parent starts inherits it with the rest of the environment.
  loadEnvFile(join(args.repo, ".env"));
  const handlers: Record<string, Command> = {
    night: handleNight,
    shift: handleShift,
    verify: handleVerify,
    drill: async () => await handleDrill(),
    doctor: handleDoctor,
    dashboard: handleOptional,
    report: handleOptional,
    help: async () => printHelp(),
  };
  const handler = handlers[args.positionals[0] ?? "help"];
  if (handler) await handler(args);
  else printHelp();
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
