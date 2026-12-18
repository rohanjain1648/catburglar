"use strict";
// The street, drawn from the folded ledger. Every node is built with textContent: file names, labels and
// stories come from the codebase and the crew, so they are never parsed as HTML.
(() => {
  const STATES = {
    dark: "not tried yet",
    caught: "the tests caught it",
    open: "got in, nobody noticed",
    locked: "locked by a new test",
    unprovable: "no visible effect",
    suspicious: "a person must look: Tirion thinks the original code is wrong",
    escaped: "escaped, no lock held",
    waiting: "waiting for Tirion",
  };
  const BACK_NOTICE_MS = 20_000;
  const FLICKER_MS = 1_400;
  const NIGHT_ID = /^(\d{4})-(\d{2})-(\d{2})(?:-(\d+))?$/;
  const byId = (id) => document.getElementById(id);
  const quiet = window.matchMedia("(prefers-reduced-motion: reduce)");
  const places = new WeakMap();
  const state = {
    view: null, source: null, selected: null, outages: 0, backUntil: 0, backTimer: 0, returning: false, nights: [],
    // What the last update said about the crew: "unknown" until one arrives, then "on" or "off".
    power: "unknown",
  };

  const clock = (iso) => new Date(iso).toLocaleTimeString([], { hourCycle: "h23" });
  const fileName = (path) => path.split("/").at(-1);

  // Puts nodes in order by moving only the ones out of place, so a focused window keeps its focus.
  function syncChildren(parent, nodes) {
    nodes.forEach((node, index) => {
      if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
    });
    while (parent.children.length > nodes.length) parent.lastElementChild.remove();
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Header -----------------------------------------------------------------------------------------------
  function tally(view) {
    const counts = view.counts;
    const tried = Object.values(counts).reduce((sum, count) => sum + count, 0) - counts.dark;
    byId("tried").textContent = String(tried);
    byId("got-in").textContent = String(tried - counts.caught);
    byId("locked").textContent = String(counts.locked);
  }

  function tickClock() {
    const view = state.view;
    byId("clock").textContent = view?.ended && view.endedAt ? clock(view.endedAt) : clock(new Date().toISOString());
  }

  function placeMoon(view) {
    const started = Date.parse(view.startedAt ?? "");
    const hours = Number(view.hours) || 8;
    const now = view.ended ? Date.parse(view.endedAt ?? view.lastEventAt) : Date.now();
    const progress = Number.isFinite(started) ? Math.min(1, Math.max(0, (now - started) / (hours * 3_600_000))) : 0;
    const moon = byId("moon");
    moon.style.setProperty("--moon-x", String(progress));
    moon.style.setProperty("--moon-drop", String(Math.abs(progress - 0.5) * 2));
  }

  // Notices: power cut, back again, sunrise ----------------------------------------------------------------
  function say(parts) {
    const notice = byId("notice");
    notice.replaceChildren(...parts.map((part) => (typeof part === "string" ? document.createTextNode(part) : part)));
    notice.hidden = parts.length === 0;
  }

  function backWords(outage) {
    const resumed = outage?.resumed;
    const at = outage ? clock(outage.to) : clock(new Date().toISOString());
    if (!resumed) return `Back at ${at}, carrying on.`;
    return `Back at ${at}, carrying on from step ${resumed.stepNumber} of ${resumed.steps}.`;
  }

  function sunriseWords(view) {
    const words = [`The shift ended at ${clock(view.endedAt ?? view.lastEventAt)}. `];
    if (!view.hasReport) return [...words, "The morning report isn't written yet."];
    const link = make("a", "", "Read the morning report");
    link.href = `/report/${encodeURIComponent(view.id)}`;
    return [...words, link, "."];
  }

  function notices(view) {
    const latestOutage = view.outages.at(-1);
    if (view.ended) return say(sunriseWords(view));
    if (!view.alive) return say([`The power went out at ${clock(view.lastEventAt)}. Nothing is lost.`]);
    const cameBack = state.power === "off";
    const quickRestart = state.power === "on" && view.outages.length > state.outages;
    if (quickRestart) flicker();
    if (cameBack || quickRestart) {
      state.backUntil = Date.now() + BACK_NOTICE_MS;
      clearTimeout(state.backTimer);
      state.backTimer = setTimeout(() => say([]), BACK_NOTICE_MS);
    }
    const lead = quickRestart && latestOutage ? `The power went out at ${clock(latestOutage.from)}. ` : "";
    if (Date.now() < state.backUntil) return say([lead + backWords(latestOutage)]);
    return say([]);
  }

  // A crash the crew recovered from before the 90 seconds ran out still gets its moment of dark.
  function flicker() {
    if (quiet.matches) return;
    document.body.classList.add("power-cut");
    const stillDark = () => Boolean(state.view) && !state.view.alive && !state.view.ended;
    setTimeout(() => document.body.classList.toggle("power-cut", stillDark()), FLICKER_MS);
  }

  // The street ---------------------------------------------------------------------------------------------
  function streetOf(view) {
    const files = new Map();
    for (const job of view.jobs) {
      const entry = files.get(job.file) ?? { file: job.file, jobs: [], panes: [] };
      entry.jobs.push(job);
      for (const window of job.windows) entry.panes.push({ job, window });
      files.set(job.file, entry);
    }
    return [...files.values()];
  }

  // A held pull request waits for a person; a held branch that never became a pull request wasn't delivered.
  function doorWords(jobs) {
    const deliveries = jobs.map((job) => job.delivery).filter(Boolean);
    if (deliveries.some((delivery) => delivery.outcome === "held" && delivery.url)) {
      return { text: "waiting for you", className: "door held" };
    }
    const held = deliveries.some((delivery) => delivery.outcome === "held");
    if (held) return { text: "not delivered", className: "door held" };
    if (deliveries.some((delivery) => delivery.outcome === "merged")) return { text: "merged", className: "door" };
    return { text: "", className: "door" };
  }

  function paneLabel(file, window) {
    return `${fileName(file)} line ${window.line}: ${STATES[window.state] ?? window.state}`;
  }

  function building(entry, existing) {
    const node = existing ?? make("li", "building");
    if (!existing) {
      node.dataset.file = entry.file;
      node.append(make("div", "facade"), make("p", "plate"), make("p", "door"));
    }
    const [facade, plate, door] = node.children;
    const cols = Math.min(5, Math.max(2, Math.ceil(Math.sqrt(entry.panes.length))));
    facade.style.setProperty("--cols", String(cols));
    plate.textContent = fileName(entry.file);
    plate.title = entry.file;
    const words = doorWords(entry.jobs);
    door.textContent = words.text;
    door.className = words.className;
    syncPanes(facade, entry);
    return node;
  }

  function syncPanes(facade, entry) {
    const existing = new Map([...facade.children].map((pane) => [pane.dataset.key, pane]));
    const panes = entry.panes.map(({ job, window }) => {
      const key = `${job.job}\u0000${window.id}`;
      const pane = existing.get(key) ?? newPane(key);
      places.set(pane, { job: job.job, window: window.id });
      pane.className = `pane ${window.state}`;
      pane.setAttribute("aria-label", paneLabel(entry.file, window));
      pane.setAttribute("aria-current", String(isSelected(job.job, window.id)));
      torch(pane, isActive(job.job, window.id));
      return pane;
    });
    syncChildren(facade, panes);
  }

  function newPane(key) {
    const pane = make("button", "pane");
    pane.type = "button";
    pane.dataset.key = key;
    pane.tabIndex = -1;
    pane.setAttribute("aria-controls", "panel");
    return pane;
  }

  const isSelected = (job, window) => state.selected?.job === job && state.selected?.window === window;
  const isActive = (job, window) => Boolean(state.view?.alive) && state.view.active?.job === job &&
    state.view.active?.window === window;

  function torch(pane, on) {
    const beam = pane.querySelector(".torch");
    if (on && !beam) pane.append(make("span", "torch"));
    if (!on && beam) beam.remove();
  }

  // The beam starts at the pavement, so its length is the drop from the window to the road.
  function aimTorch() {
    const beam = byId("buildings").querySelector(".torch");
    if (!beam) return;
    const pane = beam.parentElement.getBoundingClientRect();
    const road = document.querySelector(".road").getBoundingClientRect();
    beam.style.setProperty("--reach", `${Math.max(40, road.top - (pane.top + pane.height / 2))}px`);
  }

  function drawStreet(view) {
    const list = byId("buildings");
    const existing = new Map([...list.children].map((node) => [node.dataset.file, node]));
    syncChildren(list, streetOf(view).map((entry) => building(entry, existing.get(entry.file))));
    rovingStop();
    aimTorch();
  }

  // One pane in the street is in the tab order; arrow keys move between them.
  function rovingStop() {
    const panes = allPanes();
    if (panes.length === 0) return;
    const current = panes.find((pane) => pane.tabIndex === 0) ??
      panes.find((pane) => pane.getAttribute("aria-current") === "true");
    for (const pane of panes) pane.tabIndex = -1;
    (current ?? panes[0]).tabIndex = 0;
  }

  const allPanes = () => [...byId("buildings").querySelectorAll(".pane")];

  function moveFocus(event) {
    const steps = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    const panes = allPanes();
    const index = panes.indexOf(event.target);
    if (index < 0) return;
    let next;
    if (event.key in steps) next = panes[Math.min(panes.length - 1, Math.max(0, index + steps[event.key]))];
    if (event.key === "Home") next = panes[0];
    if (event.key === "End") next = panes.at(-1);
    if (!next) return;
    event.preventDefault();
    event.target.tabIndex = -1;
    next.tabIndex = 0;
    next.focus();
  }

  // The side panel -----------------------------------------------------------------------------------------
  function findWindow(view, place) {
    const job = view?.jobs.find((candidate) => candidate.job === place?.job);
    const window = job?.windows.find((candidate) => candidate.id === place?.window);
    return job && window ? { job, window } : undefined;
  }

  function fillPanel() {
    const found = findWindow(state.view, state.selected);
    if (!found) return;
    const { job, window } = found;
    byId("panel-title").textContent = `${job.file}, line ${window.line}`;
    byId("panel-state").textContent = `${window.label}. ${capital(STATES[window.state] ?? window.state)}.`;
    byId("panel-before").textContent = window.before || "(not recorded)";
    byId("panel-after").textContent = window.after || "(not recorded)";
    byId("panel-story").textContent = window.story ?? "No dossier yet: what a user would see is still being written.";
    const steps = state.view.history?.[job.job]?.[window.id] ?? [];
    byId("panel-steps").replaceChildren(...stepItems(steps));
    byId("panel-test").textContent = testWords(window);
  }

  const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

  function stepItems(steps) {
    if (steps.length === 0) return [make("li", "", "Nothing has happened to this window yet.")];
    return steps.map((step) => {
      const item = make("li");
      item.append(make("time", "", clock(step.at)), document.createTextNode(step.what));
      return item;
    });
  }

  function testWords(window) {
    if (window.testFile) return `Caught from now on by ${window.testFile}.`;
    if (window.note) return window.note;
    return "No test yet.";
  }

  function openPanel(place) {
    state.selected = place;
    byId("panel").hidden = false;
    for (const pane of allPanes()) {
      const mine = places.get(pane);
      pane.setAttribute("aria-current", String(isSelected(mine?.job, mine?.window)));
    }
    fillPanel();
  }

  function closePanel() {
    const selected = allPanes().find((pane) => pane.getAttribute("aria-current") === "true");
    state.selected = null;
    byId("panel").hidden = true;
    for (const pane of allPanes()) pane.setAttribute("aria-current", "false");
    // Focus goes back to the window it came from without opening the panel again.
    state.returning = true;
    selected?.focus({ preventScroll: true });
    state.returning = false;
  }

  // Ticker -------------------------------------------------------------------------------------------------
  function ticker(view) {
    const list = byId("ticker");
    const lines = view.log.slice(-4);
    const shown = [...list.children].map((item) => item.textContent);
    const same = shown.length === lines.length && shown.every((line, index) => line === lines[index]);
    if (!same) list.replaceChildren(...lines.map((line) => make("li", "", line)));
  }

  // Wiring -------------------------------------------------------------------------------------------------
  function render(view) {
    state.view = view;
    document.body.classList.toggle("sunrise", view.ended);
    document.body.classList.toggle("night", !view.ended);
    document.body.classList.toggle("power-cut", !view.alive && !view.ended);
    tally(view);
    tickClock();
    placeMoon(view);
    drawStreet(view);
    ticker(view);
    notices(view);
    if (state.selected) fillPanel();
    state.power = view.alive ? "on" : "off";
    state.outages = view.outages.length;
  }

  // Only a night the server listed is ever followed, whatever the address bar or the picker says.
  function listed(id) {
    return state.nights.find((night) => night.id === id);
  }

  // The stream address is rebuilt from the numbers in the id, so no text from a response can reach it.
  function streamUrl(id) {
    const match = NIGHT_ID.exec(id);
    if (!match) return undefined;
    const [year, month, day, number] = match.slice(1).map((part) => Number(part ?? 0));
    const two = (value) => String(value).padStart(2, "0");
    const suffix = number ? `-${number}` : "";
    return `/api/night/${year}-${two(month)}-${two(day)}${suffix}/stream`;
  }

  function follow(night) {
    const url = streamUrl(night.id);
    if (!url) return;
    state.source?.close();
    state.power = "unknown";
    state.selected = null;
    byId("panel").hidden = true;
    byId("buildings").replaceChildren();
    const source = new EventSource(url);
    source.addEventListener("message", (event) => render(JSON.parse(event.data)));
    source.addEventListener("error", () => {
      if (source.readyState !== EventSource.OPEN) say(["The dashboard lost its own server. Trying again."]);
    });
    state.source = source;
  }

  function fillPicker(nights, chosen) {
    const picker = byId("nights");
    picker.replaceChildren(...nights.map((night) => {
      const option = make("option", "", night.ended ? `${night.id}, ended` : night.id);
      option.value = night.id;
      option.selected = night.id === chosen;
      return option;
    }));
    picker.hidden = nights.length === 0;
  }

  async function start() {
    state.nights = await (await fetch("/api/nights")).json();
    const chosen = listed(new URLSearchParams(location.search).get("night")) ?? state.nights[0];
    fillPicker(state.nights, chosen?.id);
    byId("empty").hidden = Boolean(chosen);
    if (chosen) follow(chosen);
  }

  const buildings = byId("buildings");
  buildings.addEventListener("click", (event) => {
    const pane = event.target.closest(".pane");
    if (pane) openPanel(places.get(pane));
  });
  buildings.addEventListener("focusin", (event) => {
    const pane = event.target.closest(".pane");
    if (!pane) return;
    for (const other of allPanes()) other.tabIndex = other === pane ? 0 : -1;
    if (!state.returning) openPanel(places.get(pane));
  });
  buildings.addEventListener("keydown", moveFocus);
  window.addEventListener("resize", aimTorch);
  byId("panel-close").addEventListener("click", closePanel);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !byId("panel").hidden) closePanel();
  });
  byId("nights").addEventListener("change", (event) => {
    const night = listed(event.target.value);
    if (!night) return;
    history.replaceState(null, "", `?night=${encodeURIComponent(night.id)}`);
    follow(night);
  });
  setInterval(() => {
    tickClock();
    if (state.view && !state.view.ended) placeMoon(state.view);
  }, 1000);
  start().catch(() => say(["Couldn't read the nights from the dashboard server. Is it still running?"]));
})();
