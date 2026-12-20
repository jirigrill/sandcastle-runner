# Sandcastle Runner — Agent Guide

Reusable TypeScript orchestrator built on `@ai-hero/sandcastle` that executes GitHub Spec or offline local Spec JSON + sub-issue task graphs in parallel using an iterative Builder ↔ Verifier loop in OpenCode inside macOS Seatbelt sandboxes.

In v2, the execution architecture spans `direct` (warm single session + `DeterministicGate` + 2-layer `PostFlightGate`), `subagents` (warm `Orchestrator` + injected read-only cross-model `Verifier` subagents in Seatbelt `$HOME/.config/opencode/agents/`), and `worktrees` (isolated parallel ticket worktree DAG). The default `--mode auto` routes multi-ticket Specs to `subagents` and single-ticket / `--ticket` / standalone tasks to `direct`, unless System 1 pre-flight triage flags at least two complexity signals, returns low confidence, or errors/times out, in which case it routes live to `subagents`; `worktrees` is never auto-selected. Explicit `--mode direct`, `--mode subagents`, and `--mode worktrees` / `--strict` always override `auto`.

## Verification

- Run `pnpm verify` before finishing any change; keep it fast (<5s) and 100% zero-network.

## Non-Inferable Invariants

- Never execute real `gh`, `opencode`, `git push`, or Sandcastle sandbox calls inside unit/PBT tests (`pnpm verify`). Test pure logic and dependency seams deterministically.
- Keep `sandcastle-runner` generic: do not hardcode target-repo names, branches, or experiment artifacts into `src/` or `prompts/`.
- CLI flags always override `sandcastle.config.json`, which overrides built-in defaults in `src/config.ts`.
- Preserve backwards-compatible defaults: `verifyCommand` defaults to `"pnpm verify"`, `allowWeb` defaults to `true`, and `--spec-file` implies `noPr: true` while avoiding all `gh` calls.
- `verifyCommand` is executed consistently via `sh -lc` across `DeterministicGate`, post-conflict merge verification, `IntegrationBranch` verification, and final host verification; `pnpm install --ignore-scripts` only runs when `pnpm-lock.yaml` changed.
- Non-dry-run Spec runs emit `.sandcastle/logs/run-summary.json` (including on failure), and `XDG_DATA_HOME` is mounted read-write and forwarded into sandboxes only when set on the host.
- `fastVerify` defaults to `false`; `--fast` makes `worktrees` ticket review use only `verifierModels[0]` on small/clean diffs (<= 150 changed lines, <= 5 files, no deterministic-gate retry) while large diffs and final `IntegrationBranch` review always use full multi-verifier consensus.
- `worktrees` ticket pipelines reuse one `wt.createSandbox()` `Sandbox` handle per ticket worktree across rounds (closing it with the worktree on every exit), use warm `RunResult.resume(feedback)` for Round 2+ fix rounds, and run `verifyCommand` on `integrationBranch` immediately after each ticket merge.
- `direct`/`subagents` runners and `worktrees` Verifier prompts follow the v2 contracts: warm `RunResult.resume()` fix loops, fail-closed 2-layer `PostFlightGate`, and the 4-point anti-shortcut verifier checklist (fixture/asset authenticity, `CODING_STANDARDS.md` property-test coverage, boot/initial-state symmetry, UTC rollover/staleness/5xx negative-caching).
- `mode` defaults to `"auto"`; multi-ticket Specs (`tickets.length >= 2`) skip triage and route to `subagents`, while single-ticket Specs (including `--ticket` filtered and standalone issues) route to `direct` unless System 1 pre-flight triage flags `>= 2` complexity signals (`multiSubsystem`, `greenfield`, `externalApiOrAuth`, `schemaOrMigration`, `concurrencyOrTimers`, `ambiguousAcceptanceCriteria`), `confidence === "low"`, or errors/times out (fail-closed to `subagents`). `worktrees` is never auto-selected.
- System 1 triage defaults: `triageModel` `"opencode-go/claude-haiku-5-5"`, `triageShadow: true`, `escalateDiffLines: 150`, `escalateDiffFiles: 5`; `--no-triage` disables all System 1 calls. `PostFlightGate` Layer 1 deterministically escalates direct diffs above thresholds, touching sensitive/guardrail paths (auth/security, CI workflows, linter/tsconfig/vitest configs, `package.json`/lockfiles), or after `> 1` deterministic-gate retry; Layer 2 runs a fail-closed System 1 boolean risk checklist fed only raw unified `git diff` + issue text. In shadow mode, `RunSummary.postFlightGate` logs Layer 2 risk flags and vote while the System 2 Verifier still runs; when the escalated System 2 Verifier finds blocking defects, the direct Builder is warm-resumed and shares the `maxRounds` budget.
- System 1 invocation lives behind the `TriageAdapter` seam (`src/triage.ts`) so an external provider such as TypeSafe Jev can be plugged in without changing router or gate logic.

## Key Pointers

- [GLOSSARY.md](./GLOSSARY.md) — canonical domain vocabulary (`Spec`, `Ticket`, `Builder`, `Verifier`, `Worktree`, `IntegrationBranch`, `ConsensusReview`, `DeterministicGate`, `RunnerConfig`, `RunSummary`).
- [CODING_STANDARDS.md](./CODING_STANDARDS.md) — TypeScript, linting, and property-based testing standards.
- `sandcastle.config.json` & `src/config.ts` — user-adjustable runner configuration and schema (`verifyCommand`, `allowWeb`, `fastVerify`, etc.).
- `src/` — orchestrator modules (`cli.ts`, `config.ts`, `mode-router.ts`, `triage.ts`, `post-flight-gate.ts`, `spec-file.ts`, `github.ts`, `scheduler.ts`, `direct-runner.ts`, `subagents-runner.ts`, `subagent-definitions.ts`, `ticket-pipeline.ts`, `finalization.ts`, `verifier.ts`, `verification-evidence.ts`, `run-summary.ts`, `sandbox.ts`, `shell.ts`, `run-spec.ts`).
- `prompts/` — Builder, Verifier, debate, consensus, merge, final-fix, final-review, and PR-body prompt templates (interpolate `{{VERIFY_COMMAND}}` rather than hardcoding `pnpm verify`; Verifier templates carry the 4-point anti-shortcut checklist).

## Agent skills

### Issue tracker

GitHub Issues (`jirigrill/sandcastle-runner`) via `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
