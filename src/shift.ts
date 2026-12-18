import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve, extname, relative, basename } from "node:path";
import { platform } from "node:os";
import { byNightOrder, Ledger, readLedger } from "./ledger.ts";
import { foldNight, TIRION_UNAVAILABLE } from "./night.ts";
import type { NightView } from "./night.ts";
import { loadConfig } from "./config.ts";
import { caseJob } from "./casing.ts";
import { breakIn } from "./breakin.ts";
import { deliver, GitHubHost } from "./delivery.ts";
import { CrewMemory } from "./crew.ts";
import type { Kit } from "./crew.ts";
import { Locksmith } from "./tirion.ts";
import { crewModel } from "./model.ts";
import { Sonar } from "./sonar.ts";
import { Worktree, removeStaleWorktrees, changedFiles, headOf, baseRef, fetchOrigin } from "./worktree.ts";
import { listMutants } from "./mutants.ts";
import { runProgram, TASKKILL } from "./proc.ts";
import { fileURLToPath } from "node:url";

export function acquireShiftLock(path: string): () => void {
  mkdirSync(join(path, ".."), { recursive: true });
  const stale = (): boolean => {
    try {
      const stat = readFileSync(path, "utf8");
      const lock = JSON.parse(stat) as { pid?: number; time?: number };
      if (Date.now() - (lock.time ?? 0) > 90_000) return true;
      if (typeof lock.pid !== "number") return true;
      try { process.kill(lock.pid, 0); return false; } catch { return true; }
    } catch { return true; }
  };
  if (existsSync(path) && !stale()) throw new Error("A shift is already running");
  rmSync(path, { force: true });
  const write = () => writeFileSync(path, JSON.stringify({ pid: process.pid, time: Date.now() }));
  write();
  const timer = setInterval(write, 30_000);
  return () => { clearInterval(timer); rmSync(path, { force: true }); };
}

export interface ShiftWorkRunner { run(): Promise<void> }
export interface ShiftOptions {
  repo?: string; hours?: number; once?: boolean; retryMinutes?: number; patrolMinutes?: number;
  locksmith?: Kit["locksmith"];
  fileReport?: (ledger: Ledger) => Promise<void> | void;
  runWork?: (context: { night: string; ledger: Ledger; shouldStop: () => boolean }) => Promise<ShiftWorkRunner>;
}

interface ShiftControl {
  orders: number;
  unavailable: number;
  paused: boolean;
  probe: boolean;
  downTrouble: boolean;
  capTrouble: boolean;
}

function latestUnavailableEvent(events: readonly import("./ledger.ts").LedgerEvent[]): boolean {
  const troubleIndex = events.findLastIndex((event) =>
    event.kind === "trouble" && event.data.what === TIRION_UNAVAILABLE,
  );
  const recoveryIndex = events.findLastIndex((event) => event.kind === "locksmith.recovered");
  return troubleIndex > recoveryIndex;
}

function shiftControl(ledger: Ledger): ShiftControl {
  return {
    orders: ledger.events.filter((event) => event.kind === "lock.ordered").length,
    unavailable: 0,
    paused: latestUnavailableEvent(ledger.events), probe: false,
    // Only the outage in progress counts, so a later outage gets its own trouble.
    downTrouble: latestUnavailableEvent(ledger.events),
    capTrouble: ledger.events.some((event) =>
      event.kind === "trouble" && event.data.what === "locksPerNight cap reached",
    ),
  };
}

export async function workShift(options: ShiftOptions = {}): Promise<NightView> {
  const repo = resolve(options.repo ?? process.cwd());
  const home = join(repo, ".catburglar");
  mkdirSync(home, { recursive: true });
  const release = acquireShiftLock(join(home, "shift.lock"));
  let stopRequested = false;
  let signalCount = 0;
  const onMessage = (message: unknown) => { if (message === "stop") stopRequested = true; };
  process.on("message", onMessage);
  const stopSignals = ["SIGINT", "SIGTERM"] as const;
  const onSignal = () => { signalCount++; if (signalCount > 1) process.exit(130); stopRequested = true; };
  for (const signal of stopSignals) process.on(signal, onSignal);
  try {
    const runs = join(repo, "runs");
    mkdirSync(runs, { recursive: true });
    const nights = readdirSync(runs).filter((name) => existsSync(join(runs, name, "events.jsonl"))).sort(byNightOrder);
    const candidate = [...nights].reverse().find((name) => {
      const view = foldNight(readLedger(join(runs, name, "events.jsonl")));
      return !view.endedAt && Date.now() - Date.parse(view.startedAt ?? "") < 86_400_000;
    });
    const night = candidate ?? nextNightName(runs);
    const folder = join(runs, night);
    mkdirSync(folder, { recursive: true });
    const logFile = join(folder, "shift.log");
    let ledger: Ledger;
    ledger = Ledger.open(join(folder, "events.jsonl"), { onEvent: (event) => logEvent(logFile, event, ledger.events) });
    const config = loadConfig(repo, process.env);
    const model = crewModel(config, config.tirion.env);
    const versionResult = await runProgram(config.tirion.command, ["--version"], {
      cwd: repo, env: config.tirion.env, timeoutMs: 10_000,
    }).catch(() => undefined);
    const version = versionResult?.code === 0 ? versionResult.stdout.trim() || "unknown" : "unknown";
    const modelName = model.name === "house rules (no model)" ? "house rules" : model.name;
    ledger.append("shift.clocked_in", {
      night, repo, hours: options.hours ?? 8, crew: { model: modelName, tirion: version },
    });
    const startedAt = foldNight(ledger.events).startedAt ?? new Date().toISOString();
    const deadline = Date.parse(startedAt) + (options.hours ?? 8) * 3_600_000;
    const shouldStop = () => stopRequested || Date.now() >= deadline;
    const control = shiftControl(ledger);
    const heartbeat = setInterval(() => appendHeartbeat(ledger), 60_000);
    const runWork = async () => {
      try {
        if (options.runWork) await (await options.runWork({ night, ledger, shouldStop })).run();
        else await runConfiguredWork(config, night, ledger, shouldStop, control, options.locksmith);
      } catch (error) { ledger.append("trouble", { what: error instanceof Error ? error.message : String(error) }); }
    };
    try {
      await runShiftWork({ repo, config, night, ledger, options, control, shouldStop, runWork });
    } finally { clearInterval(heartbeat); }
    if (options.once || shouldStop()) {
      await fileMorningReport(options, ledger);
      ledger.append("shift.clocked_out", {});
    }
    return foldNight(ledger.events);
  } finally {
    process.off("message", onMessage);
    for (const signal of stopSignals) process.off(signal, onSignal);
    release();
  }
}

// A report that fails must not stop the shift clocking out; the failure goes in the ledger instead.
async function fileMorningReport(options: ShiftOptions, ledger: Ledger): Promise<void> {
  try {
    await options.fileReport?.(ledger);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    ledger.append("trouble", { what: `Morning report failed: ${reason}` });
  }
}

function appendHeartbeat(ledger: Ledger): void {
  const doing = foldNight(ledger.events).doing ?? "idle";
  ledger.append("shift.heartbeat", { doing });
}
type ShiftWorkContext = {
  repo: string; config: ReturnType<typeof loadConfig>; night: string; ledger: Ledger;
  options: ShiftOptions; control: ShiftControl; shouldStop: () => boolean; runWork: () => Promise<void>;
};

async function runShiftWork(context: ShiftWorkContext): Promise<void> {
  await fetchOrigin(context.repo);
  await context.runWork();
  let base = await headOf(context.repo, await baseRef(context.repo, context.config.base)).catch(() => "");
  await retryWhileUnavailable(context);
  while (!context.options.once && !context.shouldStop()) {
    await retryWhileUnavailable(context);
    if (await waitForPatrol(context)) break;
    base = await runPatrol(context, base);
    await context.runWork();
  }
}
async function retryWhileUnavailable(context: ShiftWorkContext): Promise<void> {
  while (context.control.paused && !context.shouldStop()) {
    const delay = (context.options.retryMinutes ?? 20) * 60_000;
    if (await waitForRetry(delay, context.shouldStop)) return;
    context.control.probe = true;
    try {
      await runConfiguredWork(
        context.config, context.night, context.ledger, context.shouldStop, context.control, context.options.locksmith,
      );
    }
    finally { context.control.probe = false; }
  }
}
async function waitForPatrol(context: ShiftWorkContext): Promise<boolean> {
  const patrolMinutes = context.options.patrolMinutes ?? context.config.limits.patrolMinutes;
  const patrolAt = Date.now() + patrolMinutes * 60_000;
  while (!context.shouldStop() && Date.now() < patrolAt) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  return context.shouldStop();
}
async function runPatrol(context: ShiftWorkContext, previousBase: string): Promise<string> {
  await fetchOrigin(context.repo);
  const ref = await baseRef(context.repo, context.config.base);
  const currentBase = await headOf(context.repo, ref).catch(() => previousBase);
  const files = previousBase && currentBase !== previousBase
    ? await changedFiles(context.repo, previousBase, currentBase) : [];
  if (files.length) {
    context.ledger.append("shift.heartbeat", { doing: `patrol found ${files.length} changed files` });
    await runConfiguredWork(context.config, context.night, context.ledger, context.shouldStop, context.control,
      context.options.locksmith, { files, commit: currentBase.slice(0, 8) });
  } else context.ledger.append("patrol.idle", { doing: "idle" });
  return currentBase;
}
async function waitForRetry(milliseconds: number, shouldStop: () => boolean): Promise<boolean> {
  const deadline = Date.now() + milliseconds;
  while (!shouldStop() && Date.now() < deadline) await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  return shouldStop();
}

function writeCapTrouble(ledger: Ledger, control: ShiftControl): void {
  if (control.capTrouble) return;
  ledger.append("trouble", { what: "locksPerNight cap reached" });
  control.capTrouble = true;
}

function closeOpenWindows(kit: Kit, note: string, includeUntried = false): void {
  for (const job of foldNight(kit.ledger.events).jobs) {
    for (const window of job.windows) {
      if (window.state !== "open" && !(includeUntried && window.state === "dark")) continue;
      const previous = kit.ledger.events.filter((event) => event.kind === "window.closed" &&
        event.data.job === job.job && event.data.window === window.id && event.data.state === "waiting").length;
      kit.ledger.append("window.closed", {
        job: job.job, window: window.id, state: "waiting", try: previous + 1, note,
      });
    }
  }
}

function nextNightName(runs: string): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const base = `${year}-${month}-${day}`;
  let name = base;
  let suffix = 2;
  while (existsSync(join(runs, name))) name = `${base}-${suffix++}`;
  return name;
}

type LogEvent = { at: string; kind: string; data: Record<string, unknown> };
type LogFormatter = (event: LogEvent, events: readonly import("./ledger.ts").LedgerEvent[]) => string;
const logFormatters: Record<string, LogFormatter> = {
  "shift.clocked_in": (event) => `shift  clocked in ${String(event.data.night)}`,
  "shift.heartbeat": (event) => `shift  heartbeat ${String(event.data.doing)}`,
  "shift.clocked_out": () => "shift  clocked out",
  "workflow.step": (event) => {
    const name = String(event.data.workflow);
    const progress = `step ${String(event.data.stepNumber)} of ${String(event.data.steps)}`;
    return `${name}  ${progress} (${String(event.data.step)})`;
  },
  "workflow.resumed": (event) => `${String(event.data.workflow)}  resumed at ${String(event.data.step)}`,
  "job.cased": (event) => `job.cased  ${String(event.data.job)} (${String(event.data.file)})`,
  "window.open": formatWindowOpen,
  "window.closed": (event) => {
    return `window.closed  ${String(event.data.job)} ${String(event.data.window)} ${String(event.data.state)}`;
  },
  trouble: (event) => `trouble  ${String(event.data.what)}`,
  "job.delivered": (event) => `job.delivered  ${String(event.data.job)} ${String(event.data.outcome)}`,
};
function formatWindowOpen(event: LogEvent, events: readonly import("./ledger.ts").LedgerEvent[]): string {
  const job = events.find((item) => item.kind === "job.cased" && item.data.job === event.data.job);
  const windows = job?.data.windows as Array<{ id: string; line: number; label: string }> | undefined;
  const window = windows?.find((item) => item.id === event.data.window);
  const file = basename(String(job?.data.file ?? "source"));
  const detail = window ? `${file}:${window.line} ${window.label}` : `${file} ${String(event.data.window)}`;
  return `break-in  ${detail}`;
}
function logEvent(file: string, event: LogEvent, events: readonly import("./ledger.ts").LedgerEvent[]): void {
  const time = new Date(event.at).toLocaleTimeString("en-GB", { hour12: false });
  const detail = logFormatters[event.kind]?.(event, events) ?? event.kind;
  writeFileSync(file, `${time}  ${detail}\n`, { flag: "a" });
}

function filesUnder(root: string, folders: string[]): string[] {
  const files: string[] = [];
  for (const folder of folders) {
    const walk = (directory: string): void => {
      if (!existsSync(directory)) return;
      for (const name of readdirSync(directory)) {
        const path = join(directory, name);
        if (statSync(path).isDirectory()) walk(path);
        else if ([".js", ".ts", ".mjs", ".cjs", ".jsx", ".tsx"].includes(extname(path))) files.push(path);
      }
    };
    walk(join(root, folder));
  }
  return files;
}

type SourceCandidate = { room: Kit["config"]["rooms"][number]; file: string; coverage: number; complexity: number };
type SourceUpdate = { files: string[]; commit: string };
async function runConfiguredWork(
  config: ReturnType<typeof loadConfig>, night: string, ledger: Ledger,
  shouldStop: () => boolean, control: ShiftControl, locksmithOverride?: Kit["locksmith"],
  update?: SourceUpdate,
): Promise<void> {
  await removeStaleWorktrees(config.repo, config.home);
  // No fetch here: a pass works from the same commit the patrol before it compared.
  const working = { ...config, base: await baseRef(config.repo, config.base) };
  const tree = await Worktree.create(working.repo, working.home, working.base, working.rooms.map((room) => room.dir));
  const memory = await CrewMemory.open(join(working.home, "memory.sqlite"));
  const { kit, locksmith } = createKit(working, night, ledger, tree, memory, control, locksmithOverride);
  try {
    const sources = await collectSources(kit, update);
    await processSources(kit, sources, shouldStop, control, update);
    await deliverPending(kit, shouldStop);
  } finally {
    locksmith?.dispose();
    await memory.close();
    await tree.remove();
  }
}
function createKit(
  config: ReturnType<typeof loadConfig>, night: string, ledger: Ledger, tree: Worktree,
  memory: CrewMemory, control: ShiftControl, override?: Kit["locksmith"],
): { kit: Kit; locksmith?: Locksmith } {
  const locksmith = override ? undefined : process.env.CATBURGLAR_STANDIN !== "1"
    ? new Locksmith({ ...config.tirion, sessions: join(config.home, "sessions.json") }) : undefined;
  const adapter = override ?? locksmith ?? standinLocksmith();
  const ordered: Kit["locksmith"] = {
    order: async (request) => {
      control.orders++;
      ledger.append("lock.ordered", { label: request.label, count: control.orders });
      const reply = await adapter.order(request);
      control.unavailable = reply.kind === "unavailable" ? control.unavailable + 1 : 0;
      return reply;
    },
  };
  const kit: Kit = {
    config, ledger, tree, locksmith: ordered, memory, night, model: crewModel(config, config.tirion.env),
    host: new GitHubHost(config.repo), ...(config.sonar ? { sonar: new Sonar(config.sonar) } : {}),
  };
  return { kit, ...(locksmith ? { locksmith } : {}) };
}
function standinLocksmith(): Kit["locksmith"] {
  return { order: async (request) => {
    const fixture = fileURLToPath(new URL("../test/fixtures/standin-locksmith.mjs", import.meta.url));
    const result = await runProgram(process.execPath, [fixture], {
      cwd: request.cwd, timeoutMs: request.timeoutMs, input: request.prompt,
    });
    if (result.code === 0) {
      return {
        kind: "answer", verdict: "lock_fitted",
        note: "Stand-in locksmith wrote the prepared test.", vortex: "off",
      };
    }
    return { kind: "failed", reason: result.stderr || "Stand-in locksmith failed." };
  } };
}
async function collectSources(kit: Kit, update?: SourceUpdate): Promise<SourceCandidate[]> {
  const { config, ledger } = kit;
  const view = foldNight(ledger.events);
  const intel = config.sonar ? await new Sonar(config.sonar).intel().catch(() => new Map()) : undefined;
  const sources: SourceCandidate[] = [];
  for (const room of config.rooms) {
    // The worktree holds the base commit; your checkout may be on another branch or behind origin.
    const root = resolve(kit.tree.path, room.dir);
    for (const full of filesUnder(root, room.src)) {
      const file = relative(kit.tree.path, full).replaceAll("\\", "/");
      if (update && !update.files.includes(file)) continue;
      if (isCompletedSource(view, room.id, file) && !update) continue;
      const measure = intel?.get(file);
      sources.push({
        room, file, coverage: measure?.coverage ?? Number.POSITIVE_INFINITY,
        complexity: measure?.complexity ?? 0,
      });
    }
  }
  return sources.sort((a, b) => a.coverage - b.coverage || b.complexity - a.complexity || a.file.localeCompare(b.file));
}
function isCompletedSource(view: NightView, room: string, file: string): boolean {
  const job = view.jobs.find((item) => item.room === room && item.file === file);
  return Boolean(job?.windows.length && job.windows.every((window) =>
    ["caught", "locked", "unprovable", "suspicious", "escaped"].includes(window.state)));
}
async function processSources(
  kit: Kit, sources: SourceCandidate[], shouldStop: () => boolean, control: ShiftControl, update?: SourceUpdate,
): Promise<void> {
  for (const source of sources) {
    if (shouldStop() || (control.paused && !control.probe)) return;
    await processSource(
      kit, source.room, source.file, kit.config.limits.locksPerNight, shouldStop, control, update?.commit,
    );
    if (control.paused) return;
  }
}
async function deliverPending(kit: Kit, shouldStop: () => boolean): Promise<void> {
  for (const job of foldNight(kit.ledger.events).jobs) {
    if (shouldStop()) return;
    if (!job.delivery) await deliver(kit, job.job);
  }
}

async function processSource(
  kit: Kit, room: Kit["config"]["rooms"][number], file: string, cap: number,
  shouldStop: () => boolean, control: ShiftControl, commit?: string,
): Promise<void> {
  const job = `${room.id}/${file.replaceAll("\\", "/")}${commit ? `@${commit}` : ""}`;
  try {
    kit.ledger.append("shift.heartbeat", { doing: `job ${job}` });
    await processSourceWindows({ kit, room, file, job, cap, shouldStop, control });
  } catch (error) { appendJobTrouble(kit, job, error); }
}
type SourceContext = {
  kit: Kit; room: Kit["config"]["rooms"][number]; file: string; job: string; cap: number;
  shouldStop: () => boolean; control: ShiftControl;
};
async function processSourceWindows(context: SourceContext): Promise<void> {
  const previous = foldNight(context.kit.ledger.events).jobs.find((item) => item.job === context.job);
  const windows = previous?.windows ?? await caseJob(context.kit, {
    job: context.job, room: context.room, file: context.file,
  });
  const text = readFileSync(join(context.kit.tree.path, context.file), "utf8");
  const mutants = new Map(listMutants(context.file, text).map((mutant) => [mutant.id, mutant]));
  let index = 0;
  while (index < windows.length) {
    if (context.shouldStop() || (context.control.paused && !context.control.probe)) return;
    const result = await processWindow(context, windows[index++]!, mutants);
    if (result === "stop") return;
    if (result === "restart") index = 0;
  }
}
type WindowResult = "continue" | "stop" | "restart";
async function processWindow(
  context: SourceContext, window: { id: string }, mutants: Map<string, import("./mutants.ts").Mutant>,
): Promise<WindowResult> {
  const { kit, job, control } = context;
  kit.ledger.append("shift.heartbeat", { doing: `job ${job} window ${window.id}` });
  const source = foldNight(kit.ledger.events).jobs.find((item) => item.job === job);
  const current = source?.windows.find((item) => item.id === window.id);
  if (current && ["caught", "locked", "unprovable", "suspicious", "escaped"].includes(current.state)) return "continue";
  const wasProbe = control.paused && control.probe;
  if (wasProbe) control.probe = false;
  if (control.orders >= context.cap) {
    writeCapTrouble(kit.ledger, control);
    closeOpenWindows(kit, "Lock order cap reached.", true);
    return "stop";
  }
  const mutant = mutants.get(window.id);
  if (!mutant) return "continue";
  try {
    const state = await breakIn(kit, { job, room: context.room, mutant });
    if (state === "waiting") return unavailableWindow(context, wasProbe);
    if (!wasProbe) return "continue";
    kit.ledger.append("locksmith.recovered", {});
    control.paused = false;
    control.downTrouble = false;
    return "restart";
  } catch (error) {
    appendJobTrouble(kit, job, error);
    return "continue";
  }
}
function unavailableWindow(context: SourceContext, wasProbe: boolean): WindowResult {
  if (wasProbe) return "stop";
  if (context.control.unavailable < 3) return "continue";
  context.control.paused = true;
  if (!context.control.downTrouble) {
    context.kit.ledger.append("trouble", { what: TIRION_UNAVAILABLE });
    context.control.downTrouble = true;
  }
  closeOpenWindows(context.kit, "Tirion unavailable.");
  return "stop";
}
function appendJobTrouble(kit: Kit, job: string, error: unknown): void {
  kit.ledger.append("trouble", { what: `Job ${job}: ${error instanceof Error ? error.message : String(error)}` });
}

export async function killShiftProcess(pid: number): Promise<void> {
  if (platform() === "win32") {
    await runTaskkill(pid);
    return;
  }
  try { process.kill(-pid, "SIGKILL"); } catch { process.kill(pid, "SIGKILL"); }
}
async function runTaskkill(pid: number): Promise<void> {
  const killer = spawn(TASKKILL, ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  await new Promise<void>((resolveKill, rejectKill) => {
    killer.once("error", rejectKill);
    killer.once("close", () => resolveKill());
  });
}
