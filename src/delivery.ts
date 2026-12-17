import { defineWorkflow, inputStep, outputStep, workflowEdge } from "@future-agi/omega-core";
import { runDurable } from "./durable.ts";
import { foldNight } from "./night.ts";
import type { Delivery, JobView } from "./night.ts";
import { runProgram } from "./proc.ts";
import type { CodeHost, Kit } from "./crew.ts";
import { branchExists, headOf } from "./worktree.ts";
import { durableOptions, unwrapInput, workflowPhaseStep } from "./steps.ts";
import type { WorkflowArgs } from "./steps.ts";

type Args = WorkflowArgs;

export class GitHubHost implements CodeHost {
  private readonly repo: string;
  constructor(repo: string) { this.repo = repo; }
  async ready(): Promise<string | undefined> {
    const result = await runProgram("gh", ["auth", "status"], { cwd: this.repo });
    return result.code === 0 ? undefined : "GitHub CLI is not authenticated.";
  }
  async push(branch: string): Promise<void> {
    const result = await runProgram("git", ["push", "origin", branch], { cwd: this.repo });
    if (result.code !== 0 || result.timedOut) throw new Error(result.stderr || "git push failed");
  }
  async openPullRequest(branch: string, title: string, body: string): Promise<{ number: string; url: string }> {
    const existing = await runProgram(
      "gh", ["pr", "list", "--head", branch, "--state", "open", "--json", "number,url"],
      { cwd: this.repo },
    );
    if (existing.code === 0) {
      const rows = JSON.parse(existing.stdout) as Array<{ number: number; url: string }>;
      if (rows[0]) return { number: String(rows[0].number), url: rows[0].url };
    }
    const opened = await runProgram(
      "gh", ["pr", "create", "--head", branch, "--title", title, "--body", body],
      { cwd: this.repo },
    );
    if (opened.code !== 0 || opened.timedOut) throw new Error(opened.stderr || "gh pr create failed");
    const url = opened.stdout.trim();
    const match = url.match(/\/(\d+)(?:\?.*)?$/);
    if (!match) throw new Error("gh pr create returned no pull request number");
    return { number: match[1]!, url };
  }
  async merge(number: string, commit: string): Promise<void> {
    const state = await runProgram("gh", ["pr", "view", number, "--json", "state,headRefOid"], { cwd: this.repo });
    if (state.code === 0) {
      const view = JSON.parse(state.stdout) as { state?: string; headRefOid?: string };
      if (view.state === "MERGED" && view.headRefOid === commit) return;
    }
    const result = await runProgram(
      "gh", ["pr", "merge", number, "--squash", "--match-head-commit", commit],
      { cwd: this.repo },
    );
    if (result.code !== 0 || result.timedOut) throw new Error(result.stderr || "gh pr merge failed");
  }
}

export async function deliver(kit: Kit, job: string): Promise<Delivery> {
  const branch = `nightshift/${kit.night}/${job}`;
  const commit = await headOf(kit.config.repo, branch).catch(() => "unknown");
  const workflow = defineWorkflow({
    name: "delivery",
    steps: [
      inputStep("input"),
      workflowPhaseStep("push", "delivery_push", (args) => push(kit, unwrapInput(args)), "{{input}}"),
      workflowPhaseStep(
        "open_pr", "delivery_open_pr", (args) => openPr(kit, unwrapInput(args)),
        "{{nodes.push.content}}",
      ),
      workflowPhaseStep(
        "quality_gate", "delivery_quality_gate", (args) => qualityGate(kit, unwrapInput(args)),
        "{{nodes.open_pr.content}}",
      ),
      workflowPhaseStep(
        "merge_or_hold", "delivery_merge_or_hold", (args) => mergeOrHold(kit, unwrapInput(args)),
        "{{nodes.quality_gate.content}}",
      ),
      outputStep("final", { inputFrom: "nodes.merge_or_hold.content.delivery" }),
    ],
    edges: [
      workflowEdge("input", "push"),
      workflowEdge("push", "open_pr"),
      workflowEdge("open_pr", "quality_gate"),
      workflowEdge("quality_gate", "merge_or_hold"),
      workflowEdge("merge_or_hold", "final"),
    ],
  });
  const key = `${kit.night}/delivery/${job}/${commit.slice(0, 8)}`;
  const result = await runDurable(key, workflow, { job, branch, commit }, durableOptions(kit));
  return result as unknown as Delivery;
}


async function push(kit: Kit, args: Args): Promise<Args> {
  const job = String(args.job);
  const branch = String(args.branch);
  const commit = String(args.commit);
  const view = jobView(kit, job);
  if (!view?.windows.some((window) => window.state === "locked") || !await branchExists(kit.config.repo, branch)) {
    return { job, branch, commit, pushed: false, delivery: { outcome: "nothing", reason: "No locked windows." } };
  }
  const unavailable = await kit.host.ready();
  if (unavailable) {
    return { job, branch, commit, pushed: false, delivery: { outcome: "held", reason: unavailable, branch } };
  }
  if (!kit.sonar) {
    return {
      job, branch, commit, pushed: false,
      delivery: { outcome: "held", reason: "SonarQube is not configured.", branch },
    };
  }
  await kit.host.push(branch);
  return { job, branch, commit, pushed: true };
}

async function openPr(kit: Kit, args: Args): Promise<Args> {
  if (args.pushed !== true) return args;
  const view = jobView(kit, String(args.job));
  if (!view) {
    return { ...args, pushed: false, delivery: { outcome: "nothing", reason: "Job is not in the folded night." } };
  }
  const pullRequest = await kit.host.openPullRequest(
    String(args.branch), `Cat Burglar: ${String(args.job)}`, pullBody(view),
  );
  return { ...args, pullRequest };
}

async function qualityGate(kit: Kit, args: Args): Promise<Args> {
  if (args.pushed !== true) return args;
  const pullRequest = args.pullRequest as { number: string; url: string };
  const gate = await kit.sonar!.waitForGate(
    { pullRequest: pullRequest.number, commit: String(args.commit) },
    kit.config.limits.gateMinutes * 60_000,
  );
  return { ...args, gate };
}

async function mergeOrHold(kit: Kit, args: Args): Promise<{ delivery: Delivery }> {
  const job = String(args.job);
  const recorded = kit.ledger.events.find((event) => event.kind === "job.delivered" && event.data.job === job);
  if (recorded) return { delivery: recorded.data as unknown as Delivery };
  const gate = args.gate as { status: string; reason?: string; conditions?: string[] } | undefined;
  const pullRequest = args.pullRequest as { number: string; url: string } | undefined;
  let delivery = args.delivery as Delivery | undefined;
  if (!delivery && !gate) delivery = { outcome: "nothing", reason: "No locked windows." };
  if (!delivery && gate?.status !== "passed") {
    const reason = gate?.status === "none"
      ? gate.reason ?? "No quality gate."
      : gate?.conditions?.join("; ") || "Quality gate failed.";
    delivery = {
      outcome: "held", reason, branch: String(args.branch),
      ...(pullRequest ? { url: pullRequest.url } : {}), gate: gate?.status,
    };
  }
  if (!delivery && kit.config.merge === "hold") {
    delivery = {
      outcome: "held", reason: "Ready. The gate passed; waiting for your approval.",
      branch: String(args.branch), url: pullRequest?.url, gate: "passed",
    };
  }
  if (!delivery) delivery = await mergePassed(kit, args, pullRequest!);
  kit.ledger.append("job.delivered", { job, ...delivery });
  return { delivery };
}

async function mergePassed(kit: Kit, args: Args, pullRequest: { number: string; url: string }): Promise<Delivery> {
  const commit = String(args.commit);
  await kit.host.merge(pullRequest.number, commit);
  return {
    outcome: "merged", reason: "Quality gate passed.", branch: String(args.branch),
    url: pullRequest.url, gate: "passed",
  };
}

function jobView(kit: Kit, job: string): JobView | undefined {
  return foldNight(kit.ledger.events).jobs.find((item) => item.job === job);
}

function pullBody(job: JobView): string {
  const lines = ["| Line | Change | What the user saw | Test |", "| --- | --- | --- | --- |"];
  for (const window of job.windows.filter((item) => item.state === "locked")) {
    lines.push(
      `| ${window.line} | ${window.label} | ${window.story ?? "Behaviour changed"} | ${window.testFile ?? ""} |`,
    );
  }
  return lines.join("\n");
}

export { GitHubHost as CodeHostAdapter };
