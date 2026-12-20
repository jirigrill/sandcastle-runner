# Sandcastle Runner v2 — Retrospective & Adaptive Architecture Overhaul Plan

**Date:** 2026-12-20  
**Inputs:**
- 35-Trial 5-Arm Benchmark + Hidden Gold E2E + Blindfolded `Gemini Carbon (High)` Audit ([`sandcastle-benchmarks/docs/benchmark-analysis-report.md`](../../sandcastle-benchmarks/docs/benchmark-analysis-report.md))
- Primary-Source Architecture Research ([`docs/research/adaptive-architecture-overhaul.md`](./research/adaptive-architecture-overhaul.md))
- System 1 Triage & Routing Research ([`docs/research/system1-triage-and-routing.md`](./research/system1-triage-and-routing.md))
- Current `sandcastle-runner` codebase (`src/`, `prompts/`, `sandcastle.config.json`)

---

## Part 1 — Retrospective (`/retro`, ordered by severity)

### 1. [Critical — Tool Economy & Architecture] Fixed 53-Session Cold-Start Pipeline Multiplies Tokens 4–10× Without Winning Quality
- **Evidence:** On Track 2 (6 single-ticket tasks), `opencode-vanilla-skills` matched `sandcastle-runner`'s **6/6 (100%)** in **3.3× less time** (`36.7m` vs `122.5m`) and **3.7–6.5× fewer tokens** (`392.5k` vs `1.45M` input). On Track 1 (8-ticket Spec #15), `opencode-subagents-skills` beat `sandcastle-runner` by **+10 points** in blindfolded `Gemini Carbon (High)` audit (**87/100** vs **77/100**) while running **2.2× faster** (`46.0m` vs `103.4m`) and using **3.8× fewer input tokens** (`722.6k` vs `2.74M`).
- **Root cause:** `sandcastle-runner` unconditionally runs the heaviest possible assembly line — isolated git worktree + cold Builder session + 2 cold Verifier sessions + Phase-2 debates + Phase-3 synthesis + merge-conflict sessions + Final Integration Review (**53 cold OpenCode sessions, 1,119 steps, 1,553 tool calls** on Track 1). Every cold session re-reads `AGENTS.md`, `CODING_STANDARDS.md`, the 43 KB `SPEC_BODY`, and the codebase from scratch, destroying prompt-cache prefix reuse.
- **Fix:** Introduce adaptive execution modes (`--mode auto | direct | subagents | worktrees`) plus warm fix loops via `@ai-hero/sandcastle`'s built-in `RunResult.resume()`.

### 2. [Confirmed Keep — Tool Economy] Preserve `builderShellOnly: true` for Builders (Respecting `allowWeb`)
- **Empirical evidence from controlled 1:1 A/B (`#20`, `deepseek-v4.1-flash`):** Stripping `read`/`edit`/`grep` from the Builder shrunk tool schemas and nudged batched shell commands — cutting Builder tool calls by **-43.5%** and total Builder tokens by **-31.1%** (uncached `-3.3%`, wall time `-2.4%`) in 1 round, while Verifiers stayed on full read-only tools for clean traces without accidental edits.
- **Bug in current `src/sandbox.ts:66-70`:** `builderShellOnly: true` currently sets `{"*": "deny", "shell": "allow"}`, which accidentally blocks `websearch` and `webfetch` even when `allowWeb: true` (preventing Builders from checking external API docs in real runs).
- **Decision:** Keep `builderShellOnly: true` as the default for Builders across all 3 modes (`direct`, `subagents` `builder.md`, `worktrees`), **fix `buildAgentEnv` so `allowWeb: true` adds `"websearch": "allow", "webfetch": "allow"` alongside `"shell": "allow"`**, keep the `subagents` Orchestrator on `task: allow` + read-only tools, and keep Verifiers on full read-only tools (`edit: deny`).

### 3. [High — Quality & Automated Checks] Single-Agent Self-Review Silently Cuts Corners on Greenfield/API Specs
- **Evidence:** Both single-agent vanilla Arms (`opencode-vanilla-skills` 71/100, `opencode-vanilla` 65/100) passed `8/8` + `4/4` mocked E2E while shipping **critical production defects**: fabricated wide-row ČHMÚ fixtures (0 live metrics), synthetic/near-silent `ffmpeg` MP3s misattributed in `CREDITS.md`, and missing `ViewerController` `fast-check` property tests. **All three Arms with independent cross-model verifiers shipped 0 critical defects.**
- **Fix:** Keep `direct` mode (single agent + deterministic gate) for **single-ticket tasks in existing repos**, and default **multi-ticket specs** to `subagents` mode with read-only cross-model verifier subagents (`edit: deny`).

### 4. [Medium — Coding Standards & Verifier Focus] Verifier Prompts Missed Specific Real-World Defects
- **Evidence:** Even with 2 verifiers, `sandcastle-runner` shipped 3 Major bugs on Track 1 that `opencode-subagents-skills` avoided: (a) skipping the 8 s startup timeout on boot Spot 0, (b) discarding WMO 4680 `100–199` codes present in its own fixture, (c) missing UTC midnight date-rollover fallback, plus omitting `ViewerController` `fast-check` tests and leaving a 25% crossfade opacity dip / DOM re-mount flicker.
- **Fix:** Tighten verifier prompts (and `subagents` verifier agent prompts) with a compact, concrete verification checklist:
  1. Fixture & asset authenticity (verify external API fixtures match real schemas and media assets are non-empty/non-placeholder).
  2. `CODING_STANDARDS.md` property-test coverage (every stateful controller/parser covered, not just one module).
  3. Boot/initial-state symmetry (initial state obeys the same timeouts/invariants as steady-state transitions).
  4. External time/date boundaries (UTC rollovers, observation timestamp staleness, negative-caching of 5xx errors).

### 5. [Medium — Resilience & Integration Checks] Already-Fixed vs. Remaining Runner Gaps
- **Already fixed during benchmark:** Builder `idleTimeoutSeconds` (`600s → 1200s`), reserved `SOURCE_BRANCH` in `merge-prompt.md` `promptArgs`, and `withTransientRetry` (`5s → 15s → 30s` exponential backoff on `ECONNRESET`/5xx).
- **Remaining:** In `worktrees` mode, run `verifyCommand` on `integrationBranch` immediately after each ticket merge (not only inside the ticket worktree) so cross-ticket regressions surface early.

---

## Part 2 — Adaptive v2 Architecture

### Mode Selection (`--mode auto | direct | subagents | worktrees`)

`--mode auto` chooses **only between `direct` and `subagents`** (never auto-selecting `worktrees`). Explicit `--mode <direct|subagents|worktrees>` CLI flags or `sandcastle.config.json` always override `auto`.

| Mode | When `auto` Selects It | Execution Architecture | Verification & Guardrails | Target Performance |
| --- | --- | --- | --- | --- |
| **`direct`** | Standalone issue (`isStandalone: true`) **or** 1-ticket Spec (`tickets.length === 1`) | **1 warm OpenCode session** in Seatbelt (`branchStrategy: { type: "head" }` on `integrationBranch`) with `tdd` + `code-review` skills, `builderShellOnly: true` (respecting `allowWeb`), `task: deny`. | Host `DeterministicGate` (`verifyCommand`) → warm `RunResult.resume()` fix loop (up to `maxRounds`), followed by the **2-Layer Post-Flight Gate** (`≤ 150 LOC / ≤ 5 files` ceiling + optional System 1 risk-signal checklist → escalate to System 2 Verifier on any risk flag). | **~3.3× faster, ~4–6× fewer tokens** (matches `opencode-vanilla-skills` 6/6) |
| **`subagents`** | Multi-ticket Spec with **≥ 2 tickets** (`tickets.length >= 2`), or when System 1 pre-flight flags a standalone issue as multi-subsystem/greenfield | **1 warm Orchestrator session** (`task: allow` + read-only tools) in Seatbelt with injected read-only cross-model verifier subagents (`edit: deny`) + shell-only `builder` subagent (`allowWeb`-aware) in `"$HOME/.config/opencode/agents/"` (`tdd` + `code-review` skills, zero worktree merge conflicts). | Orchestrator delegates implementation + independent cross-model review; after session returns, host runs `DeterministicGate` (`verifyCommand`) → warm `RunResult.resume()` fix loop if gate fails. | **~2.2× faster, ~3.8× fewer input tokens, +10 audit pts** (matches/beats `opencode-subagents-skills` 87/100) |
| **`worktrees`** | **Explicit opt-in only** (`--mode worktrees` or `--strict`) — never auto-selected | Existing DAG scheduler + isolated git worktree per ticket + parallel execution + atomic merge onto `integrationBranch`. | Upgraded with reusable sandbox, warm `RunResult.resume()` fix rounds, `--fast` single-verifier option, post-merge `integration` `verifyCommand`, and `withTransientRetry`. | Reserved for 15–30+ ticket monorepo DAGs or interruptible overnight runs |

#### Calibrated System 1 Pre-Flight & 2-Layer Post-Flight Gate (`triageModel?: ModelSpec`)

Grounded in [`docs/research/system1-triage-and-routing.md`](./research/system1-triage-and-routing.md) (Anthropic Routing, RouteLLM, Kumar et al. `arXiv:2606.15689`, Thakur et al. `arXiv:2406.12624`, Moon et al. `arXiv:2505.16222`):

- **Pre-Flight Routing (standalone / 1-ticket issues only; multi-ticket specs skip directly to `subagents`):**
  - When `triageModel` is configured, extract **structured boolean complexity signals** (`multiSubsystem`, `greenfield`, `externalApiOrAuth`, `schemaOrMigration`, `concurrencyOrTimers`, `ambiguousAcceptanceCriteria`, `confidence`).
  - Route to `subagents` if `≥ 2` signals are `true`, `confidence === "low"`, or the triage call errors/times out; otherwise `direct`.
- **2-Layer Post-Flight Gate (`direct` mode only, after `DeterministicGate` passes):**
  - **Layer 1 — Deterministic Hard-Escalation (`0 ms, $0`):** Always escalate to a System 2 Verifier (`verifierModels[0]`) if ANY of:
    1. Diff exceeds **`150` changed lines** (`escalateDiffLines`) or **`5` files** (`escalateDiffFiles`) — past 150 LOC, System 1 review F1 collapses from `0.657` to `0.043`.
    2. Sensitive or guardrail paths touched (auth/security, CI workflows, linter/tsconfig/vitest configs, `package.json` scripts).
    3. Required **`> 1`** deterministic-gate retry/resume round.
  - **Layer 2 — System 1 Risk-Signal Checklist (fail-closed, `~2 s`, only on clean `≤ 150 LOC / ≤ 5 files` diffs):**
    - Input is **raw `git diff` + issue text only** (strip builder self-summary to prevent framing bias).
    - Asks concrete boolean risk signals (`touchesAuthOrSecurity`, `addsExternalApiOrMockedFixtures`, `addsBinaryOrMediaAssets`, `touchesConcurrencyOrTimers`, `weakensTestsOrErrorHandling`), **never** "is this code bug-free?".
    - **Fail-closed:** Any `true` flag, parse error, or timeout escalates to a System 2 Verifier. Roll out in shadow-logging mode first on `sandcastle-benchmarks` (target `< 5%` false-negative rate).

### Clean Subagent Injection Inside Seatbelt (Zero Git Pollution)

Per primary-source verification of `@ai-hero/sandcastle@0.19.0` (`dist/sandboxes/seatbelt.js`):
- Do **not** write `.opencode/agents/*.md` into the target repository (risks dirtying `git status` or leaking into PR commits).
- Instead, generate `builder.md`, `verifier-1.md`, `verifier-2.md` into an ephemeral host temp directory (`0700`, cleaned up on exit — identical to `auth-export.json` in `src/sandbox.ts`), mount it read-only into Seatbelt, and copy it into `"$HOME/.config/opencode/agents/"` inside `sandbox.onSandboxReady`.
- Enforce least privilege in agent frontmatter:
  - `builder.md`: pinned to `config.builderModel`, shell-only by default (`builderShellOnly: true`, overridable via `--builder-full-tools`), `tdd` skill pointer.
  - `verifier-1.md`, `verifier-2.md`: pinned to `config.verifierModels[0..N]`, **`edit: deny`**, read-only + shell verification, `code-review` skill + anti-shortcut checklist.

### Warm Fix Loops via `RunResult.resume()`

Across **all three modes**, whenever the host `DeterministicGate` (`verifyCommand`) fails after a Builder/Orchestrator pass:
- Call `res = await withTransientRetry(() => res.resume(compactGateFeedback), ...)` instead of spawning a cold session.
- Preserves the entire warm prompt cache (50–98% input token savings per Anthropic/OpenAI/DeepSeek caching mechanics) and avoids re-reading the repo.

---

## Part 3 — Phased Implementation Plan

### Phase 1: Config, CLI & Deterministic Mode Router (Low risk, backwards-compatible)
- **Files:**
  - `src/config.ts`: Add `mode: "auto" | "direct" | "subagents" | "worktrees"` (default `"auto"`), `triageModel?: ModelSpec`, `escalateDiffLines: number` (default `150`), `escalateDiffFiles: number` (default `5`), `fastVerify: boolean` (default `false`); **keep `builderShellOnly: true` default** (overridable via existing `--builder-full-tools`, and fixed to respect `allowWeb`).
  - `src/cli.ts`: Add `--mode <auto|direct|subagents|worktrees>`, `--triage-model <ModelSpec>`, `--fast`, `--strict` (alias for `--mode worktrees`).
  - `src/mode-router.ts` (new): Pure `resolveExecutionMode(config, ctx)` + optional System 1 pre-flight structured boolean classifier with deterministic unit tests in `tests/mode-router.test.ts`.
  - `src/run-summary.ts`: Record `executionMode` and `modeReason` in `.sandcastle/logs/run-summary.json`.

### Phase 2: Sandbox & Subagent Injection Primitives
- **Files:**
  - `src/subagent-definitions.ts` (new): Pure generators for `builder.md` and `verifier-N.md` Markdown frontmatter (`mode: subagent`, `model`, `permission.edit: deny` for verifiers) + temp-dir materializer with exit cleanup.
  - `src/sandbox.ts`:
    - Support `subagentsDir` mount + `onSandboxReady` copy into `"$HOME/.config/opencode/agents/"`.
    - Support `disableSubagents: true` (`permission.task = "deny"`) for `direct` mode.
    - Add `--standalone` and `--archived` to `createAgent()` `extraArgs` (cleaner headless isolation per OpenCode CLI docs).
    - Add `XDG_CACHE_HOME` / `npm_config_store_dir` / `npm_config_cache` inside `XDG_DATA_HOME` when set (fixes macOS Seatbelt `EPERM` on `pnpm add`).
  - Unit tests in `tests/subagent-definitions.test.ts`.

### Phase 3: `direct` Mode Runner (Track 2 Speed/Cost Parity)
- **Files:**
  - `prompts/direct-prompt.md` (new): Compact single-ticket prompt referencing `tdd` + `code-review` skills and `{{VERIFY_COMMAND}}` (no bloated multi-ticket scaffolding).
  - `src/direct-runner.ts` (new):
    1. Create/checkout `integrationBranch` from `baseBranch`.
    2. Run 1 warm Seatbelt `opencode` session (`task: deny`, `builderModel`) via `run()`.
    3. Run host `DeterministicGate` (`verifyCommand`, bounded 8 KB feedback).
    4. If gate fails, call `res.resume(feedback)` up to `maxRounds` (keeping warm cache).
    5. Run the **2-Layer Post-Flight Gate** (Layer 1 deterministic `>150 LOC` / `>5 files` / sensitive paths / `>1` retry; Layer 2 optional System 1 boolean risk checklist on raw `git diff` + issue text, fail-closed); if escalated, run 1 read-only System 2 Verifier pass (`verifierModels[0]`) and warm-resume Builder if blocking defects are found.
    6. Ensure clean git commit on `integrationBranch` and return `RunSummary`.
  - Unit tests in `tests/direct-runner.test.ts` (mocked runner/gate seams).

### Phase 4: `subagents` Mode Runner (Track 1 Quality + Speed Winner)
- **Files:**
  - `prompts/subagents-orchestrator-prompt.md` (new): Orchestrator workflow modeled directly on our `#1 (87/100)` `opencode-subagents-skills` Arm:
    - Follow topological ticket order (`blockedBy` DAG).
    - Delegate ticket slices to `builder` (`tdd` skill), commit clean checkpoints per ticket/milestone.
    - Run `{{VERIFY_COMMAND}}` after each milestone.
    - Delegate independent review to `verifier-1` and `verifier-2` (`code-review` skill + anti-shortcut checklist: real fixtures, real assets, `CODING_STANDARDS.md` `fast-check` coverage, boot/edge-case symmetry, UTC/staleness handling).
    - Delegate targeted fixes to `builder` until verifiers approve.
  - `src/subagents-runner.ts` (new):
    1. Materialize subagent definitions into temp dir + mount into Seatbelt `$HOME/.config/opencode/agents/`.
    2. Run 1 warm orchestrator session on `integrationBranch`.
    3. Run host `DeterministicGate` (`verifyCommand`); if failed, call `res.resume(feedback)` (up to `maxRounds`).
    4. Ensure clean git commit on `integrationBranch` and emit `RunSummary`.
  - Unit tests in `tests/subagents-runner.test.ts`.

### Phase 5: `worktrees` Mode Upgrades & Benchmark Verification
- **Files:**
  - `src/ticket-pipeline.ts`: Use `RunResult.resume()` for Round 2+ fix rounds inside the same worktree; run `verifyCommand` on `integrationBranch` after merge; support `--fast` (1 verifier on small/clean diffs, 2 verifiers on large diffs or final review).
  - `src/run-spec.ts`: Dispatch to `runDirectMode`, `runSubagentsMode`, or existing `runWorktreesMode` based on `resolveExecutionMode()`.
  - Update `AGENTS.md`, `GLOSSARY.md`, `README.md`, and `sandcastle.config.json`.
- **Verification Gate:**
  1. `pnpm --dir ../sandcastle-runner verify` passes (<5s, 100% zero-network).
  2. Re-run `sandcastle-runner` on `sandcastle-benchmarks` (`--mode auto`):
     - **Track 2 (6 tasks):** Target **6/6 (100%)**, total time **<45 min** (down from 122.5m), input tokens **<500k** (down from 1.45M).
     - **Track 1 (`mountain-panorama-spec-15`):** Target **8/8 + 4/4 hidden gold E2E**, wall time **<55 min** (down from 103.4m), input tokens **<900k** (down from 2.74M), blindfolded `Gemini Carbon (High)` score **≥87/100** (up from 77/100).
