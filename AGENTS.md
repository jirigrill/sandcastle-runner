# Sandcastle Runner — Agent Guide

Reusable TypeScript orchestrator built on `@ai-hero/sandcastle` that executes GitHub Spec + sub-issue task graphs in parallel using an iterative Builder ↔ Verifier loop in OpenCode inside macOS Seatbelt sandboxes.

## Verification

- Run `pnpm verify` before finishing any change; keep it fast (<5s) and 100% zero-network.

## Non-Inferable Invariants

- Never execute real `gh`, `opencode`, `git push`, or Sandcastle sandbox calls inside unit/PBT tests (`pnpm verify`). Test pure logic and dependency seams deterministically.
- Keep `sandcastle-runner` generic: do not hardcode target-repo names, branches, or experiment artifacts into `src/` or `prompts/`.
- CLI flags always override `sandcastle.config.json`, which overrides built-in defaults in `src/config.ts`.

## Key Pointers

- [GLOSSARY.md](./GLOSSARY.md) — canonical domain vocabulary (`Spec`, `Ticket`, `Builder`, `Verifier`, `Worktree`, `IntegrationBranch`, `ConsensusReview`, `DeterministicGate`).
- [CODING_STANDARDS.md](./CODING_STANDARDS.md) — TypeScript, linting, and property-based testing standards.
- `sandcastle.config.json` & `src/config.ts` — user-adjustable runner configuration and schema.
- `src/` — orchestrator modules (`cli.ts`, `config.ts`, `github.ts`, `scheduler.ts`, `ticket-pipeline.ts`, `verifier.ts`, `sandbox.ts`, `shell.ts`, `run-spec.ts`).
- `prompts/` — Builder, Verifier, debate, consensus, merge, and PR-body prompt templates.

## Agent skills

### Issue tracker

GitHub Issues (`jirigrill/sandcastle-runner`) via `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
