import { statfsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { Sonar } from "./sonar.ts";
import { runProgram } from "./proc.ts";
import { Worktree } from "./worktree.ts";

interface Result { failed: boolean }
type ProgramResult = { code: number | null; timedOut: boolean };

async function safeProgram(
  command: string, args: string[], cwd: string, timeoutMs = 15_000,
  env?: Record<string, string>,
): Promise<ProgramResult> {
  try { return await runProgram(command, args, { cwd, timeoutMs, ...(env ? { env } : {}) }); }
  catch { return { code: null, timedOut: false }; }
}
function required(result: Result, label: string, ok: boolean, fix: string): void {
  if (ok) { console.log(`${label}: ok`); return; }
  console.log(`${label}: FAILED — ${fix}`);
  result.failed = true;
}
function warning(label: string, ok: boolean, message: string): void {
  if (ok) console.log(`${label}: ready`);
  else console.log(`${label}: warning — ${message}`);
}
function checkNode(result: Result): void {
  const version = process.versions.node.split(".").map(Number);
  const supported = version[0]! > 22 || (version[0] === 22 && version[1]! >= 18);
  required(result, "Node.js", supported, "Install Node.js 22.18 or newer.");
}
function checkDisk(repo: string, result: Result): void {
  try {
    const available = statfsSync(repo).bavail * statfsSync(repo).bsize;
    required(result, "Free disk", available >= 2_000_000_000, "Free 2 GB of disk space.");
  } catch { required(result, "Free disk", false, "Check disk access and free 2 GB of space."); }
}
function readDoctorConfig(repo: string, env: Record<string, string | undefined>, result: Result): Config | undefined {
  try {
    const config = loadConfig(repo, env);
    required(result, "Configuration", true, "Fix catburglar.config.json.");
    return config;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    required(result, "Configuration", false, `Fix catburglar.config.json: ${detail}`);
    return undefined;
  }
}
async function checkRepository(repo: string, config: Config, result: Result): Promise<boolean> {
  const isRepo = await safeProgram("git", ["rev-parse", "--show-toplevel"], repo);
  required(result, "Git repository", isRepo.code === 0, "Run git init in the repository.");
  const base = await safeProgram("git", ["show-ref", "--verify", "--quiet", `refs/heads/${config.base}`], repo);
  required(result, `Base branch (${config.base})`, base.code === 0, `Create or configure the ${config.base} branch.`);
  return isRepo.code === 0 && base.code === 0;
}
async function checkRoomSuites(repo: string, config: Config, result: Result, hasBase: boolean): Promise<void> {
  if (!hasBase) {
    for (const room of config.rooms) {
      required(result, `Suite (${room.id})`, false, `Make the ${room.id} test command pass on ${config.base}.`);
    }
    return;
  }
  const tree = await makeDoctorTree(repo, config);
  if (!tree) {
    for (const room of config.rooms) {
      required(result, `Suite (${room.id})`, false, `Make the ${room.id} test command pass on ${config.base}.`);
    }
    return;
  }
  try {
    for (const room of config.rooms) {
      const cwd = join(tree.path, room.dir);
      const suite = await safeProgram(room.test.command, room.test.args, cwd, room.timeoutMs);
      const passed = suite.code === 0 && !suite.timedOut;
      required(result, `Suite (${room.id})`, passed, `Make the ${room.id} test command pass on ${config.base}.`);
    }
  } finally { await tree.remove(); }
}
async function makeDoctorTree(repo: string, config: Config): Promise<Worktree | undefined> {
  try {
    return await Worktree.create(
      repo, join(config.home, "doctor"), config.base, config.rooms.map((room) => room.dir),
    );
  }
  catch { return undefined; }
}
async function checkTirion(repo: string, config: Config, result: Result): Promise<void> {
  const status = await safeProgram(config.tirion.command, ["auth", "status"], repo, 15_000, config.tirion.env);
  required(result, "Tirion", status.code === 0, "Sign in with tirion auth.");
}
async function checkServices(repo: string, config: Config, env: Record<string, string | undefined>): Promise<void> {
  if (config.sonar) {
    const gate = await new Sonar(config.sonar).mainGate();
    console.log(`SonarQube main gate: ${gate.status}`);
    warning("SonarQube", gate.status !== "none", "the night cannot read project intel or the quality gate.");
    warning("SonarQube token", Boolean(config.sonar.token), "set SONAR_TOKEN to authenticate to SonarQube.");
    const vortex = await safeProgram("vortex", ["status"], repo);
    warning("Vortex", vortex.code === 0, "the locksmith cannot use Vortex checks.");
  } else {
    warning("SonarQube", false, "the night cannot use coverage ordering or quality gates.");
    warning("SonarQube token", Boolean(env.SONAR_TOKEN), "set SONAR_TOKEN to authenticate to SonarQube.");
    warning("Vortex", false, "the locksmith cannot use Vortex checks.");
  }
  const gh = await safeProgram("gh", ["auth", "status"], repo);
  const remote = await safeProgram("git", ["remote", "get-url", "origin"], repo);
  warning("GitHub", gh.code === 0 && remote.code === 0, "the night cannot deliver branches or open pull requests.");
}
export async function doctor(
  repo = process.cwd(), env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const result: Result = { failed: false };
  checkNode(result);
  const config = readDoctorConfig(repo, env, result);
  if (!config) return 1;
  const hasBase = await checkRepository(repo, config, result);
  await checkRoomSuites(repo, config, result, hasBase);
  await checkTirion(repo, config, result);
  await checkServices(repo, config, env);
  checkDisk(repo, result);
  return result.failed ? 1 : 0;
}
