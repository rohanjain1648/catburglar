# Task 10: CI, SonarQube and the README

Create `.github/workflows/ci.yml` (Node 22.18+ on ubuntu and windows: `npm ci`, typecheck, tests; then on ubuntu: coverage to `coverage/lcov.info` for both the crew and the corner shop, and `SonarSource/sonarqube-scan-action` with `SONAR_TOKEN`; pin actions to commit SHAs; least permissions),
`sonar-project.properties` (sources `src,public,demo/corner-shop/src`; tests `test,demo/corner-shop/test`; both lcov files; nothing excluded from analysis or coverage), and `README.md`.

README, for a developer who has never heard of this: what it does in two sentences; a picture of the skyline; try the drill in one minute with no keys; set it up for a real night (Tirion sign-in, SonarQube, `doctor`, `night`); what each agent does; why you can trust a lock; how the plug test works; what it won't do;
how it was built: Tirion wrote the code from `docs/tasks/`, Claude Code planned, wrote those specs and reviewed. State this exactly, no more and no less.
