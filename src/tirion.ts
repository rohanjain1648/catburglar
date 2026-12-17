import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile,
} from "@future-agi/omega-core";
import { runProgram } from "./proc.ts";

export interface LockOrder {
  prompt: string;
  cwd: string;
  timeoutMs: number;
  label: string;
}
export type LockReply =
  | {
      kind: "answer";
      verdict: "lock_fitted" | "no_visible_effect" | "original_looks_wrong";
      note: string;
      session?: string;
      costUsd?: number;
      vortex: "checked" | "off" | "unknown";
    }
  | { kind: "unavailable"; reason: string }
  | { kind: "failed"; reason: string };
type Options = { command: string; args?: string[]; env: Record<string, string>; sessions: string };
type TirionResult = {
  structured_output?: unknown;
  session_id?: unknown;
  usage?: { session?: { estimated_usd_micros?: number } };
  vortex?: { phase?: string; available_tools?: unknown[] };
  final_text?: unknown;
};
type Reply = { verdict: "lock_fitted" | "no_visible_effect" | "original_looks_wrong"; note: string };
const schema = JSON.stringify({
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["lock_fitted", "no_visible_effect", "original_looks_wrong"] },
    note: { type: "string" },
  },
  required: ["verdict", "note"],
  additionalProperties: false,
});

export class Locksmith {
  private readonly options: Options;
  private readonly supervisor: SubagentSupervisor;

  constructor(options: Options) {
    this.options = options;
    mkdirSync(dirname(options.sessions), { recursive: true });
    const store = new FileSubagentSessionStore(options.sessions);
    this.supervisor = new SubagentSupervisor({ store });
  }

  async order(order: LockOrder): Promise<LockReply> {
    const args = this.commandArgs();
    const profile = createShellSubagentProfile({
      id: "tirion-locksmith",
      name: "Tirion Locksmith",
      command: this.options.command,
      args,
      cwd: order.cwd,
      env: this.options.env,
      timeoutMs: order.timeoutMs,
    });
    try {
      const session = await this.supervisor.start({
        task: order.prompt,
        stdin: order.prompt,
        cwd: order.cwd,
        timeoutMs: order.timeoutMs,
        profile,
        sandbox: new LocalSandbox({ mode: "local", root: order.cwd, inheritEnv: false }),
      });
      return this.reply(await this.supervisor.wait(session.id));
    } catch (error) {
      if (isStartError(error)) return { kind: "unavailable", reason: safeReason(error) };
      return { kind: "failed", reason: safeReason(error) };
    }
  }

  private commandArgs(): string[] {
    return [
      ...(this.options.args ?? []),
      "--prompt", "-", "--format", "result-json", "--output-schema", schema,
      "--access", "workspace", "--prompt-permission-mode", "fail-on-ask",
      "--no-subagents", "--no-memory-auto-save", "--max-model-requests", "40",
    ];
  }

  private reply(session: Awaited<ReturnType<SubagentSupervisor["wait"]>>): LockReply {
    if (session.status !== "succeeded") {
      const result = session.result;
      const reason = trimReason(result?.stderr ?? "") || `Tirion ${session.status}`;
      if (result?.exitCode === 75) return { kind: "unavailable", reason };
      if (isStartMessage(reason)) return { kind: "unavailable", reason };
      return { kind: "failed", reason };
    }
    const parsed = parseResult(session.result?.stdout ?? "");
    if (!parsed) return { kind: "failed", reason: "Tirion returned no usable result" };
    const answer = validateReply(parsed.structured_output, parsed);
    if (!answer) return { kind: "failed", reason: "Tirion returned no valid structured answer" };
    const result: Extract<LockReply, { kind: "answer" }> = {
      kind: "answer",
      ...answer,
      vortex: vortexState(parsed),
    };
    if (typeof parsed.session_id === "string") result.session = parsed.session_id;
    const micros = parsed.usage?.session?.estimated_usd_micros;
    if (typeof micros === "number") result.costUsd = micros / 1_000_000;
    return result;
  }

  dispose(): void {
    this.supervisor.dispose();
  }
}

function parseResult(stdout: string): TirionResult | undefined {
  const lines = stdout.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as TirionResult;
    } catch {
      // Ignore non-JSON status lines emitted by the CLI.
    }
  }
  return undefined;
}

function validateReply(structured: unknown, parsed: TirionResult): Reply | undefined {
  const value = objectValue(structured) ?? objectValue(parseFinalText(parsed.final_text));
  if (!value || !["lock_fitted", "no_visible_effect", "original_looks_wrong"].includes(String(value.verdict))) {
    return undefined;
  }
  if (typeof value.note !== "string") return undefined;
  return { verdict: value.verdict as Reply["verdict"], note: value.note };
}

function parseFinalText(value: unknown): unknown {
  if (typeof value !== "string") return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function vortexState(result: TirionResult): "checked" | "off" | "unknown" {
  if (result.vortex?.available_tools?.length) return "checked";
  if (["unconfigured", "disabled"].includes(result.vortex?.phase ?? "")) return "off";
  return "unknown";
}

function isStartError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return (error as { code: unknown }).code === "ENOENT";
}

function isStartMessage(reason: string): boolean {
  return /ENOENT|could not start|failed to spawn/i.test(reason);
}

function safeReason(error: unknown): string {
  if (error instanceof Error) return trimReason(error.message);
  return "Could not start Tirion";
}

function trimReason(reason: string): string {
  return reason.slice(-1500);
}

export async function runTirionAsk(options: {
  command: string;
  args?: string[];
  env: Record<string, string>;
  prompt: string;
  cwd: string;
  signal?: AbortSignal;
}): Promise<{ text: string; usage?: unknown }> {
  if (options.signal?.aborted) throw options.signal.reason;
  const folder = await mkdtemp(join(tmpdir(), "catburglar-ask-"));
  try {
    const args = [
      ...(options.args ?? []), "--prompt", "-", "--format", "result-json", "--mode", "ask",
      "--ephemeral", "--no-subagents", "--no-memory-auto-save",
    ];
    const result = await runProgram(options.command, args, {
      cwd: folder,
      timeoutMs: 60_000,
      env: options.env,
      input: options.prompt,
      signal: options.signal,
    });
    if (options.signal?.aborted) throw options.signal.reason;
    if (result.timedOut || result.code !== 0) throw new Error("Tirion ask failed");
    const parsed = parseResult(result.stdout);
    if (!parsed || typeof parsed.final_text !== "string") throw new Error("Tirion returned no result");
    const answer: { text: string; usage?: unknown } = { text: parsed.final_text };
    if (parsed.usage !== undefined) answer.usage = parsed.usage;
    return answer;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export { schema as locksmithOutputSchema };
