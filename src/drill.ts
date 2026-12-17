import { mkdtemp, cp, rm, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { platform } from "node:os";
import { spawn } from "node:child_process";
import { readLedger, verifyLedger } from "./ledger.ts";
import { foldNight } from "./night.ts";
import { killShiftProcess } from "./shift.ts";
import { runProgram } from "./proc.ts";

export async function runDrill(output: (line: string) => void = console.log): Promise<boolean> {
  let root: string | undefined;
  try {
    root = await mkdtemp(join(tmpdir(), "catburglar-drill-"));
    await prepareDrillRepo(root);
    const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
    const args = ["--experimental-strip-types", cli, "shift", "--once"];
    const first = spawn(process.execPath, args, {
      cwd: root, detached: platform() !== "win32", stdio: "inherit",
      env: {
        ...process.env, CATBURGLAR_STANDIN: "1", CATBURGLAR_STANDIN_DELAY_MS: "8000",
        CATBURGLAR_STANDIN_MARKER: join(root, "standin-locking"),
      },
    });
    const path = join(root, "runs", "");
    const ledgerPath = await waitForPlant(path, 30_000);
    await waitForFile(join(root, "standin-locking"), 30_000);
    const midLockEvents = readLedger(ledgerPath);
    const lastBreakInStep = [...midLockEvents].reverse().find((event) =>
      event.kind === "workflow.step" && event.data.workflow === "break-in");
    if (!lastBreakInStep) throw new Error("Drill did not reach a break-in step.");
    const inFlightStep = nextBreakInStep(String(lastBreakInStep.data.step));
    const inFlightKey = String(lastBreakInStep.data.key);
    await killTree(first);
    const second = spawn(process.execPath, args, {
      cwd: root, detached: platform() !== "win32", stdio: "inherit",
      env: {
        ...process.env, CATBURGLAR_STANDIN: "1", CATBURGLAR_STANDIN_DELAY_MS: "8000",
        CATBURGLAR_STANDIN_MARKER: join(root, "standin-locking"),
      },
    });
    await waitChild(second);
    const events = readLedger(ledgerPath);
    const verified = verifyLedger(events).ok;
    const fitted = foldNight(events).counts.locked > 0;
    const previousSteps = midLockEvents.filter((event) => event.kind === "workflow.step");
    const duplicates = previousSteps.some((prior) => events.filter((event) => event.kind === "workflow.step" &&
      event.data.key === prior.data.key && event.data.step === prior.data.step).length > 1);
    const resumed = events.some((event) => event.kind === "workflow.resumed" &&
      event.data.key === inFlightKey && event.data.step === inFlightStep);
    const clockedOut = events.some((event) => event.kind === "shift.clocked_out");
    const proofs: Array<[string, boolean]> = [
      ["ledger chain intact", verified],
      ["at least one lock fitted", fitted],
      ["finished steps were not repeated", !duplicates],
      ["same workflow key resumed at the in-flight step", resumed],
      ["shift clocked out", clockedOut],
    ];
    output("Drill uses a stand-in locksmith; it proves recovery, not test writing.");
    for (const [label, ok] of proofs) output(`${ok ? "PASS" : "FAIL"}  ${label}`);
    if (proofs.some(([, ok]) => !ok)) {
      const details = events.filter((event) =>
        event.kind === "workflow.resumed" || event.kind === "window.closed" || event.kind === "trouble",
      );
      output(details.map((event) => `${event.kind}:${JSON.stringify(event.data)}`).join(" | "));
    }
    return proofs.every(([, ok]) => ok);
  } catch (error) {
    reportFailedDrill(output, error);
    return false;
  } finally {
    if (root) await rm(root, { recursive: true, force: true });
  }
}

async function prepareDrillRepo(root: string): Promise<void> {
  const source = fileURLToPath(new URL("../demo/corner-shop", import.meta.url));
  await cp(source, join(root, "demo", "corner-shop"), { recursive: true });
  await mkdir(join(root, "runs"), { recursive: true });
  await mkdir(join(root, "demo", "corner-shop", "test", "nightshift"), { recursive: true });
  await writeFile(join(root, "demo", "corner-shop", "test", "nightshift", ".gitkeep"), "");
  const config = {
    base: "main", merge: "hold", limits: { windowsPerFile: 1, locksPerNight: 2 },
    rooms: [{ id: "corner-shop", dir: "demo/corner-shop", src: ["src"], tests: "test/nightshift",
      test: { command: "node", args: ["--test"] }, timeoutMs: 15_000 }],
  };
  await writeFile(join(root, "catburglar.config.json"), JSON.stringify(config));
  await git(root, ["init", "-b", "main"]);
  await git(root, ["config", "user.name", "Drill"]);
  await git(root, ["config", "user.email", "drill@example.invalid"]);
  await git(root, ["add", "."]);
  await git(root, ["-c", "commit.gpgsign=false", "commit", "-m", "base"]);
}

async function git(cwd: string, args: string[]): Promise<void> {
  const result = await runProgram("git", args, { cwd, timeoutMs: 30_000 });
  if (result.code !== 0) throw new Error(result.stderr || `git ${args[0]} failed`);
}

async function waitForFile(file: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(file) && Date.now() < deadline) await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  if (!existsSync(file)) throw new Error("Stand-in locksmith did not enter the lock step within 30 seconds.");
}

async function waitForPlant(runs: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const folders = await import("node:fs/promises").then((fs) => fs.readdir(runs));
    for (const folder of folders) {
      const ledger = join(runs, folder, "events.jsonl");
      if (!existsSync(ledger)) continue;
      try {
        const events = readLedger(ledger);
        if (events.some((event) => event.kind === "workflow.step" &&
          event.data.workflow === "break-in" && event.data.step === "plant")) return ledger;
      } catch { continue; }
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  const folders = await (await import("node:fs/promises")).readdir(runs);
  const evidence = folders.flatMap((folder) => {
    const file = join(runs, folder, "events.jsonl");
    if (!existsSync(file)) return [];
    try { return readLedger(file).filter((event) => event.kind === "trouble").map((event) => String(event.data.what)); }
    catch { return []; }
  });
  const detail = evidence.length ? ` ${evidence.join("; ")}` : "";
  throw new Error(`Shift child did not reach the plant step within 30 seconds.${detail}`);
}

async function killTree(child: ReturnType<typeof spawn>): Promise<void> {
  if (!child.pid) throw new Error("Shift child has no process id.");
  const exited = waitChild(child);
  await killShiftProcess(child.pid);
  await exited;
}
function nextBreakInStep(step: string): string {
  const steps = ["plant", "dossier", "lock", "inspect", "evidence", "final"];
  const index = steps.indexOf(step);
  return steps[Math.min(index + 1, steps.length - 1)] ?? "lock";
}
function reportFailedDrill(output: (line: string) => void, error: unknown): void {
  const proofs = [
    "ledger chain intact", "at least one lock fitted", "finished steps were not repeated",
    "same workflow key resumed at the in-flight step", "shift clocked out",
  ];
  for (const proof of proofs) output(`FAIL  ${proof}`);
  const detail = error instanceof Error ? error.message : String(error);
  output(`Drill failed: ${detail}`);
}

async function waitChild(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolveExit, reject) => {
    child.once("error", reject);
    child.once("exit", () => resolveExit());
  });
}

