# Sandcastle Runner — Agent Guide

Reusable TypeScript orchestrator built on `@ai-hero/sandcastle` that executes GitHub Spec or offline local Spec JSON + sub-issue task graphs in parallel using an iterative Builder ↔ Verifier loop in OpenCode inside macOS Seatbelt sandboxes.

## Verification

- Run `pnpm verify` before finishing any change; keep it fast (<5s) and 100% zero-network.

## Non-Inferable Invariants

- Never execute real `gh`, `opencode`, `git push`, or Sandcastle sandbox calls inside unit/PBT tests (`pnpm verify`). Test pure logic and dependency seams deterministically.
- Keep `sandcastle-runner` generic: do not hardcode target-repo names, branches, or experiment artifacts into `src/` or `prompts/`.
- CLI flags always override `sandcastle.config.json`, which overrides built-in defaults in `src/config.ts`.
- Preserve backwards-compatible defaults: `verifyCommand` defaults to `"pnpm verify"`, `allowWeb` defaults to `true`, and `--spec-file` implies `noPr: true` while avoiding all `gh` calls.
- `verifyCommand` is executed consistently via `sh -lc` across `DeterministicGate`, post-conflict merge verification, `IntegrationBranch` verification, and final host verification; `pnpm install --ignore-scripts` only runs when `pnpm-lock.yaml` changed.
- Non-dry-run Spec runs emit `.sandcastle/logs/run-summary.json` (including on failure), and `XDG_DATA_HOME` is mounted read-write and forwarded into sandboxes only when set on the host.

## Key Pointers

- [GLOSSARY.md](./GLOSSARY.md) — canonical domain vocabulary (`Spec`, `Ticket`, `Builder`, `Verifier`, `Worktree`, `IntegrationBranch`, `ConsensusReview`, `DeterministicGate`, `RunnerConfig`, `RunSummary`).
- [CODING_STANDARDS.md](./CODING_STANDARDS.md) — TypeScript, linting, and property-based testing standards.
- `sandcastle.config.json` & `src/config.ts` — user-adjustable runner configuration and schema (`verifyCommand`, `allowWeb`, etc.).
- `src/` — orchestrator modules (`cli.ts`, `config.ts`, `spec-file.ts`, `github.ts`, `scheduler.ts`, `ticket-pipeline.ts`, `finalization.ts`, `verifier.ts`, `verification-evidence.ts`, `run-summary.ts`, `sandbox.ts`, `shell.ts`, `run-spec.ts`).
- `prompts/` — Builder, Verifier, debate, consensus, merge, final-fix, final-review, and PR-body prompt templates (interpolate `{{VERIFY_COMMAND}}` rather than hardcoding `pnpm verify`).

## Agent skills

### Issue tracker

GitHub Issues (`jirigrill/sandcastle-runner`) via `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
