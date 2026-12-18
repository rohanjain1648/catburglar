import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readLedger } from "./ledger.ts";
import type { LedgerEvent } from "./ledger.ts";
import { foldNight } from "./night.ts";
import type { NightView } from "./night.ts";
import { REPORT_POLICY } from "./report.ts";

// The dashboard only ever reads runs/. It runs in its own process so the street stays up when the crew dies.

const NIGHT_ID = /^\d{4}-\d{2}-\d{2}(-\d+)?$/;
const ALIVE_MS = 90_000;
const POLL_MS = 500;
const PING_EVERY = 30;
const LOG_LINES = 6;
const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const SAFETY = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" };
const ASSETS: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/skyline.js": { file: "skyline.js", type: "text/javascript; charset=utf-8" },
  "/skyline.css": { file: "skyline.css", type: "text/css; charset=utf-8" },
};
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

interface Step { at: string; what: string }
type History = Record<string, Record<string, Step[]>>;
type Place = [job: string, window: string];
export interface NightPayload extends NightView {
  id: string; alive: boolean; ended: boolean; hasReport: boolean;
  active?: { job: string; window: string }; history: History; log: string[];
}

function stepWords(event: LedgerEvent): string | undefined {
  const data = event.data;
  const progress = `step ${String(data.stepNumber)} of ${String(data.steps)}`;
  const words: Record<string, () => string> = {
    "window.open": () => "Bug planted",
    "workflow.step": () => `Step ${String(data.stepNumber)} of ${String(data.steps)}: ${String(data.step)}`,
    "workflow.resumed": () => `Picked up again at ${progress}`,
    "window.dossier": () => "Dossier written",
    "lock.rejected": () => `Lock rejected: ${String(data.reason)}`,
    "window.closed": () => `Closed as ${String(data.state)}`,
  };
  return words[event.kind]?.();
}

// Break-in workflow keys are "<night>/breakin/<job>/<window>", with "#2" on a retry.
function placeOf(event: LedgerEvent, keys: Map<string, Place>): Place | undefined {
  const { job, window, key } = event.data;
  if (typeof job === "string" && typeof window === "string") return [job, window];
  return typeof key === "string" ? keys.get(key.replace(/#\d+$/, "")) : undefined;
}

function windowSteps(id: string, view: NightView, events: readonly LedgerEvent[]) {
  const keys = new Map<string, Place>();
  const history: History = {};
  for (const job of view.jobs) {
    history[job.job] = {};
    for (const window of job.windows) keys.set(`${id}/breakin/${job.job}/${window.id}`, [job.job, window.id]);
  }
  let latest: Place | undefined;
  for (const event of events) {
    const what = stepWords(event);
    const place = what ? placeOf(event, keys) : undefined;
    const steps = place ? history[place[0]] : undefined;
    if (!what || !place || !steps) continue;
    (steps[place[1]] ??= []).push({ at: event.at, what });
    latest = place;
  }
  return { history, latest };
}

function activeWindow(view: NightView, latest: Place | undefined): NightPayload["active"] {
  const job = view.jobs.find((candidate) => candidate.job === latest?.[0]);
  const window = job?.windows.find((candidate) => candidate.id === latest?.[1]);
  return job && window?.state === "open" ? { job: job.job, window: window.id } : undefined;
}

function logTail(folder: string): string[] {
  const file = join(folder, "shift.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-LOG_LINES);
}

function hasEnded(events: readonly LedgerEvent[]): boolean {
  const clock = events.findLast((event) => event.kind === "shift.clocked_in" || event.kind === "shift.clocked_out");
  return clock?.kind === "shift.clocked_out";
}

const isAlive = (ended: boolean, lastEventAt: string | undefined, now: number) =>
  !ended && lastEventAt !== undefined && now - Date.parse(lastEventAt) < ALIVE_MS;

function nightPayload(runs: string, id: string): NightPayload | undefined {
  const folder = join(runs, id);
  const file = join(folder, "events.jsonl");
  if (!existsSync(file)) return undefined;
  const events = readLedger(file);
  const view = foldNight(events);
  const ended = hasEnded(events);
  const { history, latest } = windowSteps(id, view, events);
  return {
    ...view, id, ended, alive: isAlive(ended, view.lastEventAt, Date.now()),
    hasReport: existsSync(join(folder, "morning-report.html")),
    active: activeWindow(view, latest), history, log: logTail(folder),
  };
}

function nightIds(runs: string): string[] {
  if (!existsSync(runs)) return [];
  return readdirSync(runs).filter((name) => NIGHT_ID.test(name) && existsSync(join(runs, name, "events.jsonl")))
    .sort((left, right) => right.localeCompare(left, "en", { numeric: true }));
}

function send(response: ServerResponse, status: number, type: string, body: string | Buffer, policy = POLICY): void {
  response.writeHead(status, { ...SAFETY, "content-security-policy": policy, "content-type": type });
  response.end(body);
}

const sendJson = (response: ServerResponse, value: unknown) =>
  send(response, 200, "application/json; charset=utf-8", JSON.stringify(value));
const notFound = (response: ServerResponse) => send(response, 404, "text/plain; charset=utf-8", "Not found.\n");

function listNights(runs: string, response: ServerResponse): void {
  sendJson(response, nightIds(runs).map((id) => {
    const view = foldNight(readLedger(join(runs, id, "events.jsonl")));
    return { id, startedAt: view.startedAt, ended: Boolean(view.endedAt), headline: view.headline };
  }));
}

function showNight(runs: string, id: string, response: ServerResponse): void {
  const payload = nightPayload(runs, id);
  if (payload) sendJson(response, payload);
  else notFound(response);
}

function showReport(runs: string, id: string, response: ServerResponse): void {
  const file = join(runs, id, "morning-report.html");
  if (!existsSync(file)) return notFound(response);
  send(response, 200, "text/html; charset=utf-8", readFileSync(file), REPORT_POLICY);
}

// Sends the folded night now, again whenever the ledger grows, and when alive flips with nothing new written.
function streamNight(runs: string, id: string, request: IncomingMessage, response: ServerResponse): void {
  const file = join(runs, id, "events.jsonl");
  if (!existsSync(file)) return notFound(response);
  response.writeHead(200, {
    ...SAFETY, "content-security-policy": POLICY, "content-type": "text/event-stream; charset=utf-8",
  });
  let size = -1;
  let last: NightPayload | undefined;
  let ticks = 0;
  const tick = () => {
    const grown = existsSync(file) && statSync(file).size !== size;
    const flipped = last !== undefined && isAlive(last.ended, last.lastEventAt, Date.now()) !== last.alive;
    if (grown || flipped) {
      size = statSync(file).size;
      last = nightPayload(runs, id);
      if (last) response.write(`data: ${JSON.stringify(last)}\n\n`);
    } else if (++ticks % PING_EVERY === 0) {
      response.write(": still here\n\n");
    }
  };
  tick();
  const timer = setInterval(tick, POLL_MS);
  request.on("close", () => clearInterval(timer));
}

type Route = (request: IncomingMessage, response: ServerResponse) => void;

function routeFor(runs: string, path: string): Route | undefined {
  const asset = ASSETS[path];
  if (asset) return (_request, response) => send(response, 200, asset.type, readFileSync(join(PUBLIC, asset.file)));
  if (path === "/api/nights") return (_request, response) => listNights(runs, response);
  // Paths are matched raw, never decoded or joined, so "..", "%2F" and "%5C" can't name another file.
  const match = /^\/(api\/night|report)\/([^/]+)(\/stream)?$/.exec(path);
  const id = match?.[2];
  if (!match || !id || !NIGHT_ID.test(id)) return undefined;
  if (match[1] === "report") return match[3] ? undefined : (_request, response) => showReport(runs, id, response);
  if (match[3]) return (request, response) => streamNight(runs, id, request, response);
  return (_request, response) => showNight(runs, id, response);
}

function hostAllowed(request: IncomingMessage, boundHost: string): boolean {
  if (!LOOPBACK.has(boundHost) && boundHost !== "::1") return true;
  try {
    return LOOPBACK.has(new URL(`http://${request.headers.host ?? ""}`).hostname);
  } catch {
    return false;
  }
}

function handle(runs: string, host: string, request: IncomingMessage, response: ServerResponse): void {
  // A page on another site could point a hostname at 127.0.0.1; only loopback names get an answer.
  if (!hostAllowed(request, host)) return send(response, 403, "text/plain; charset=utf-8", "Wrong host.\n");
  if (request.method !== "GET") {
    response.writeHead(405, { ...SAFETY, allow: "GET" });
    response.end();
    return;
  }
  const route = routeFor(runs, (request.url ?? "/").split("?")[0]!);
  if (!route) return notFound(response);
  try {
    route(request, response);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    send(response, 500, "text/plain; charset=utf-8", `Could not read the night: ${reason}\n`);
  }
}

export interface Dashboard { url: string; close(): Promise<void> }

export function startDashboard(options: { runs: string; port: number; host?: string }): Promise<Dashboard> {
  const host = options.host ?? "127.0.0.1";
  const server = createServer((request, response) => handle(options.runs, host, request, response));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, host, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : options.port;
      resolve({
        url: `http://${host.includes(":") ? `[${host}]` : host}:${port}/`,
        close: () => new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
      });
    });
  });
}

export async function dashboard(input: { repo: string; port: number }): Promise<void> {
  const board = await startDashboard({ runs: join(input.repo, "runs"), port: input.port });
  console.log(`The street is lit at ${board.url}`);
  console.log("It only reads runs/, so it keeps going when the crew stops. Ctrl+C closes it.");
  await new Promise<void>((resolve) => process.once("SIGINT", () => resolve()));
  await board.close();
}
