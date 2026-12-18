import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ModelProvider } from "@future-agi/omega-core";
import { Ledger } from "../src/ledger.ts";
import { foldNight } from "../src/night.ts";
import { fileReport, nightFacts, report, watchTextProblem, webhookBody } from "../src/report.ts";
import type { NightFacts, ReportKit } from "../src/report.ts";

const NIGHT = "2025-04-05";
const HOUSE = { name: "house rules (no model)" };

interface Night {
  root: string;
  ledger: Ledger;
  at(iso: string): void;
  kit(extra?: Partial<ReportKit>): ReportKit;
  close(): void;
}

function night(name = NIGHT): Night {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  let now = Date.parse("2025-04-05T00:00:00Z");
  const ledger = Ledger.open(join(root, "runs", name, "events.jsonl"), { now: () => new Date(now) });
  return {
    root, ledger,
    at: (iso) => { now = Date.parse(iso); },
    kit: (extra = {}) => ({ config: { runs: join(root, "runs") }, ledger, model: HOUSE, ...extra }),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}

function clockIn(data: Night): void {
  data.ledger.append("shift.clocked_in", {
    night: NIGHT, repo: data.root, hours: 8, crew: { model: "house rules", tirion: "tirion 1.4.2" },
  });
}

function planned(id: string, line: number) {
  return { id, line, label: `"<" became "<=" (${id})`, before: "a < b", after: "a <= b" };
}

function closeWindow(data: Night, job: string, id: string, state: string, extra: Record<string, unknown> = {}): void {
  data.ledger.append("window.open", { job, window: id });
  data.ledger.append("window.dossier", { job, window: id, story: `A shopper would see ${id} go wrong.` });
  data.ledger.append("window.closed", { job, window: id, state, ...extra });
}

function hhmm(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function section(markdown: string, title: string): string {
  return markdown.split(`## ${title}\n\n`)[1]?.split("\n\n## ")[0] ?? "";
}

// A night with something in every section: two files with locks, a held pull request, a suspicious
// window, an outage, a rejected lock, an escaped, an unprovable and a waiting window, and a long idle.
function busyNight(data: Night): void {
  clockIn(data);
  data.at("2025-04-05T00:05:00Z");
  data.ledger.append("job.cased", { job: "pricing", room: "shop", file: "src/pricing.js", why: "low coverage",
    windows: [planned("p1", 14), planned("p2", 20), planned("p3", 31), planned("p4", 40)] });
  closeWindow(data, "pricing", "p1", "locked", { testFile: "test/pricing.p1.test.js" });
  closeWindow(data, "pricing", "p2", "caught");
  closeWindow(data, "pricing", "p3", "suspicious", { note: "Tirion: the discount is applied twice." });
  data.ledger.append("lock.rejected", { job: "pricing", window: "p1", reason: "test passed on sabotaged code" });
  data.ledger.append("job.delivered", { job: "pricing", outcome: "held", reason: "Coverage on new code 40%",
    branch: "nightshift/n/pricing", url: "https://github.test/shop/pull/7", gate: "failed" });
  data.at("2025-04-05T01:00:00Z");
  data.ledger.append("job.cased", { job: "cart", room: "shop", file: "src/cart.js", why: "complex",
    windows: [planned("c1", 8), planned("c2", 9), planned("c3", 10), planned("c4", 11), planned("c5", 12)] });
  closeWindow(data, "cart", "c1", "locked", { testFile: "test/cart.c1.test.js" });
  closeWindow(data, "cart", "c2", "caught");
  closeWindow(data, "cart", "c3", "escaped", { note: "No lock passed inspection." });
  closeWindow(data, "cart", "c4", "unprovable", { note: "Tirion: the change has no visible effect." });
  closeWindow(data, "cart", "c5", "waiting", { note: "Tirion unavailable" });
  data.ledger.append("trouble", { what: "Tirion unavailable" });
  data.ledger.append("job.delivered", { job: "cart", outcome: "merged", reason: "Quality gate passed.",
    branch: "nightshift/n/cart", url: "https://github.test/shop/pull/8", gate: "passed" });
  data.at("2025-04-05T03:12:00Z");
  data.ledger.append("workflow.step", { workflow: "breakin", step: "inspect", stepNumber: 4, steps: 7 });
  data.at("2025-04-05T03:13:00Z");
  clockIn(data);
  data.ledger.append("workflow.resumed", { workflow: "breakin", step: "inspect", stepNumber: 4, steps: 7 });
  data.at("2025-04-05T03:30:00Z");
  data.ledger.append("patrol.idle", { doing: "idle" });
  data.at("2025-04-05T04:30:00Z");
  data.ledger.append("shift.heartbeat", { doing: "idle" });
  data.ledger.append("patrol.idle", { doing: "idle" });
  data.at("2025-04-05T06:13:00Z");
  data.ledger.append("shift.heartbeat", { doing: "idle" });
}

test("nightFacts counts every planted window and computes the small print without a model", () => {
  const data = night();
  try {
    busyNight(data);
    const facts = nightFacts(foldNight(data.ledger.events), data.ledger.events);
    assert.equal(facts.tried, 8, "the dark window p4 was never planted");
    assert.equal(facts.caught, 2);
    assert.equal(facts.unnoticed, 6);
    assert.equal(facts.locked, 2);
    assert.equal(facts.suspicious, 1);
    assert.deepEqual(facts.scores, [
      { file: "src/pricing.js", tried: 3, caught: 1, locked: 1 },
      { file: "src/cart.js", tried: 5, caught: 1, locked: 1 },
    ]);
    assert.equal(facts.hoursOnClock, 6.2);
    assert.equal(facts.hoursDown, 0);
    assert.equal(facts.hoursWorked, 6.2);
    assert.equal(facts.longestUnattendedHours, 6.2);
    assert.equal(facts.boots, 2);
    assert.equal(facts.restarts, 1);
    assert.equal(facts.ledgerEvents, data.ledger.events.length);
    assert.equal(facts.chainVerifies, true);
    assert.deepEqual(facts.idle.map((stretch) => stretch.hours), [3], "idle from the last work to the end");
    assert.equal(facts.pullRequests.held, 1);
    assert.equal(facts.pullRequests.merged, 1);
  } finally { data.close(); }
});

test("a long outage is time down, not time worked, and a manual restart ends the unattended stretch", () => {
  const data = night();
  try {
    clockIn(data);
    data.at("2025-04-05T01:00:00Z");
    data.ledger.append("shift.heartbeat", { doing: "casing" });
    data.at("2025-04-05T03:00:00Z");
    clockIn(data);
    data.at("2025-04-05T04:00:00Z");
    data.ledger.append("shift.clocked_out", {});
    data.at("2025-04-05T05:00:00Z");
    clockIn(data);
    data.at("2025-04-05T05:30:00Z");
    data.ledger.append("shift.heartbeat", { doing: "casing" });
    const facts = nightFacts(foldNight(data.ledger.events), data.ledger.events);
    assert.equal(facts.hoursOnClock, 5.5);
    assert.equal(facts.hoursDown, 3, "two hours crashed and one hour clocked out");
    assert.equal(facts.hoursWorked, 2.5);
    assert.equal(facts.longestUnattendedHours, 4, "the crew restarted itself; a person restarted it at 05:00");
    assert.equal(facts.idle.length, 0, "an outage is not idleness");
  } finally { data.close(); }
});

test("the busy night lands every item in the right section with the computed sentence", async () => {
  const data = night();
  try {
    busyNight(data);
    const result = await fileReport(data.kit());
    const md = result.markdown;
    assert.match(md, /^# .+\n\nI broke into your code 8 times last night\. Your tests caught 2\. /);
    assert.match(md, /Your tests caught 2\. Nobody noticed the other 6\.\n/);
    const needs = section(md, "Needs you");
    assert.match(needs, /https:\/\/github\.test\/shop\/pull\/7/);
    assert.match(needs, /quality gate failed: Coverage on new code 40%/);
    assert.match(needs, /src\/pricing\.js:31/);
    assert.match(needs, /discount is applied twice/);
    assert.match(needs, /Tirion was still unavailable when the shift ended/);
    assert.doesNotMatch(needs, /pull\/8/, "a merged pull request needs nobody");
    const locks = section(md, "Locks fitted");
    assert.match(locks, /src\/pricing\.js[^\n]*waiting for you/);
    assert.match(locks, /src\/cart\.js[^\n]*merged/);
    assert.ok(locks.includes('Line 14: `"<" became "<=" (p1)`. A shopper would see p1 go wrong. ' +
      "Caught by test/pricing.p1.test.js."), locks);
    assert.match(locks, /Line 8: .*test\/cart\.c1\.test\.js/);
    const wrong = section(md, "What went wrong");
    for (const expected of [
      `${hhmm("2025-04-05T03:12:00Z")} the process stopped. ` +
        `${hhmm("2025-04-05T03:13:00Z")} picked up again from step 4 of 7`,
      "src/pricing.js:14: test passed on sabotaged code",
      "src/cart.js:10 escaped",
      "src/cart.js:11 unprovable",
      "src/cart.js:12 waiting",
      "Trouble: Tirion unavailable",
      `Idle from ${hhmm("2025-04-05T03:13:00Z")} to ${hhmm("2025-04-05T06:13:00Z")} (3.0 hours)`,
    ]) assert.ok(wrong.includes(expected), `missing: ${expected}\n${wrong}`);
    const small = section(md, "The small print");
    for (const expected of ["6.2 hours worked", "Longest stretch unattended: 6.2 hours", "Boots: 2",
      `Ledger: ${data.ledger.events.length - 1} events, chain verifies`, "house rules", "tirion 1.4.2",
      "src/pricing.js: 3 tried, 1 caught, 1 locked", "src/cart.js: 5 tried, 1 caught, 1 locked"]) {
      assert.ok(small.includes(expected), `missing: ${expected}\n${small}`);
    }
  } finally { data.close(); }
});

test("a clean night says nothing needs you and that house rules wrote it", async () => {
  const data = night();
  try {
    clockIn(data);
    const result = await fileReport(data.kit());
    assert.equal(section(result.markdown, "Needs you"), "Nothing needs you.");
    assert.equal(section(result.markdown, "What went wrong"), "Nothing went wrong.");
    assert.match(result.markdown, /I broke into your code 0 times last night/);
    assert.match(result.markdown, /No model was on the crew, so house rules wrote this report\./);
  } finally { data.close(); }
});

test("a Tirion outage that recovered is reported as gone wrong, not as needing you", async () => {
  const data = night();
  try {
    clockIn(data);
    data.ledger.append("trouble", { what: "Tirion unavailable" });
    data.ledger.append("locksmith.recovered", {});
    const result = await fileReport(data.kit());
    assert.equal(section(result.markdown, "Needs you"), "Nothing needs you.");
    assert.match(section(result.markdown, "What went wrong"), /Trouble: Tirion unavailable/);
  } finally { data.close(); }
});

test("a broken ledger chain needs a person", async () => {
  const data = night();
  try {
    clockIn(data);
    data.ledger.append("trouble", { what: "disk nearly full" });
    const file = join(data.root, "runs", NIGHT, "events.jsonl");
    writeFileSync(file, readFileSync(file, "utf8").replace("disk nearly full", "all fine"));
    const reopened = Ledger.open(file);
    assert.equal(nightFacts(foldNight(reopened.events), reopened.events).chainVerifies, false);
    const result = await fileReport({ ...data.kit(), ledger: reopened });
    assert.match(section(result.markdown, "Needs you"), /ledger chain does not verify/);
    assert.match(section(result.markdown, "The small print"), /chain broken/);
  } finally { data.close(); }
});

function factsFor(values: Partial<NightFacts>): NightFacts {
  const data = night();
  try {
    clockIn(data);
    return { ...nightFacts(foldNight(data.ledger.events), data.ledger.events), ...values };
  } finally { data.close(); }
}

test("the Night Watch rule rejects numbers not in the facts, long text, links and markup", () => {
  const facts = factsFor({ tried: 48, caught: 37, unnoticed: 11, locked: 3, ledgerEvents: 1234, hoursWorked: 6.5 });
  const rejected: Array<[string, RegExp]> = [
    ["Your tests missed 404 break-ins.", /not in the facts/],
    ["Twelve windows stayed open.", /not in the facts/],
    ["Four hundred tries.", /number/],
    ["Forty-eight tries.", /number/],
    ["x9inside the code", /not in the facts/],
    ["48 tries and 2 suspects.", /not in the facts/],
    ["a".repeat(121), /120/],
    ["See http://evil.test now", /link/],
    ["See https://evil.test now", /link/],
    ["See www.evil.test now", /link/],
    ["See [this](evil) now", /link|markup/],
    ["Visit evil.example for more", /link/],
    ["<b>Bold</b> claims", /markup/],
    ["*Very* quiet", /markup/],
    ["_Very_ quiet", /markup/],
    ["# Headline", /markup/],
    ["`code` here", /markup/],
    ["Two lines\nof text", /line/],
    ["   ", /empty/],
  ];
  for (const [text, reason] of rejected) {
    const problem = watchTextProblem(text, facts);
    assert.ok(problem, `accepted: ${JSON.stringify(text)}`);
    assert.match(problem, reason, `${JSON.stringify(text)} rejected for the wrong reason: ${problem}`);
  }
  for (const text of ["48 tries, 37 caught, 11 walked out unnoticed.", "Eleven got past the tests; three locks fitted.",
    "1,234 ledger entries and a 6.5 hour shift.", "Quiet night. The locks held.", "e.g. nothing odd"]) {
    assert.equal(watchTextProblem(text, facts), undefined, text);
  }
});

function talkingProvider(answer: unknown): ModelProvider {
  return {
    id: "fake-watch", supports: ["text"],
    generate: async () => ({
      content: [{ type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer) }],
    }),
  } as ModelProvider;
}

test("the Night Watch writes only the headline and closing remark, within the rule", async () => {
  const data = night();
  try {
    clockIn(data);
    const answer = { headline: "A quiet night on the block.", closing: "The record is clear." };
    const model = { name: "fake", provider: talkingProvider(answer) };
    const result = await fileReport(data.kit({ model }));
    assert.equal(result.headline, "A quiet night on the block.");
    assert.match(result.markdown, /^# A quiet night on the block\.\n\nI broke into your code 0 times/);
    assert.match(result.markdown, /The record is clear\./);
    assert.ok(!data.ledger.events.some((event) => event.kind === "trouble"));
  } finally { data.close(); }
});

test("a Night Watch line that breaks the rule is replaced by a house line and recorded", async () => {
  const answers: unknown[] = [
    { headline: "Your tests missed 404 break-ins.", closing: "Fine." },
    { headline: "Fine night.", closing: "See https://evil.test" },
    "not json at all",
    { headline: 7 },
  ];
  for (const answer of answers) {
    const data = night();
    try {
      clockIn(data);
      const result = await fileReport(data.kit({ model: { name: "fake", provider: talkingProvider(answer) } }));
      assert.doesNotMatch(result.markdown, /404|evil\.test/);
      assert.match(result.markdown, /I broke into your code 0 times last night/);
      const troubles = data.ledger.events.filter((event) => event.kind === "trouble");
      assert.equal(troubles.length, 1, JSON.stringify(answer));
      assert.match(String(troubles[0]!.data.what), /^Night Watch/);
    } finally { data.close(); }
  }
});

test("a Night Watch that throws leaves the report to house rules", async () => {
  const data = night();
  try {
    clockIn(data);
    const provider = { id: "down", supports: ["text"], generate: async () => { throw new Error("model is down"); } };
    const result = await fileReport(data.kit({ model: { name: "down", provider: provider as ModelProvider } }));
    assert.match(result.markdown, /I broke into your code 0 times/);
    assert.match(section(result.markdown, "What went wrong"), /Night Watch/);
  } finally { data.close(); }
});

test("the HTML is self-contained, escapes untrusted text and reads aloud only where it can", async () => {
  const data = night();
  try {
    clockIn(data);
    data.ledger.append("job.cased", { job: "evil", room: "r", file: `src/<img src=x onerror=alert(1)>.js`, why: "",
      windows: [{ ...planned("e1", 3), label: `"</li><script>alert('label')</script>` }] });
    data.ledger.append("window.open", { job: "evil", window: "e1" });
    data.ledger.append("window.dossier", { job: "evil", window: "e1", story: `<script>alert("story")</script>` });
    data.ledger.append("window.closed", { job: "evil", window: "e1", state: "locked", testFile: `test/"onload=x.js` });
    data.ledger.append("trouble", { what: `<iframe src="https://evil.test"></iframe>` });
    const { html, markdown } = await fileReport(data.kit());
    assert.doesNotMatch(html, /<img|<iframe|<script>alert|onerror=alert\(1\)>|"onload/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(html, /&lt;script&gt;alert\(&quot;story&quot;\)&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<[a-z][^>]*\s(?:src|href)\s*=/i, "nothing is loaded from anywhere");
    assert.doesNotMatch(html, /@import|url\(/);
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1];
    assert.ok(csp, "has a content security policy");
    assert.match(csp, /default-src 'none'/);
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
    const hash = createHash("sha256").update(script).digest("base64");
    assert.ok(csp.includes(`'sha256-${hash}'`), "the policy allows exactly the read-aloud script");
    assert.match(script, /speechSynthesis/);
    assert.match(html, /<button[^>]*id="read"[^>]*hidden/);
    assert.match(html, /prefers-color-scheme: ?dark/);
    assert.match(html, /@media print/);
    assert.match(html, /name="viewport"/);
    assert.match(html, /<h2>Needs you<\/h2>/);
    assert.match(html, /<ul>/);
    const prose = markdown.replaceAll(/`[^`\n]*`/g, "");
    assert.doesNotMatch(prose, /(?<!\\)<(?:script|img|iframe)/, "untrusted text cannot become markup on GitHub");
    assert.match(markdown, /`"<\/li><script>alert\('label'\)<\/script>`/, "a code change stays code");
  } finally { data.close(); }
});

test("report files are written once per filing and report.filed carries the headline", async () => {
  const data = night();
  try {
    clockIn(data);
    const result = await fileReport(data.kit());
    const folder = join(data.root, "runs", NIGHT);
    assert.equal(readFileSync(join(folder, "morning-report.md"), "utf8"), result.markdown);
    assert.equal(readFileSync(join(folder, "morning-report.html"), "utf8"), result.html);
    const filed = data.ledger.events.filter((event) => event.kind === "report.filed");
    assert.equal(filed.length, 1);
    assert.equal(filed[0]!.data.headline, result.headline);
    assert.equal(foldNight(data.ledger.events).headline, result.headline);
  } finally { data.close(); }
});

test("Discord gets { content } with mentions disabled; anything else gets { text }", () => {
  assert.deepEqual(webhookBody("https://discord.com/api/webhooks/1/abc", "hi"),
    { content: "hi", allowed_mentions: { parse: [] } });
  assert.deepEqual(webhookBody("https://ptb.discordapp.com/api/webhooks/1/abc", "hi"),
    { content: "hi", allowed_mentions: { parse: [] } });
  assert.deepEqual(webhookBody("https://notdiscord.com/hook", "hi"), { text: "hi" });
  assert.deepEqual(webhookBody("https://discord.com.evil.test/hook", "hi"), { text: "hi" });
});

interface Hook { url: string; bodies: string[]; reply: (response: ServerResponse) => void; close(): Promise<void> }

async function hookServer(): Promise<Hook> {
  const hook: Partial<Hook> & { bodies: string[] } = { bodies: [], reply: (response) => response.writeHead(204).end() };
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => { hook.bodies.push(body); hook.reply!(response); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  hook.url = `http://127.0.0.1:${address.port}/hooks/sekret-token-123`;
  hook.close = () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  return hook as Hook;
}

function noToken(data: Night): void {
  const folder = join(data.root, "runs", NIGHT);
  for (const file of ["events.jsonl", "morning-report.md", "morning-report.html"]) {
    assert.doesNotMatch(readFileSync(join(folder, file), "utf8"), /sekret-token|127\.0\.0\.1/, file);
  }
}

test("the webhook posts { text } capped at 1,900 characters and keeps the URL out of every record", async () => {
  const hook = await hookServer();
  const data = night();
  try {
    clockIn(data);
    data.ledger.append("job.cased", { job: "big", room: "r", file: "src/big.js", why: "",
      windows: Array.from({ length: 30 }, (_, index) => planned(`b${index}`, index + 1)) });
    for (let index = 0; index < 30; index++) {
      closeWindow(data, "big", `b${index}`, "locked", { testFile: `test/b${index}.test.js` });
    }
    const result = await fileReport(data.kit({ config: { runs: join(data.root, "runs"), webhook: hook.url } }));
    assert.equal(hook.bodies.length, 1);
    const posted = JSON.parse(hook.bodies[0]!) as { text: string };
    assert.ok(result.markdown.length > 1900);
    assert.ok(posted.text.length <= 1900, `posted ${posted.text.length} characters`);
    assert.ok(posted.text.startsWith(result.markdown.slice(0, 200)));
    assert.match(posted.text, /Full report: runs\/2025-04-05\/morning-report\.md$/);
    assert.ok(!data.ledger.events.some((event) => event.kind === "trouble"));
    noToken(data);
  } finally { data.close(); await hook.close(); }
});

test("a webhook that times out or answers 500 is trouble, written into the report, without the URL", async () => {
  const hook = await hookServer();
  try {
    for (const [reply, reason] of [
      [() => undefined, /no answer within/],
      [(response: ServerResponse) => response.writeHead(500).end(), /answered 500/],
    ] as const) {
      const data = night();
      try {
        clockIn(data);
        hook.reply = reply;
        const result = await fileReport(data.kit({ config: { runs: join(data.root, "runs"), webhook: hook.url } }),
          { timeoutMs: 200 });
        const trouble = data.ledger.events.find((event) => event.kind === "trouble");
        assert.ok(trouble, "the failure is recorded");
        assert.match(String(trouble.data.what), /^Morning report webhook failed: /);
        assert.match(String(trouble.data.what), reason);
        assert.match(section(result.markdown, "What went wrong"), /Morning report webhook failed/);
        assert.match(readFileSync(join(data.root, "runs", NIGHT, "morning-report.md"), "utf8"), /webhook failed/);
        noToken(data);
      } finally { data.close(); }
    }
  } finally { await hook.close(); }
});

test("the report command picks the newest night that has a ledger", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "catburglar-"));
  const log = t.mock.method(console, "log", () => undefined); // keeps the test output quiet
  try {
    for (const name of ["2025-04-05-2", "2025-04-05-10"]) {
      Ledger.open(join(root, "runs", name, "events.jsonl")).append("shift.clocked_in", {
        night: name, repo: root, hours: 8, crew: { model: "house rules", tirion: "unknown" },
      });
    }
    mkdirSync(join(root, "runs", "2025-04-06"), { recursive: true });
    await report({ repo: root, env: {} });
    assert.ok(existsSync(join(root, "runs", "2025-04-05-10", "morning-report.md")));
    assert.ok(!existsSync(join(root, "runs", "2025-04-05-2", "morning-report.md")));
    assert.match(String(log.mock.calls[0]?.arguments[0]), /2025-04-05-10/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
