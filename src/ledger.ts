import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

export interface LedgerEvent {
  seq: number;
  at: string;
  kind: string;
  data: Record<string, unknown>;
  prev: string;
  hash: string;
}
export interface LedgerOptions { now?: () => Date; onEvent?: (event: LedgerEvent) => void }

const ZERO = "0".repeat(64);
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function splitLines(text: string): { lines: string[]; hasTornTail: boolean } {
  const lines = text.split("\n");
  lines.pop();
  return { lines, hasTornTail: !text.endsWith("\n") };
}

function parseEvents(lines: readonly string[]): LedgerEvent[] {
  return lines.filter(Boolean).map((line) => JSON.parse(line) as LedgerEvent);
}

function truncateTo(file: string, size: number): void {
  const fd = openSync(file, "r+");
  try {
    ftruncateSync(fd, size);
  } finally {
    closeSync(fd);
  }
}

function readOpenEvents(file: string, text: string): { events: LedgerEvent[]; repaired: boolean } {
  const { lines, hasTornTail } = splitLines(text);
  const events: LedgerEvent[] = [];
  let goodBytes = 0;
  let repaired = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (!line) {
      goodBytes++;
      continue;
    }
    try {
      events.push(JSON.parse(line) as LedgerEvent);
      goodBytes += Buffer.byteLength(line) + 1;
    } catch {
      if (index !== lines.length - 1) throw new Error(`Invalid ledger line ${index + 1}`);
      truncateTo(file, goodBytes);
      repaired = true;
    }
  }
  if (hasTornTail && !repaired) {
    truncateTo(file, goodBytes);
    repaired = true;
  }
  return { events, repaired };
}

export class Ledger {
  readonly repaired: boolean;
  private readonly file: string;
  private readonly options: LedgerOptions;
  private readonly list: LedgerEvent[];

  private constructor(file: string, options: LedgerOptions, list: LedgerEvent[], repaired: boolean) {
    this.file = file;
    this.options = options;
    this.list = list;
    this.repaired = repaired;
  }

  static open(file: string, options: LedgerOptions = {}): Ledger {
    mkdirSync(dirname(file), { recursive: true });
    if (!existsSync(file)) writeFileSync(file, "");
    const parsed = readOpenEvents(file, readFileSync(file, "utf8"));
    return new Ledger(file, options, parsed.events, parsed.repaired);
  }

  get events(): readonly LedgerEvent[] {
    return this.list;
  }

  append(kind: string, data: Record<string, unknown> = {}): LedgerEvent {
    const safeData = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
    const prev = this.list.at(-1)?.hash ?? ZERO;
    const seq = this.list.length + 1;
    const at = (this.options.now ?? (() => new Date()))().toISOString();
    const hash = digest([seq, at, kind, safeData, prev]);
    const event = { seq, at, kind, data: safeData, prev, hash };
    const fd = openSync(this.file, "a");
    try {
      writeSync(fd, `${JSON.stringify(event)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.list.push(event);
    this.options.onEvent?.(event);
    return event;
  }
}

export function readLedger(file: string): LedgerEvent[] {
  if (!existsSync(file)) return [];
  return parseEvents(splitLines(readFileSync(file, "utf8")).lines);
}

export function verifyLedger(events: readonly LedgerEvent[]): { ok: true } | { ok: false; seq: number; reason: string } {
  let prev = ZERO;
  for (let index = 0; index < events.length; index++) {
    const event = events[index]!;
    if (event.seq !== index + 1) return { ok: false, seq: event.seq, reason: "sequence" };
    if (event.prev !== prev) return { ok: false, seq: event.seq, reason: "previous hash" };
    if (event.hash !== digest([event.seq, event.at, event.kind, event.data, event.prev])) {
      return { ok: false, seq: event.seq, reason: "hash" };
    }
    prev = event.hash;
  }
  return { ok: true };
}

// Night folder names come from the clock ("2025-04-05", "2025-04-05-2"); anything else could walk out of runs/.
const NIGHT_NAME = /^[A-Za-z0-9][\w.-]*$/;

export function isNightName(name: string): boolean {
  return NIGHT_NAME.test(name) && !name.includes("..");
}

// Numeric order, so the tenth night of a day comes after the second.
export function byNightOrder(left: string, right: string): number {
  return left.localeCompare(right, "en", { numeric: true });
}

export function newestNight(runs: string): string | undefined {
  if (!existsSync(runs)) return undefined;
  const nights = readdirSync(runs).filter((name) => isNightName(name) && existsSync(join(runs, name, "events.jsonl")));
  return nights.sort(byNightOrder).at(-1);
}
