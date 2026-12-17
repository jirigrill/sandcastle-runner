# Glossary

Canonical domain vocabulary for `sandcastle-runner`. Use these terms consistently across code, prompts, tests, and issues.

- **Spec** (`SpecContext`): A parent GitHub issue defining a feature or milestone together with its child `Ticket` sub-issues and dependency graph. When a GitHub issue has no sub-issues (`isStandalone: true`), it is treated as a single-`Ticket` Spec and skips the redundant final `IntegrationBranch` review.
- **Ticket** (`TicketNode`): A single GitHub sub-issue of a `Spec` (or the `Spec` issue itself when standalone) with an optional list of `blockedBy` ticket numbers. Executed in its own isolated `Worktree` on branch `ticket/<number>`.
- **DAG Scheduler** (`runDagScheduler`): Bounded-concurrency scheduler that dispatches every unblocked `Ticket` across the dependency frontier without cancelling healthy siblings when one ticket fails.
- **IntegrationBranch**: The target branch (default `integration/spec-<N>`, created from `baseBranch`) into which verified `Ticket` branches are merged (`--no-ff`) and from which the Spec PR is opened.
- **Worktree**: An isolated git worktree managed by `@ai-hero/sandcastle` for a single `Ticket` pipeline run. By default (`resumeTicket: true`), existing commits ahead of the integration branch are preserved on retry; `--fresh` hard-resets.
- **Builder**: The OpenCode agent that implements a `Ticket` (Round 1: TDD + pre-flight self-check; Round 2+: minimal-diff fix mode). Runs in `shellOnly` mode by default (`--builder-full-tools` opts out).
- **DeterministicGate** (`runDeterministicGates`): Fast, zero-LLM checks run after every `Builder` round (`git status` clean, commits ahead of `baseSha`, `pnpm install --ignore-scripts` if lockfile changed, `pnpm verify`). Failures return directly to the `Builder` without spending `Verifier` tokens.
- **Verifier**: An OpenCode review agent running with full tools + web access (`verifierIdleTimeoutSeconds`, default `1200s`) that empirically audits a `Ticket` or `IntegrationBranch`.
- **ConsensusReview** (`runConsensusReview`): Three-phase multi-`Verifier` protocol: (1) independent parallel reviews, (2) peer cross-critique/debate on disagreement, (3) single deduplicated consensus verdict synthesized by `verifierModels[0]` (the first configured `Verifier`) for the `Builder`.
- **RunnerConfig** (`CliConfig` / `sandcastle.config.json`): Merged runtime configuration resolved in order `CLI flags > --config or <repo>/sandcastle.config.json > sandcastle-runner/sandcastle.config.json > built-in defaults`.
- **ModelSpec**: An OpenCode model identifier (`provider/model`) with an optional `#<effort>` reasoning-effort suffix (e.g. `provider/model#high`), used to configure `Builder` and `Verifier` models. _Avoid_: variant, thinking level.
