import { spawn } from "node:child_process";
import { platform } from "node:os";
import { win32 } from "node:path";
import type { ChildProcess } from "node:child_process";

// Windows' own taskkill, named in full so a program called taskkill earlier on PATH can't stand in for it.
export const TASKKILL = win32.join(process.env.SystemRoot ?? String.raw`C:\Windows`, "System32", "taskkill.exe");

export interface ProcResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

function cleanEnv(overrides?: Record<string, string>): Record<string, string | undefined> {
  const env = { ...process.env } as Record<string, string | undefined>;
  for (const name of Object.keys(env)) {
    if (/(TOKEN|SECRET|PASSWORD|API_KEY|_KEY)$/i.test(name) || name === "NODE_TEST_CONTEXT") delete env[name];
  }
  Object.assign(env, overrides);
  return env;
}

function killTree(child: ChildProcess): void {
  if (platform() === "win32") {
    const killer = spawn(TASKKILL, ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    killer.once("error", () => child.kill());
    return;
  }
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function collect(
  child: ChildProcess,
  maxOutput: number,
  started: number,
  timeoutMs: number,
  resolve: (result: ProcResult) => void,
  reject: (error: Error) => void,
  signal?: AbortSignal,
): void {
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let settled = false;
  let stdinError: Error | undefined;
  let aborted = false;
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    stdout = (stdout + chunk).slice(-maxOutput);
  });
  child.stderr?.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-maxOutput);
  });
  child.stdin?.on("error", (error) => {
    stdinError = error;
  });
  child.once("error", (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(error);
  });
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(child);
  }, timeoutMs);
  const onAbort = () => {
    aborted = true;
    killTree(child);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  child.once("close", (code) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    if (stdinError && code !== 0) stderr = (stderr + `\nstdin error: ${stdinError.message}`).slice(-maxOutput);
    resolve({ code: timedOut || aborted ? null : code, stdout, stderr, timedOut, durationMs: Date.now() - started });
  });
}

export function runProgram(
  command: string,
  args: readonly string[],
  options: {
    cwd: string;
    timeoutMs?: number;
    env?: Record<string, string>;
    input?: string;
    maxOutput?: number;
    signal?: AbortSignal;
  },
): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(command === "node" ? process.execPath : command, [...args], {
      cwd: options.cwd, env: cleanEnv(options.env), stdio: ["pipe", "pipe", "pipe"], detached: platform() !== "win32",
    });
    collect(child, options.maxOutput ?? 20_000, started, options.timeoutMs ?? 60_000, resolve, reject, options.signal);
    if (options.input !== undefined) child.stdin?.end(options.input);
    else child.stdin?.end();
  });
}

