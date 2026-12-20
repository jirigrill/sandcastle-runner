---
status: accepted
---

# Two-Layer Post-Flight Gate with Shadow-Mode System 1 Triage

Single-agent self-review in `direct` mode can miss subtle bugs or silently cut corners, yet running a full System 2 Verifier on every small clean diff destroys `direct` mode's 3.3× speed advantage. We gate `direct` mode after `DeterministicGate` passes with a two-layer `PostFlightGate`: Layer 1 applies zero-LLM deterministic hard-escalation triggers (`> 150` changed lines, `> 5` files, sensitive/guardrail paths, or `> 1` retry round) because LLM review F1 collapses past 150 LOC (`arXiv:2606.15689`); Layer 2 runs a fast `TriageModel` (`opencode-go/claude-haiku-5-5` by default) over only the raw `git diff` + issue text (stripping Builder commentary to prevent framing bias) using discrete boolean risk flags with fail-closed escalation.

## Considered Options

- **Unconditional System 2 Verifier in `direct` mode:** Eliminates single-agent blind spots but adds cold Verifier latency and tokens even on 10-line bug fixes.
- **Pure System 1 "is this diff bug-free?" judge:** Vulnerable to leniency bias and catastrophic F1 drop on large diffs.
- **TypeSafe Jev native System 1 API:** Offers calibrated probabilities and ~200 ms latency, but requires a separate vendor SDK/key; keeping triage behind a small adapter seam allows plugging Jev in later without changing the gate.

## Consequences

- `triageShadow` defaults to `true`: pre-flight routing is live (routing complex 1-ticket issues to `subagents`), while Post-Flight Layer 2 logs its `ship`/`escalate` vote in `RunSummary` and still runs the System 2 Verifier (`verifierModels[0]`) so the true false-negative rate can be measured (`< 5%` target) before disabling shadow mode. `--no-triage` disables System 1 calls entirely.
- On escalation, `verifierModels[0]` runs as a cold read-only Seatbelt session; if blocking defects are found, the `direct` Builder session is warm-resumed, `DeterministicGate` re-runs, and verification repeats within the shared `maxRounds` budget.
