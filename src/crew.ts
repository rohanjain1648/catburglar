import { SqliteMemoryStore } from "@future-agi/omega-core";
import type { AgentWorkflowCheckpoint, ModelProvider } from "@future-agi/omega-core";
import { agent, tool } from "@future-agi/omega-sdk";
import type { Config } from "./config.ts";
import type { Ledger } from "./ledger.ts";
import type { Locksmith } from "./tirion.ts";
import type { Sonar } from "./sonar.ts";
import type { Worktree } from "./worktree.ts";

export interface CodeHost {
  ready(): Promise<string | undefined>;
  push(branch: string): Promise<void>;
  openPullRequest(branch: string, title: string, body: string): Promise<{ number: string; url: string }>;
  merge(number: string, commit: string): Promise<void>;
}

export interface Kit {
  config: Config;
  ledger: Ledger;
  tree: Worktree;
  locksmith: Pick<Locksmith, "order">;
  sonar?: Pick<Sonar, "intel" | "waitForGate">;
  model: { provider?: ModelProvider; name: string };
  memory: CrewMemory;
  host: CodeHost;
  night: string;
  onCheckpoint?: (checkpoint: AgentWorkflowCheckpoint) => void;
}

export class CrewMemory {
  private readonly store: SqliteMemoryStore;
  private constructor(store: SqliteMemoryStore) { this.store = store; }
  static async open(path: string): Promise<CrewMemory> {
    return new CrewMemory(await SqliteMemoryStore.open(path));
  }
  async remember(text: string, tags: string[]): Promise<void> {
    if ((await this.recall(text, 1)).includes(text)) return;
    await this.store.put({ content: text, tags, scope: "global", importance: 0.5, metadata: { source: "catburglar" } });
  }
  async recall(query: string, limit: number): Promise<string[]> {
    const safeLimit = Math.max(0, Math.floor(limit));
    const results = await this.store.search({ text: query, limit: safeLimit, scopes: ["global"] });
    return results.map((hit) => hit.record.content);
  }
  async close(): Promise<void> { await this.store.close(); }
}

export function burglar(model: { provider?: ModelProvider; name: string }, memory: CrewMemory) {
  const recall = tool({
    name: "recall_bug_memories",
    description: "Recall previous bugs from this repository.",
    inputSchema: { query: "string" },
    execute: async ({ query }: { query: string }) => ({ memories: await memory.recall(query, 10) }),
  });
  return agent({
    id: "burglar",
    name: "Burglar",
    instructions: "Choose believable, damaging bugs and explain user-visible behaviour. Return JSON only.",
    model: model.provider?.id ?? model.name,
    tools: [recall],
  });
}

export function nightWatch(model: { provider?: ModelProvider; name: string }) {
  return agent({
    id: "night-watch",
    name: "Night Watch",
    instructions: [
      "You write two lines of a morning report on a night spent planting bugs in a codebase to test its tests.",
      "Tone: a police blotter. Dry, short, honest. Never soften bad news.",
      "Use only numbers that appear in the facts. Plain text: no links, no markup. Each line 120 characters at most.",
      'Return JSON only: {"headline": string, "closing": string}.',
    ].join(" "),
    model: model.provider?.id ?? model.name,
  });
}

export function houseRules<T extends { id: string; functionName: string; kind: string }>(
  items: T[],
  count: number,
): T[] {
  const priority = [
    "boundary", "logic", "comparison", "return", "statement", "arithmetic", "negation", "boolean", "number",
  ];
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(item.functionName, [...(groups.get(item.functionName) ?? []), item]);
  const chosen: T[] = [];
  while (chosen.length < count) {
    let found = false;
    for (const kind of priority) {
      for (const group of groups.values()) {
        const index = group.findIndex((item) => item.kind === kind);
        if (index < 0 || chosen.length >= count) continue;
        chosen.push(group.splice(index, 1)[0]!);
        found = true;
      }
    }
    if (!found) break;
  }
  return chosen;
}

export function safeText(value: unknown): string {
  return (typeof value === "string" ? value : "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 280);
}

export function safeJson(text: string): unknown {
  try { return JSON.parse(text) as unknown; } catch { return undefined; }
}

export function validWindowIds(value: unknown, choices: Array<{ id: string }>): string[] {
  const windows = value && typeof value === "object" && "windows" in value && Array.isArray(value.windows)
    ? value.windows
    : [];
  const known = windows.filter((id): id is string =>
    typeof id === "string" && choices.some((choice) => choice.id === id));
  return [...new Set(known)];
}

export function fallbackIds<T extends { id: string; functionName: string; kind: string }>(
  items: T[],
  ids: string[],
  count: number,
): string[] {
  const selected = [...new Set(ids)].slice(0, count);
  for (const item of houseRules(items, count)) {
    if (selected.length >= count) break;
    if (!selected.includes(item.id)) selected.push(item.id);
  }
  return selected;
}

export function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  const textParts = value.filter(isTextPart);
  return textParts.map((part) => part.text).join("\\n");
}

function isTextPart(value: unknown): value is { type: "text"; text: string } {
  if (!value || typeof value !== "object") return false;
  return "type" in value && value.type === "text" && "text" in value && typeof value.text === "string";
}

export function trouble(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `Model trouble: ${safeText(message)}`;
}
