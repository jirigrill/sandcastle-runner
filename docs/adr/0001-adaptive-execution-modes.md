---
status: accepted
---

# Adaptive Execution Modes (`auto` → `direct` | `subagents`; `worktrees` Explicit Opt-In)

Benchmarking 35 trials in `sandcastle-benchmarks` showed that the v1 cold-start worktree pipeline multiplied input tokens 3.7–6.5× and wall time 2.2–3.3× while scoring 10 points lower in blindfolded audit than a warm subagents orchestrator (77/100 vs 87/100). We replace the fixed worktree pipeline with three execution modes (`direct`, `subagents`, `worktrees`) where `--mode auto` selects only between `direct` (1-ticket tasks) and `subagents` (multi-ticket specs or complex 1-ticket tasks flagged by pre-flight triage). `worktrees` is never auto-selected and requires explicit `--mode worktrees` or `--strict`.

## Considered Options

- **Keep `worktrees` as default and optimize prompts/timeouts:** Still incurs cold-start cache misses and merge-conflict sessions on small and medium specs.
- **Auto-route `> 5` tickets to `worktrees`:** Prematurely pays worktree overhead on 6–10 ticket specs where `subagents` already won on both quality (87/100 vs 77/100 on an 8-ticket spec) and speed (2.2× faster).

## Consequences

- `Builder` keeps `builderShellOnly: true` across all modes (respecting `allowWeb` by allowing `websearch`/`webfetch` when `allowWeb: true`).
- `Orchestrator` in `subagents` mode has its own `orchestratorModel` config (defaulting to `builderModel`) and runs with `task: allow`, `shell: allow`, `edit: deny`.
- `--ticket` filters a Spec to 1 effective ticket so `auto` routes to `direct`; `--fresh` resets `integrationBranch` to `baseBranch` in `direct`/`subagents`; draft PR finalization runs as before unless `--no-pr`, skipping `finalIntegrationReview`.
- `RunSummary` adds additive fields (`executionMode`, `modeReason`, `postFlightGate`) and uses `status: "completed"` in `tickets[]` for `direct`/`subagents` while preserving `"merged"` for `worktrees`.
