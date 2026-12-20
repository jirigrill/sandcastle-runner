---
status: proposed
---

# Warm Fix Loops via `@ai-hero/sandcastle` `RunResult.resume()`

Every cold OpenCode session re-reads `AGENTS.md`, `CODING_STANDARDS.md`, the Spec body, and the repository from scratch, paying full cache-miss input rates. Across all three execution modes (`direct`, `subagents`, `worktrees`), when the host `DeterministicGate` fails (or when a `direct`-mode System 2 Verifier reports blocking defects), we continue the existing session via `RunResult.resume(feedback)` instead of spawning a cold session, preserving the warm conversation and prompt-cache prefix while keeping `DeterministicGate` strictly on the host outside the sandbox.

## Consequences

- Fix rounds share the `maxRounds` budget with the initial pass.
- Requires `@ai-hero/sandcastle`'s `RunResult.resume()` to preserve OpenCode session state across Seatbelt invocations when `XDG_DATA_HOME` is mounted; this ADR is `proposed` until verified on `prototype/seatbelt-resume-and-subagents`.
