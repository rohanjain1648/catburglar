# Task 09: the live skyline

Read `AGENTS.md`, `docs/DESIGN.md`, `src/night.ts`, `src/ledger.ts`. Create `src/dashboard.ts`, `public/index.html`, `public/skyline.js`, `public/skyline.css` and tests. No frameworks, no build, no external requests.

Server: `startDashboard({ runs, port, host = "127.0.0.1" }): Promise<{ url: string; close(): Promise<void> }>`. Routes: `/` and the two assets; `/api/nights`; `/api/night/<id>` (the folded view plus `alive`: last event under 90 s old); `/api/night/<id>/stream` (server-sent events: the folded view again
whenever the ledger grows, checked every 500 ms, and when `alive` flips); `/report/<id>`. Night ids must match `/^\d{4}-\d{2}-\d{2}(-\d+)?$/`. GET only. Send a strict Content-Security-Policy. It only reads the ledger: it runs in its own process and must keep working when the crew is killed, because that is the demo.

The page is a street at night. **Each building is a source file. Each window in it is one planted bug.** The picture is the data, nothing is decoration:
- dark: not tried yet. Warm light: the alarm rang, tests caught it. Red, sash open: nobody noticed. Cool blue with a small lock: Tirion fitted a lock and it's proven. Dim with a dash: unprovable. Amber outline with `?`: a person must look. Red and shut: escaped.
- Every state differs by shape or mark as well as colour. A short key is always visible.
- The window being worked on has a moving torch beam. Clicking or focusing a window opens a side panel: line, before and after, the story, the steps it went through, the test.
- A ticker at the bottom shows the newest log lines. A clock and three numbers at the top: break-ins tried, got in, locks fitted.
- **Power cut:** when `alive` is false and the night hasn't ended, the whole street goes dark at once, with `The power went out at 03:12:40. Nothing is lost.` When events return, every window comes back lit exactly as it was, with `Back at 03:13:05, carrying on from step 4 of 7.`
- Ended nights show the sunrise version and link to the report.
Works from 390 px up, by keyboard, with `prefers-reduced-motion`. Build DOM nodes with `textContent`, never `innerHTML` with data. Tests cover the server: routes, traversal attempts, stream updates after an append, `alive` flipping.
