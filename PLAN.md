# Night Janitor - Implementation Plan

## Project Setup
- [ ] Initialize Node.js TypeScript project (ESM, Node 22.18+)
- [ ] Install dependencies: @future-agi/omega-core, @future-agi/omega-sdk, @future-agi/omega-memory
- [ ] Configure TypeScript (tsconfig.json) for ESM
- [ ] Set up package.json with scripts
- [ ] Create .env.example with all required variables
- [ ] Create sonar-project.properties
- [ ] Create GitHub Actions workflow for CI

## Core Infrastructure
- [ ] Configuration module: load and validate .env, fail fast on missing vars
- [ ] Logging module: JSONL + text logs to runs/, redaction of secrets
- [ ] Checkpoint module: Omega event saver with atomic write (temp + rename), resume logic
- [ ] Idempotency helpers: check existing PR, check merged status
- [ ] Retry/backoff utility: exponential backoff with jitter for 429/5xx

## SonarQube Integration
- [ ] SonarQube API client: fetch open issues, quality gate status
- [ ] Issue ranking: small well-scoped first, skip after 3 attempts
- [ ] Attempt tracking: persist attempt counts in state/

## GitHub Integration
- [ ] GitHub API client: create branch, push, open PR, merge, close PR
- [ ] Target repo checkout management in checkouts/

## Agent 1: Planner & Fixer
- [ ] Create Omega workflow for Planner/Fixer agent
- [ ] Subagent profile for Tirion (createShellSubagentProfile, LocalSandbox)
- [ ] Tirion invocation with correct flags (--prompt, --format result-json, --prompt-permission-mode fail-on-ask, --timeout 900)
- [ ] Handle Tirion exit codes: 75 = retry, 1 = failed attempt
- [ ] Run target repo tests after Tirion
- [ ] Push branch and open PR linking SonarQube issue

## Agent 2: Verifier
- [ ] Create Omega workflow for Verifier agent
- [ ] Poll SonarQube quality gate on PR
- [ ] Merge on pass, close with comment on fail
- [ ] Record failed attempts

## Scheduling & Orchestration
- [ ] Main loop: cycle every CYCLE_MINUTES until RUN_HOURS elapsed
- [ ] MAX_MERGES_PER_DAY cap
- [ ] DRY_RUN mode (no push/PR/merge, log what would happen)
- [ ] Morning report generation (HTML + Discord webhook)
- [ ] npm run start:night entry point

## Demo & Testing
- [ ] npm run demo:crash - start, SIGKILL, restart, verify resume
- [ ] Unit tests: checkpoint save/resume, idempotency, ranking, backoff, report
- [ ] Test runner config (node:test or vitest) with lcov output
- [ ] Coverage threshold for SonarQube

## Documentation
- [ ] Extend README with architecture diagram (mermaid), setup, run instructions, demo, logs, SonarQube link, credits

---

## Implementation Order (Small Steps with Commits)

### Phase 1: Foundation
1. `package.json` + `tsconfig.json` + install deps
2. `.env.example` + config validation module
3. Logging module (runs/ folder, JSONL + text, redaction)
4. Checkpoint module (Omega event saver, atomic write, resume)

### Phase 2: External Integrations
5. SonarQube API client (issues, quality gate)
6. GitHub API client (branch, PR, merge, idempotency checks)
7. Issue ranking + attempt tracking

### Phase 3: Agents
8. Tirion subagent profile + invocation wrapper
9. Planner/Fixer Omega workflow
10. Verifier Omega workflow

### Phase 4: Orchestration
11. Main loop with scheduling (recipe 41 pattern)
12. DRY_RUN mode
13. MAX_MERGES_PER_DAY cap
14. Morning report (HTML + Discord)

### Phase 5: Demo & Tests
15. demo:crash script
16. Unit tests with coverage
17. sonar-project.properties
18. GitHub Actions workflow

### Phase 6: Documentation
19. Extended README with mermaid diagram

---

## Commit Strategy
Each numbered item above = one commit with clear message.
Run tests after each commit. Keep SonarQube checks passing.