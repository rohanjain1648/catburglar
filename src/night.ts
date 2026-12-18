import type { LedgerEvent } from "./ledger.ts";

// The trouble the shift writes when Tirion stops answering; the night is short a locksmith until it recovers.
export const TIRION_UNAVAILABLE = "Tirion unavailable";
export type WindowState = "dark" | "caught" | "open" | "locked" | "unprovable" | "suspicious" | "escaped" | "waiting";
export interface PlannedWindow { id: string; line: number; label: string; before: string; after: string }
export interface WindowView extends PlannedWindow { state: WindowState; story?: string; note?: string; testFile?: string; at?: string }
export interface Delivery { outcome: "merged" | "held" | "nothing"; reason: string; branch?: string; url?: string; gate?: string }
export interface JobView { job: string; room: string; file: string; why: string; windows: WindowView[]; delivery?: Delivery }
export interface Outage {
  from: string;
  to: string;
  seconds: number;
  resumed?: { workflow: string; step: string; stepNumber: number; steps: number };
}
export interface NightView {
  night?: string;
  repo?: string;
  hours?: number;
  crew?: Record<string, string>;
  startedAt?: string;
  endedAt?: string;
  lastEventAt?: string;
  doing?: string;
  boots: number;
  outages: Outage[];
  jobs: JobView[];
  troubles: { at: string; what: string }[];
  rejectedLocks: { at: string; job: string; window: string; reason: string }[];
  headline?: string;
  locksmithDown: boolean;
  counts: Record<WindowState, number>;
}

const states: WindowState[] = ["dark", "caught", "open", "locked", "unprovable", "suspicious", "escaped", "waiting"];
type FoldContext = { prior?: LedgerEvent; outage?: Outage };
type EventHandler = (view: NightView, event: LedgerEvent, context: FoldContext) => void;

function findWindow(view: NightView, event: LedgerEvent): WindowView | undefined {
  const job = view.jobs.find((candidate) => candidate.job === event.data.job);
  return job?.windows.find((window) => window.id === event.data.window);
}

function handleClockedIn(view: NightView, event: LedgerEvent, context: FoldContext): void {
  const data = event.data;
  view.boots++;
  view.night = String(data.night);
  view.repo = String(data.repo);
  view.hours = Number(data.hours);
  view.crew = data.crew as Record<string, string>;
  view.startedAt ??= event.at;
  if (context.prior && context.prior.kind !== "shift.clocked_out") {
    context.outage = {
      from: context.prior.at,
      to: event.at,
      seconds: (Date.parse(event.at) - Date.parse(context.prior.at)) / 1000,
    };
    view.outages.push(context.outage);
  } else {
    context.outage = undefined;
  }
}

function handleHeartbeat(view: NightView, event: LedgerEvent): void {
  view.doing = String(event.data.doing);
}

function handleClockedOut(view: NightView, event: LedgerEvent): void {
  view.endedAt = event.at;
  view.doing = undefined;
}

function handleWorkflowStep(view: NightView, event: LedgerEvent): void {
  view.doing = String(event.data.step);
}

function handleWorkflowResumed(view: NightView, event: LedgerEvent, context: FoldContext): void {
  handleWorkflowStep(view, event);
  if (context.outage && !context.outage.resumed) {
    context.outage.resumed = {
      workflow: String(event.data.workflow),
      step: String(event.data.step),
      stepNumber: Number(event.data.stepNumber),
      steps: Number(event.data.steps),
    };
  }
}

function handleJobCased(view: NightView, event: LedgerEvent): void {
  const data = event.data;
  const job = String(data.job);
  const previous = view.jobs.find((candidate) => candidate.job === data.job);
  const windows = (data.windows as PlannedWindow[]).map((planned) => {
    const known = previous?.windows.find((window) => window.id === planned.id);
    return { ...planned, ...(known ?? { state: "dark" as const }) };
  });
  if (previous) {
    previous.windows = windows;
    return;
  }
  view.jobs.push({
    job,
    room: String(data.room),
    file: String(data.file),
    why: String(data.why),
    windows,
  });
}

function handleWindowOpen(view: NightView, event: LedgerEvent): void {
  const window = findWindow(view, event);
  if (!window) return;
  window.state = "open";
  window.at = event.at;
}

function handleWindowDossier(view: NightView, event: LedgerEvent): void {
  const window = findWindow(view, event);
  if (!window) return;
  window.story = String(event.data.story);
  window.at = event.at;
}

function handleLockRejected(view: NightView, event: LedgerEvent): void {
  view.rejectedLocks.push({
    at: event.at,
    job: String(event.data.job),
    window: String(event.data.window),
    reason: String(event.data.reason),
  });
  const window = findWindow(view, event);
  if (window) window.at = event.at;
}

function handleWindowClosed(view: NightView, event: LedgerEvent): void {
  const window = findWindow(view, event);
  if (!window) return;
  window.state = event.data.state as WindowState;
  window.note = event.data.note as string | undefined;
  window.testFile = event.data.testFile as string | undefined;
  window.at = event.at;
}

function handleJobDelivered(view: NightView, event: LedgerEvent): void {
  const job = view.jobs.find((candidate) => candidate.job === event.data.job);
  if (job) job.delivery = event.data as unknown as Delivery;
}

function handleTrouble(view: NightView, event: LedgerEvent): void {
  view.troubles.push({ at: event.at, what: String(event.data.what) });
  if (event.data.what === TIRION_UNAVAILABLE) view.locksmithDown = true;
}

function handleLocksmithRecovered(view: NightView): void {
  view.locksmithDown = false;
}

function handleReportFiled(view: NightView, event: LedgerEvent): void {
  view.headline = String(event.data.headline);
}

const handlers: Record<string, EventHandler> = {
  "shift.clocked_in": handleClockedIn,
  "shift.heartbeat": handleHeartbeat,
  "shift.clocked_out": handleClockedOut,
  "workflow.step": handleWorkflowStep,
  "workflow.resumed": handleWorkflowResumed,
  "job.cased": handleJobCased,
  "window.open": handleWindowOpen,
  "window.dossier": handleWindowDossier,
  "lock.rejected": handleLockRejected,
  "window.closed": handleWindowClosed,
  "job.delivered": handleJobDelivered,
  trouble: handleTrouble,
  "locksmith.recovered": handleLocksmithRecovered,
  "report.filed": handleReportFiled,
};

export function foldNight(events: readonly LedgerEvent[]): NightView {
  const counts = Object.fromEntries(states.map((state) => [state, 0])) as Record<WindowState, number>;
  const view: NightView = {
    boots: 0, outages: [], jobs: [], troubles: [], rejectedLocks: [], locksmithDown: false, counts,
  };
  const context: FoldContext = {};
  for (const event of events) {
    view.lastEventAt = event.at;
    handlers[event.kind]?.(view, event, context);
    context.prior = event;
  }
  for (const job of view.jobs) {
    for (const window of job.windows) view.counts[window.state]++;
  }
  return view;
}
