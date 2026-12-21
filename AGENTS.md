# Sandcastle Runner — Agent Guide

Thin TypeScript AFK orchestrator (~1,400 LOC across 9 `src/` modules) built on `@ai-hero/sandcastle` that executes GitHub Spec, standalone issue, or offline local Spec JSON task graphs sequentially using a unified **Build → Verify → Finalize** loop in OpenCode inside macOS Seatbelt sandboxes.

## Verification

- Run `pnpm verify` before finishing any change; keep it fast (<5s) and 100% zero-network.

## Non-Inferable Invariants

- Never execute real `gh`, `opencode`, `git push`, or Sandcastle sandbox calls inside unit/PBT tests (`pnpm verify`). Test pure logic and dependency seams (`AgentRunner`, `PipelineDeps`, `RunSpecDeps`) deterministically.
- Keep `sandcastle-runner` generic: do not hardcode target-repo names, branches, or experiment artifacts into `src/` or `prompts/`.
- CLI flags always override `sandcastle.config.json`, which overrides built-in defaults in `src/config.ts`.
- Preserve defaults: `verifyCommand` defaults to `"pnpm verify"`, `allowWeb` defaults to `true`, `builderShellOnly` defaults to `true`, and `--spec-file` implies `noPr: true` while making zero `gh` calls.
- `verifyCommand` is executed consistently via `sh -lc` in `DeterministicGate` and final host verification; `pnpm install --ignore-scripts` only runs when `pnpm-lock.yaml` changed.
- Isolate `@ai-hero/sandcastle` (`run`, `opencode`, `seatbelt`, `Output`) behind `AgentRunner` in `src/runner.ts`: pass inline `prompt` strings only (never `promptFile`/`promptArgs`), always set `maxIterations: 1`, and pass `provider/model#effort` in `model` (never `options.variant`).
- Non-dry-run Spec runs emit `.sandcastle/logs/run-summary.json` (including on failure), and `XDG_DATA_HOME` is mounted read-write and forwarded into sandboxes only when set on the host.

## Key Pointers

- [GLOSSARY.md](./GLOSSARY.md) — canonical domain vocabulary (`Spec`, `Ticket`, `IntegrationBranch`, `Builder`, `Verifier`, `AgentRunner`, `DeterministicGate`, `RunnerConfig`, `RunSummary`, `ModelSpec`).
- [CODING_STANDARDS.md](./CODING_STANDARDS.md) — TypeScript, linting, and property-based testing standards.
- `sandcastle.config.json` & `src/config.ts` — 11-key user-adjustable runner configuration and schema (including `verifierMode`).
- `src/` — 9 focused orchestrator modules (`cli.ts`, `config.ts`, `spec.ts`, `git.ts`, `runner.ts`, `prompts.ts`, `pipeline.ts`, `run-summary.ts`, `run-spec.ts`).
- `prompts/` — 4 Markdown templates (`build-ticket.md`, `verify-integration.md`, `fix-review.md`, `pr-body.md`) rendered via single-pass `{{VAR}}` interpolation in `src/prompts.ts`.

## Agent skills

### Issue tracker

GitHub Issues (`jirigrill/sandcastle-runner`) via `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
