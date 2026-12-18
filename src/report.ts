import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runAgent } from "@future-agi/omega-core";
import { loadConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { contentText, nightWatch, safeJson, safeText } from "./crew.ts";
import type { Kit } from "./crew.ts";
import { isNightName, Ledger, newestNight, verifyLedger } from "./ledger.ts";
import type { LedgerEvent } from "./ledger.ts";
import { crewModel } from "./model.ts";
import { foldNight } from "./night.ts";
import type { JobView, NightView, WindowState, WindowView } from "./night.ts";

export interface ReportKit { config: Pick<Config, "runs" | "webhook">; ledger: Ledger; model: Kit["model"] }
export interface Score { file: string; tried: number; caught: number; locked: number }
export interface Stretch { start: string; end: string; hours: number }
export interface NightFacts {
  tried: number; caught: number; unnoticed: number; locked: number; suspicious: number;
  escaped: number; unprovable: number; waiting: number; needsYou: number;
  pullRequests: { held: number; merged: number };
  restarts: number; rejectedLocks: number; troubles: number;
  hoursOnClock: number; hoursDown: number; hoursWorked: number; longestUnattendedHours: number;
  boots: number; ledgerEvents: number; chainVerifies: boolean;
  scores: Score[]; idle: Stretch[];
}

const HOUR = 3_600_000;
const tenth = (hours: number) => Math.round(hours * 10) / 10;
const hoursBetween = (start: string, end: string) => Math.max(0, Date.parse(end) - Date.parse(start)) / HOUR;

// The crew restarting itself after a crash is still unattended; a clock-in after a clean clock-out is a person.
function clockHours(events: readonly LedgerEvent[]): { onClock: number; down: number; unattended: number } {
  const firstIndex = events.findIndex((event) => event.kind === "shift.clocked_in");
  const last = events.at(-1);
  if (firstIndex < 0 || !last) return { onClock: 0, down: 0, unattended: 0 };
  let down = 0;
  let longest = 0;
  let stretchStart = events[firstIndex]!.at;
  for (let index = firstIndex + 1; index < events.length; index++) {
    const event = events[index]!;
    const prior = events[index - 1]!;
    if (event.kind !== "shift.clocked_in") continue;
    down += hoursBetween(prior.at, event.at);
    if (prior.kind === "shift.clocked_out") {
      longest = Math.max(longest, hoursBetween(stretchStart, prior.at));
      stretchStart = event.at;
    }
  }
  longest = Math.max(longest, hoursBetween(stretchStart, last.at));
  return { onClock: hoursBetween(events[firstIndex]!.at, last.at), down, unattended: longest };
}

const NEUTRAL = new Set(["shift.heartbeat", "patrol.idle"]);

// Idle means patrols found nothing: from the last real work to the next, if a patrol came up empty between.
function idleStretches(events: readonly LedgerEvent[]): Stretch[] {
  const stretches: Stretch[] = [];
  let lastWork: string | undefined;
  let patrolledEmpty = false;
  for (const event of events) {
    if (event.kind === "patrol.idle") patrolledEmpty = true;
    if (NEUTRAL.has(event.kind)) continue;
    if (patrolledEmpty && lastWork) stretches.push({ start: lastWork, end: event.at, hours: 0 });
    lastWork = event.at;
    patrolledEmpty = false;
  }
  const end = events.at(-1)?.at;
  if (patrolledEmpty && lastWork && end) stretches.push({ start: lastWork, end, hours: 0 });
  return stretches.map((stretch) => ({ ...stretch, hours: hoursBetween(stretch.start, stretch.end) }))
    .filter((stretch) => stretch.hours > 1).map((stretch) => ({ ...stretch, hours: tenth(stretch.hours) }));
}

function fileScores(view: NightView): Score[] {
  const scores = new Map<string, Score>();
  for (const job of view.jobs) {
    const score = scores.get(job.file) ?? { file: job.file, tried: 0, caught: 0, locked: 0 };
    for (const window of job.windows) {
      if (window.state !== "dark") score.tried++;
      if (window.state === "caught") score.caught++;
      if (window.state === "locked") score.locked++;
    }
    scores.set(job.file, score);
  }
  return [...scores.values()];
}

const deliveries = (view: NightView, outcome: string) =>
  view.jobs.filter((job) => job.delivery?.outcome === outcome).length;

export function nightFacts(view: NightView, events: readonly LedgerEvent[]): NightFacts {
  const counts = view.counts;
  const tried = Object.values(counts).reduce((sum, count) => sum + count, 0) - counts.dark;
  const clock = clockHours(events);
  const chainVerifies = verifyLedger(events).ok;
  const held = deliveries(view, "held");
  return {
    tried, caught: counts.caught, unnoticed: tried - counts.caught, locked: counts.locked,
    suspicious: counts.suspicious, escaped: counts.escaped, unprovable: counts.unprovable, waiting: counts.waiting,
    needsYou: held + counts.suspicious + Number(view.locksmithDown) + Number(!chainVerifies),
    pullRequests: { held, merged: deliveries(view, "merged") },
    restarts: view.outages.length, rejectedLocks: view.rejectedLocks.length, troubles: view.troubles.length,
    hoursOnClock: tenth(clock.onClock), hoursDown: tenth(clock.down), hoursWorked: tenth(clock.onClock - clock.down),
    longestUnattendedHours: tenth(clock.unattended), boots: view.boots, ledgerEvents: events.length,
    chainVerifies, scores: fileScores(view), idle: idleStretches(events),
  };
}

// The Night Watch rule. Its words are checked mechanically, like a lock: a model never gets to state a fact.
const LINK = /https?:\/\/|www\.|\]\(|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/i;
const MARKUP = /<\/?[a-z][^>]*>|[*_`#~|]|^\s*>/i;
const WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, thousand: 1000, million: 1_000_000, dozen: 12, twice: 2, thrice: 3,
};
const NUMBER = new RegExp(String.raw`\d[\d,]*(?:\.\d+)?|\b(?:${Object.keys(WORDS).join("|")})\b`, "gi");

function factNumbers(value: unknown, into = new Set<number>()): Set<number> {
  if (typeof value === "number") into.add(value);
  else if (value && typeof value === "object") for (const item of Object.values(value)) factNumbers(item, into);
  return into;
}

function numberProblem(text: string, allowed: Set<number>): string | undefined {
  let previousEnd = -1;
  for (const match of text.matchAll(NUMBER)) {
    if (previousEnd >= 0 && /^[\s-]*$/.test(text.slice(previousEnd, match.index))) return "has a compound number";
    const token = match[0];
    const value = /^\d/.test(token) ? Number(token.replaceAll(",", "")) : WORDS[token.toLowerCase()]!;
    // The reason never repeats the number: an invented figure must not reach the report even as a quote.
    if (!allowed.has(value)) return "has a number that is not in the facts";
    previousEnd = match.index + token.length;
  }
  return undefined;
}

export function watchTextProblem(text: string, facts: NightFacts): string | undefined {
  if (!text.trim()) return "is empty";
  if (/[\u0000-\u001f\u007f]/.test(text)) return "has more than one line";
  if (text.length > 120) return "is over 120 characters";
  if (LINK.test(text)) return "has a link";
  if (MARKUP.test(text)) return "has markup";
  return numberProblem(text, factNumbers(facts));
}

interface Words { headline: string; closing: string }

function houseHeadline(facts: NightFacts): string {
  if (facts.needsYou === 1) return "1 thing needs you this morning.";
  if (facts.needsYou > 1) return `${facts.needsYou} things need you this morning.`;
  if (facts.locked > 0) return `${facts.locked} new ${facts.locked === 1 ? "lock" : "locks"} fitted overnight.`;
  if (facts.tried > 0 && facts.unnoticed === 0) return "Every break-in was caught.";
  return "A quiet night.";
}

function houseWords(facts: NightFacts, why: string): Words {
  return { headline: houseHeadline(facts), closing: `${why}, so house rules wrote this report.` };
}

function checkedWords(answer: unknown, facts: NightFacts): Words {
  const words = answer as Partial<Words> | undefined;
  if (typeof words?.headline !== "string" || typeof words.closing !== "string") {
    throw new Error("its answer had no headline and closing remark");
  }
  for (const field of ["headline", "closing"] as const) {
    const problem = watchTextProblem(words[field]!, facts);
    if (problem) throw new Error(`its ${field} ${problem}`);
  }
  return { headline: words.headline.trim(), closing: words.closing.trim() };
}

async function watchWords(kit: ReportKit, facts: NightFacts): Promise<Words> {
  const provider = kit.model.provider;
  if (!provider) return houseWords(facts, "No model was on the crew");
  try {
    const response = await runAgent(nightWatch(kit.model), JSON.stringify({ facts }), { providers: [provider] });
    return checkedWords(safeJson(contentText(response.content)), facts);
  } catch (error) {
    const reason = safeText(error instanceof Error ? error.message : String(error));
    kit.ledger.append("trouble", { what: `Night Watch: ${reason}. House rules wrote the report.` });
    return houseWords(facts, "The Night Watch's lines could not be used");
  }
}

// One description of the report, rendered twice. Parts keep untrusted text apart from code and links,
// so each renderer can escape it the right way.
type Part = string | { code: string } | { url: string };
type Line = Part[];
interface Group { title: Line; lines: Line[] }
interface Sections { needs: Line[]; locks: Group[]; wrong: Line[]; small: Line[] }

function hhmm(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function windowsIn(view: NightView, states: readonly WindowState[]): Array<[JobView, WindowView]> {
  return view.jobs.flatMap((job) => job.windows
    .filter((window) => states.includes(window.state)).map((window): [JobView, WindowView] => [job, window]));
}

function heldLine(job: JobView): Line {
  const delivery = job.delivery!;
  if (!delivery.url) {
    return [`${job.file}: branch ${delivery.branch ?? "(none)"} was not delivered. ${sentence(delivery.reason)}`];
  }
  const verdict = delivery.gate === "passed" || delivery.gate === "failed" ? delivery.gate : "gave no verdict";
  return ["Pull request ", { url: delivery.url },
    ` for ${job.file} is waiting for you: quality gate ${verdict}: ${sentence(delivery.reason)}`];
}

function needsLines(view: NightView, facts: NightFacts): Line[] {
  const held = view.jobs.filter((job) => job.delivery?.outcome === "held").map(heldLine);
  const suspicious = windowsIn(view, ["suspicious"]).map(([job, window]): Line =>
    [`${job.file}:${window.line}: Tirion thinks the original code is wrong. ${sentence(window.note ?? "No note.")}`]);
  const people: Line[] = [];
  if (view.locksmithDown) {
    people.push(["Tirion was still unavailable when the shift ended. Check its sign-in and allowance."]);
  }
  if (!facts.chainVerifies) {
    people.push(["The ledger chain does not verify: events.jsonl was changed after it was written."]);
  }
  return [...held, ...suspicious, ...people];
}

function deliveryWords(job: JobView): Line {
  const delivery = job.delivery;
  if (delivery?.outcome === "merged" && delivery.url) return [", merged in ", { url: delivery.url }];
  if (delivery?.outcome === "held" && delivery.url) return [", waiting for you in ", { url: delivery.url }];
  if (delivery) return [`, not delivered: ${delivery.reason}`];
  return [", not delivered yet"];
}

function lockLine(window: WindowView): Line {
  const story = sentence(window.story ?? "No dossier was written.");
  return [`Line ${window.line}: `, { code: window.label }, `. ${story} Caught by ${window.testFile ?? "a test"}.`];
}

function lockGroups(view: NightView): Group[] {
  const groups = new Map<string, { jobs: JobView[]; lines: Line[] }>();
  for (const job of view.jobs) {
    const locked = job.windows.filter((window) => window.state === "locked");
    if (locked.length === 0) continue;
    const group = groups.get(job.file) ?? { jobs: [], lines: [] };
    group.jobs.push(job);
    group.lines.push(...locked.map(lockLine));
    groups.set(job.file, group);
  }
  return [...groups].map(([file, group]) => ({
    title: [`${file}: ${plural(group.lines.length, "lock")}`, ...group.jobs.flatMap(deliveryWords)],
    lines: group.lines,
  }));
}

const LEFT_OVER: Partial<Record<WindowState, string>> = {
  escaped: "no lock passed inspection",
  unprovable: "Tirion says the change makes no visible difference",
  waiting: "Tirion was unavailable, so no lock was ordered",
  open: "still open when the shift ended",
};

function outageLine(outage: NightView["outages"][number]): Line {
  const resumed = outage.resumed;
  const step = resumed ? ` from step ${resumed.stepNumber} of ${resumed.steps}` : "";
  const from = resumed ? `${step} (${resumed.workflow}, ${resumed.step})` : "";
  return [`${hhmm(outage.from)} the process stopped. ${hhmm(outage.to)} picked up again${from}.`];
}

function rejectedLine(view: NightView, rejected: NightView["rejectedLocks"][number]): Line {
  const job = view.jobs.find((candidate) => candidate.job === rejected.job);
  const window = job?.windows.find((candidate) => candidate.id === rejected.window);
  const where = job && window ? `${job.file}:${window.line}` : `${rejected.job} ${rejected.window}`;
  return [`Lock rejected for ${where}: ${sentence(rejected.reason)}`];
}

function wrongLines(view: NightView, facts: NightFacts): Line[] {
  const leftOver = windowsIn(view, ["escaped", "unprovable", "waiting", "open"]).map(([job, window]): Line =>
    [`${job.file}:${window.line} ${window.state}: ${sentence(window.note ?? LEFT_OVER[window.state]!)}`]);
  const idle = facts.idle.map((stretch): Line => [`Idle from ${hhmm(stretch.start)} to ${hhmm(stretch.end)} ` +
    `(${stretch.hours.toFixed(1)} hours): nothing new to patrol.`]);
  return [
    ...view.outages.map(outageLine),
    ...view.rejectedLocks.map((rejected) => rejectedLine(view, rejected)),
    ...leftOver,
    ...view.troubles.map((trouble): Line => [`Trouble: ${trouble.what}`]),
    ...idle,
  ];
}

function smallPrint(view: NightView, facts: NightFacts): Line[] {
  const restarts = facts.restarts ? ` (the crew restarted itself ${plural(facts.restarts, "time")})` : "";
  const crewModel = view.crew?.model ?? "house rules";
  const model = crewModel === "house rules" ? "house rules (no model)" : crewModel;
  return [
    [`${facts.hoursWorked.toFixed(1)} hours worked (${facts.hoursOnClock.toFixed(1)} on the clock, ` +
      `${facts.hoursDown.toFixed(1)} down).`],
    [`Longest stretch unattended: ${facts.longestUnattendedHours.toFixed(1)} hours.`],
    [`Boots: ${facts.boots}${restarts}.`],
    [`Ledger: ${facts.ledgerEvents} events, ${facts.chainVerifies ? "chain verifies" : "chain broken"}.`],
    [`Crew: ${model}; locksmith ${view.crew?.tirion ?? "unknown"}.`],
    ...facts.scores.map((score): Line =>
      [`${score.file}: ${score.tried} tried, ${score.caught} caught, ${score.locked} locked.`]),
  ];
}

function sectionsFor(view: NightView, facts: NightFacts): Sections {
  return {
    needs: needsLines(view, facts), locks: lockGroups(view), wrong: wrongLines(view, facts),
    small: smallPrint(view, facts),
  };
}

const flat = (value: string) => value.replaceAll(/[\u0000-\u001f\u007f]+/g, " ");

function webUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

// Backslash escapes work on GitHub and Discord alike, so untrusted text can't turn into markup or HTML.
const mdText = (value: string) => flat(value).replaceAll(/[\\`*_[\]<>#|~]/g, String.raw`\$&`);

function mdCode(value: string): string {
  const text = flat(value);
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function mdPart(part: Part): string {
  if (typeof part === "string") return mdText(part);
  if ("code" in part) return mdCode(part.code);
  return webUrl(part.url) ?? mdText(part.url);
}

const mdLine = (line: Line) => line.map(mdPart).join("").trim();
const mdList = (lines: Line[], empty: string) =>
  (lines.length ? lines.map((line) => `- ${mdLine(line)}`).join("\n") : empty);

function markdownReport(words: Words, opening: string, sections: Sections): string {
  const locks = sections.locks.map((group) =>
    [`- ${mdLine(group.title)}`, ...group.lines.map((line) => `  - ${mdLine(line)}`)].join("\n")).join("\n");
  return [
    `# ${mdText(words.headline)}`, opening, mdText(words.closing),
    `## Needs you\n\n${mdList(sections.needs, "Nothing needs you.")}`,
    `## Locks fitted\n\n${locks || "No locks fitted."}`,
    `## What went wrong\n\n${mdList(sections.wrong, "Nothing went wrong.")}`,
    `## The small print\n\n${mdList(sections.small, "")}`,
  ].join("\n\n") + "\n";
}

const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function htmlPart(part: Part): string {
  if (typeof part === "string") return escapeHtml(flat(part));
  if ("code" in part) return `<code>${escapeHtml(flat(part.code))}</code>`;
  return escapeHtml(webUrl(part.url) ?? flat(part.url));
}

const htmlLine = (line: Line) => line.map(htmlPart).join("").trim();

function htmlList(lines: Line[], empty: string, className = ""): string {
  if (lines.length === 0) return `<p>${escapeHtml(empty)}</p>`;
  const open = className ? `<ul class="${className}">` : "<ul>";
  return `${open}${lines.map((line) => `<li>${htmlLine(line)}</li>`).join("")}</ul>`;
}

const STYLE = [
  ":root{color-scheme:light dark;--ink:#1c2128;--muted:#5d6672;--paper:#fbfaf6;--rule:#dcd6c8;--alert:#a63c12;",
  "--code:#efece4}",
  "@media (prefers-color-scheme: dark){:root{--ink:#e7e5e0;--muted:#a1a8b0;--paper:#13161a;--rule:#2d333b;",
  "--alert:#f59e5b;--code:#1f242b}}",
  "*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);",
  "font:16px/1.55 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}",
  "header,main{max-width:42rem;margin:0 auto;padding:0 1.25rem}header{display:flex;gap:1rem;align-items:center;",
  "justify-content:space-between;padding-top:2rem}",
  ".kicker{margin:0;font:600 .72rem/1.3 ui-monospace,Consolas,monospace;letter-spacing:.14em;",
  "text-transform:uppercase;color:var(--muted)}",
  "h1{font-size:1.8rem;line-height:1.2;margin:.75rem 0 1rem}.lede{font-size:1.12rem;margin:0 0 .5rem}",
  "h2{font-size:.78rem;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);",
  "border-top:1px solid var(--rule);padding-top:1.25rem;margin:2.25rem 0 .75rem}",
  "ul{padding-left:1.1rem;margin:0}li{margin:.4rem 0;overflow-wrap:anywhere}li ul{margin-top:.3rem}",
  ".needs{list-style:none;padding:0}.needs li{border-left:3px solid var(--alert);padding-left:.8rem}",
  "code{font:.88em ui-monospace,Consolas,monospace;background:var(--code);padding:.05em .3em;border-radius:3px}",
  "button{font:inherit;font-size:.85rem;color:var(--ink);background:transparent;border:1px solid var(--rule);",
  "border-radius:999px;padding:.35rem .9rem;cursor:pointer}main{padding-bottom:3rem}",
  "@media (max-width: 420px){h1{font-size:1.45rem}header{padding-top:1.25rem}}",
  "@media print{:root{--ink:#000;--muted:#333;--paper:#fff;--rule:#999;--alert:#000;--code:#eee}",
  "button{display:none}header,main{max-width:none}}",
].join("");

const SCRIPT = [
  "const button=document.getElementById('read');",
  "if('speechSynthesis' in window){button.hidden=false;button.addEventListener('click',()=>{",
  "if(speechSynthesis.speaking){speechSynthesis.cancel();return;}",
  "speechSynthesis.speak(new SpeechSynthesisUtterance(document.querySelector('main').innerText));});}",
].join("");

const sha256 = (text: string) => createHash("sha256").update(text).digest("base64");
// The dashboard serves the report under this same policy, so it never loosens what the page itself allows.
export const REPORT_POLICY = `default-src 'none'; style-src 'sha256-${sha256(STYLE)}'; ` +
  `script-src 'sha256-${sha256(SCRIPT)}'; ` +
  "base-uri 'none'; form-action 'none'";

function htmlReport(night: string, words: Words, opening: string, sections: Sections): string {
  const locks = sections.locks.map((group) =>
    `<li>${htmlLine(group.title)}${htmlList(group.lines, "")}</li>`).join("");
  return [
    `<!doctype html><html lang="en"><head><meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<meta http-equiv="Content-Security-Policy" content="${REPORT_POLICY}">`,
    `<title>Morning report, ${escapeHtml(night)}</title><style>${STYLE}</style></head><body>`,
    `<header><p class="kicker">Morning report &middot; ${escapeHtml(night)}</p>`,
    `<button id="read" type="button" hidden>Read it to me</button></header><main>`,
    `<h1>${escapeHtml(flat(words.headline))}</h1><p class="lede">${escapeHtml(opening)}</p>`,
    `<p>${escapeHtml(flat(words.closing))}</p>`,
    `<h2>Needs you</h2>${htmlList(sections.needs, "Nothing needs you.", "needs")}`,
    `<h2>Locks fitted</h2>${locks ? `<ul>${locks}</ul>` : "<p>No locks fitted.</p>"}`,
    `<h2>What went wrong</h2>${htmlList(sections.wrong, "Nothing went wrong.")}`,
    `<h2>The small print</h2>${htmlList(sections.small, "")}`,
    `</main><script>${SCRIPT}</script></body></html>\n`,
  ].join("");
}

interface Rendered { markdown: string; html: string }

function render(kit: ReportKit, night: string, words: Words): Rendered {
  const events = kit.ledger.events;
  const view = foldNight(events);
  const facts = nightFacts(view, events);
  const opening = `I broke into your code ${facts.tried} times last night. Your tests caught ${facts.caught}. ` +
    `Nobody noticed the other ${facts.unnoticed}.`;
  const sections = sectionsFor(view, facts);
  return { markdown: markdownReport(words, opening, sections), html: htmlReport(night, words, opening, sections) };
}

function writeReport(folder: string, rendered: Rendered): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "morning-report.md"), rendered.markdown);
  writeFileSync(join(folder, "morning-report.html"), rendered.html);
}

function isDiscord(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return ["discord.com", "discordapp.com"].some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export function webhookBody(url: string, text: string): Record<string, unknown> {
  // Names in the report are untrusted, so Discord must not turn them into pings.
  return isDiscord(url) ? { content: text, allowed_mentions: { parse: [] } } : { text };
}

const WEBHOOK_LIMIT = 1900;

function clip(markdown: string, night: string): string {
  if (markdown.length <= WEBHOOK_LIMIT) return markdown;
  const tail = `\n…\nFull report: runs/${night}/morning-report.md`;
  const room = WEBHOOK_LIMIT - tail.length;
  const cut = markdown.lastIndexOf("\n", room);
  return markdown.slice(0, cut > 0 ? cut : room) + tail;
}

// Returns why it failed, in words that never include the URL: webhook URLs carry their secret in the path.
async function postWebhook(url: string, text: string, timeoutMs: number): Promise<string | undefined> {
  try {
    const response = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
      body: JSON.stringify(webhookBody(url, text)), signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel();
    return response.ok ? undefined : `the server answered ${response.status}`;
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return `no answer within ${timeoutMs / 1000} s`;
    return "the server could not be reached";
  }
}

export async function fileReport(
  kit: ReportKit, options: { night?: string; timeoutMs?: number } = {},
): Promise<Rendered & { headline: string }> {
  const view = foldNight(kit.ledger.events);
  const night = options.night ?? view.night ?? "unknown";
  const folder = join(kit.config.runs, night);
  const words = await watchWords(kit, nightFacts(view, kit.ledger.events));
  let rendered = render(kit, night, words);
  writeReport(folder, rendered);
  if (kit.config.webhook) {
    const failure = await postWebhook(kit.config.webhook, clip(rendered.markdown, night), options.timeoutMs ?? 10_000);
    if (failure) {
      kit.ledger.append("trouble", { what: `Morning report webhook failed: ${failure}` });
      rendered = render(kit, night, words);
      writeReport(folder, rendered);
    }
  }
  kit.ledger.append("report.filed", { headline: words.headline });
  return { ...rendered, headline: words.headline };
}

export async function report(input: { repo: string; night?: string; env?: Record<string, string | undefined> }) {
  const runs = join(input.repo, "runs");
  const night = input.night ?? newestNight(runs);
  if (!night || !isNightName(night)) throw new Error("no night ledger found");
  const file = join(runs, night, "events.jsonl");
  if (!existsSync(file)) throw new Error(`no ledger for ${night}`);
  const config = loadConfig(input.repo, input.env ?? process.env);
  await fileReport({ config, ledger: Ledger.open(file), model: crewModel(config, config.tirion.env) }, { night });
  console.log(`Morning report written to ${join(runs, night, "morning-report.md")} and .html`);
}
