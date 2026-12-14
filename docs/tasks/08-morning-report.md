# Task 08: the morning report

Read `AGENTS.md`, `docs/DESIGN.md`, `src/night.ts`, `src/crew.ts`, `src/shift.ts`. Create `src/report.ts` and tests; wire it into the shift and the CLI.

`fileReport(kit, night): Promise<{ markdown: string; html: string; headline: string }>` writes `runs/<night>/morning-report.md` and `.html`, sends the webhook if set, appends `report.filed`.

It is a police blotter for your codebase: dry, short, honest. Under a minute to read. In this order:
1. Headline, then one sentence: `I broke into your code 48 times last night. Your tests caught 37. Nobody noticed the other 11.`
2. **Needs you**: pull requests waiting (with the gate's verdict), `suspicious` windows (Tirion thinks the original code is wrong), trouble that needs a person. Say `Nothing needs you.` when true.
3. **Locks fitted**: per file: line, what was changed, what a user would have seen, the test that now catches it.
4. **What went wrong**: outages (`03:12 the process stopped. 03:13 picked up again from step 4 of 7`), rejected locks and why, windows that escaped, unprovable ones, trouble. Never hidden, never softened. Say so when the shift was idle for a long stretch.
5. The small print: hours worked, longest stretch unattended, boots, ledger events and whether the chain verifies, who was on the crew (which model or house rules; Tirion's version), and the score per file.

`nightFacts(view, events)` computes every number, with no model. The Night Watch agent gets the facts and writes only the headline and one closing remark. Reject its text if it has a number not in the facts, is over 120 characters, or has a link or markup; use a house-written line instead. Test that rule hard.

Markdown works in GitHub and Discord. The HTML is one self-contained file, no external requests, every value escaped (file names, stories and notes are untrusted text), readable at 390 px and in print, light and dark. It has a "Read it to me" button using the browser's `speechSynthesis`, hidden where unsupported.
The webhook posts `{ content }` to Discord hosts and `{ text }` to anything else, at most 1,900 characters, with a 10 s timeout. A failure is `trouble`, and the URL is never logged.
