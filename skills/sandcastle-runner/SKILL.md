---
name: sandcastle-runner
description: >-
  Run sandcastle-runner on a GitHub spec, an offline local Spec JSON file, or a
  standalone issue, monitor its background execution, and report concise
  progress updates from the logs until completion. Use when the user asks to run
  sandcastle-runner on an issue/spec or invokes /sandcastle-runner.
---

# sandcastle-runner

Launch `sandcastle-runner` on a GitHub spec, offline local Spec JSON file, or
standalone issue and narrate progress from its logs until the run finishes.

## Resolving paths

- **Runner repo**: the repository containing this skill (`../../` relative to
  this `SKILL.md` when symlinked from the cloned repo; otherwise locate the
  local `sandcastle-runner` checkout).
- **Target repo**: map a GitHub issue URL
  `https://github.com/<owner>/<repo>/issues/<N>` to the local `<repo>` checkout
  (typically a sibling directory of `sandcastle-runner`, or the current working
  directory if it matches `<repo>`). If only `#<N>` is given, use the current
  git repository. For an offline Spec JSON file, use the target repository path
  the user specifies (or the current repo).
- Skip exploratory reads of `README.md`, `package.json`, or `--help` (the CLI
  does not support `--help`) unless diagnosing a runner failure.

## Launching

Run from the `sandcastle-runner` directory:

```bash
# GitHub Spec or standalone issue
pnpm --dir <sandcastle-runner-path> run:spec -- --repo <target-repo-path> --spec <N>

# Offline local Spec JSON (implies --no-pr and makes no gh calls)
pnpm --dir <sandcastle-runner-path> run:spec -- --repo <target-repo-path> --spec-file <spec.json>
```

- Both multi-ticket specs and standalone issues use `--spec <N>`; offline Spec
  files use `--spec-file <path>` (mutually exclusive with `--spec`). Offline
  runs automatically imply `noPr: true`, skip `git push`/PR creation, and avoid
  all `gh` CLI calls.
- Pass `--ticket <M>` only when running a single sub-issue of a multi-ticket
  spec.
- Forward extra flags (`--dry-run`, `--fresh`, `--no-pr`, `--config`,
  `--base-branch`, `--integration`, `--builder`, `--verifiers`, `--pr-model`,
  `--max-rounds`, `--builder-iterations`, `--concurrency`,
  `--verifier-timeout`, `--skills-dir`, `--verify-command <cmd>`, `--no-web`,
  `--builder-full-tools`) only when the user asks for them.
- Run the command in the background (with a long timeout, e.g. 30 min, if your
  harness supports one). Do not duplicate stdout via `tee` if the harness
  already captures background task output to a log file.

## Log locations

- **Orchestrator stdout** (source of truth for rounds, phases, verifier
  verdicts, merges, and PR URL): the background command's captured log.
- **Run summary**: `<target-repo>/.sandcastle/logs/run-summary.json` — formatted
  JSON written at the end of every non-dry-run Spec run (success or failure)
  with config snapshot, status, durations, per-ticket rounds/gate failures/
  `ConsensusReview` phase counts, and final integration review outcomes.
- **Builder & final-review logs**:
  `<target-repo>/.sandcastle/logs/ticket-<N>-*.log` and
  `<target-repo>/.sandcastle/logs/integration-spec-<N>-*.log`.
- **Verifier logs**:
  `<target-repo>/.sandcastle/worktrees/ticket-<N>/.sandcastle/logs/ticket-<N>-*-verify-*.log`.

## Monitoring & reporting loop

1. Right after launching, summarize the initial header (spec/tickets, branch,
   models, config, active `verifyCommand`, `allowWeb`) and schedule a check-in
   (~2 minutes) if your harness supports timers/schedules (cancel early when the
   runner task exits).
2. On each check-in:
   - Confirm the background runner process is still alive and read only **new
     lines** of the orchestrator log since the last check.
   - For the currently active builder or verifier log, inspect only recent
     lines (`tail -n 30` or incremental line offset). Never load an entire
     large builder/verifier log into context.
   - Give the user a concise status update: ticket, round, phase (Builder /
     Verifiers / Debate / Merge / Final Review), notable test or review
     findings, and paths to active logs.
   - **Always re-arm the check-in timer** (2–3 minutes) before ending the turn
     while the runner is still active, so monitoring never goes silent.
3. When the runner exits:
   - Read the tail of the orchestrator log and `.sandcastle/logs/run-summary.json`
     if present and report the final outcome (success/failure, rounds taken,
     gate failures, consensus phase counts, PR URL if created, or exact error +
     log path).
   - If running in a persistent goal mode (e.g. `/goal`), emit its completion
     marker once finished.
