---
status: accepted
---

# Warm Fix Loops via `@ai-hero/sandcastle` `RunResult.resume()`

Every cold OpenCode session re-reads `AGENTS.md`, `CODING_STANDARDS.md`, the Spec body, and the repository from scratch, paying full cache-miss input rates. Across all three execution modes (`direct`, `subagents`, `worktrees`), when the host `DeterministicGate` fails (or when a `direct`-mode System 2 Verifier reports blocking defects), we continue the existing session via `RunResult.resume(feedback)` instead of spawning a cold session, preserving the warm conversation and prompt-cache prefix while keeping `DeterministicGate` strictly on the host outside the sandbox.

## Consequences

- Fix rounds share the `maxRounds` budget with the initial pass.
- Verified on throwaway branch `prototype/seatbelt-resume-and-subagents` (`342bd4e`): `RunResult.resume()` preserved the exact `sessionId` and Turn 1 memory across Seatbelt invocations with `XDG_DATA_HOME` mounted RW and `--standalone --archived` enabled.
