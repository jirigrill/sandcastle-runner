# sandcastle-runner

Reusable TypeScript orchestrator built on [`@ai-hero/sandcastle`](https://github.com/mattpocock/sandcastle) that implements a GitHub Spec or offline local Spec JSON + sub-issue task graph in parallel using an iterative **Builder ↔ Verifier** loop in OpenCode inside macOS Seatbelt sandboxes.

In v2, the execution architecture spans three modes: **`direct`** (one warm session + `DeterministicGate` + 2-layer `PostFlightGate`), **`subagents`** (one warm `Orchestrator` delegating to read-only cross-model `Verifier` subagents), and **`worktrees`** (isolated per-ticket worktree DAG). The default **`--mode auto`** routes multi-ticket Specs to `subagents` and single-ticket / `--ticket` / standalone tasks to `direct` unless System 1 pre-flight triage flags `>= 2` complexity signals, returns low confidence, or errors/times out (then `subagents`); `worktrees` is never auto-selected. Explicit `--mode direct`, `--mode subagents`, and `--mode worktrees` / `--strict` always override `auto`. See [`docs/adr/0001-adaptive-execution-modes.md`](./docs/adr/0001-adaptive-execution-modes.md) and [`GLOSSARY.md`](./GLOSSARY.md).

> **Current limitation:** `sandcastle-runner` currently supports **OpenCode models only** (via the `opencode` CLI) and requires **macOS** (Seatbelt sandbox).

## v2 Execution Modes

| Mode | Selection | Architecture | Verification & Guardrails |
| --- | --- | --- | --- |
| `direct` | `auto` for standalone issues or 1-ticket Specs | One warm OpenCode session on `integrationBranch` (`builderShellOnly: true`, respecting `allowWeb`) | Host `DeterministicGate` (`verifyCommand`) -> warm `RunResult.resume()` fix loop -> 2-layer `PostFlightGate` (Layer 1 deterministic diff/sensitive-path/retry triggers; Layer 2 System 1 risk checklist with fail-closed escalation to System 2 Verifier) |
| `subagents` | `auto` for multi-ticket Specs (or complex 1-ticket issues flagged by pre-flight triage) | One warm `Orchestrator` delegating to injected read-only `Verifier` subagents and shell-only `Builder` subagents | Orchestrator milestone commits + host `DeterministicGate` with warm `RunResult.resume()` fix loop |
| `worktrees` | **Explicit opt-in only** in v2 (`--mode worktrees` / `--strict`; never auto-selected) | Bounded-concurrency DAG scheduler with one isolated git worktree per ticket, parallel execution, and atomic `--no-ff` merge onto `integrationBranch` | Reusable `Sandbox` handle per ticket worktree (`wt.createSandbox()`), warm `RunResult.resume()` for Round 2+ fix rounds, `ConsensusReview` (optional single verifier with `--fast`), post-merge `IntegrationBranch` `verifyCommand`, and transient-error retries |

### Worktrees Mode Pipeline (Explicit Opt-In)


```mermaid
flowchart TD
    Start["Load GitHub Spec DAG or local --spec-file JSON"] --> Prep["Prepare integration branch from baseBranch"]
    Prep --> Scheduler["DAG Scheduler (bounded concurrency)"]

    subgraph Ticket ["Per-Ticket Pipeline (isolated git worktree)"]
        WT["Create worktree (resume commits or --fresh)"] --> Build["Builder (shell-only default): R1 TDD + self-check, R2+ minimal-diff"]
        Build --> Gate{"Deterministic Gates: clean git, commits ahead, verifyCommand"}
        Gate -->|Fail| Build
        Gate -->|Pass| V1["Verifiers Phase 1: independent parallel reviews (full tools; web access via allowWeb)"]
        V1 --> Unanimous1{"All approved?"}
        Unanimous1 -->|Yes| Merge["Sync merge + conflict fix + verifyCommand"]
        Unanimous1 -->|No| V2["Verifiers Phase 2: peer cross-critique / debate"]
        V2 --> Unanimous2{"All approved?"}
        Unanimous2 -->|Yes| Merge
        Unanimous2 -->|No| V3["Verifiers Phase 3: verifierModels[0] synthesizes deduplicated consensus"]
        V3 --> Rounds{"Rounds left?"}
        Rounds -->|Yes| Build
        Rounds -->|No| Fail["Fail ticket"]
    end

    Scheduler --> WT
    Merge --> Integration["Merge ticket into integration branch + verifyCommand + Draft PR"]
    Integration -->|More ready tickets| Scheduler
    Integration -->|All tickets complete| FinalReview["Final Full-Branch Consensus Review (max 2 rounds)"]
    FinalReview -->|Issues & rounds left| FinalFix["Final Builder Fix Pass + clean git check"]
    FinalFix --> FinalReview
    FinalReview -->|Approved| FinalVerify["Host verifyCommand + optional pnpm test:e2e (persisted logs)"]
    FinalVerify --> PR["Push branch · Generate PR body · Mark PR Ready"]
    FinalReview -->|Max rounds exhausted| DraftVerify["Host verifyCommand + optional pnpm test:e2e (persisted logs)"]
    DraftVerify --> DraftPR["Push branch · Update Draft PR (stays Draft) · Exit non-zero"]
```

## Quick Setup

Paste this into your coding agent (OpenCode, Claude Code, Codex, Cursor, Antigravity, etc.):

```text
Follow the setup instructions at https://github.com/jirigrill/sandcastle-runner/blob/main/SETUP_PROMPT.md to install and configure sandcastle-runner for this repository.
```

## Manual Installation & Prerequisites

- **OS:** macOS (Seatbelt sandbox)
- **Runtime:** Node.js 22+ & `pnpm`
- **CLIs:** Authenticated `opencode` CLI (`opencode models` lists available models). The `gh` CLI is only required for GitHub `--spec` runs; offline `--spec-file` runs make no `gh` calls and do not require a GitHub remote or credentials.
- **Global agent skills:** `tdd`, `codebase-design`, `code-review`, and `pr` installed under `skillsDir` (default `~/.agents/skills`):
  ```bash
  npx skills add mattpocock/skills --skill tdd --skill codebase-design --skill code-review --skill pr
  ```
- **Target repo:**
  - `.sandcastle/.gitignore` ignoring runtime artifacts (`logs/`, `worktrees/`, `.env`)
  - A fast, zero-network verification script or command (default `pnpm verify`, configurable via `verifyCommand` / `--verify-command <cmd>`)
  - *(Optional)* If using Playwright E2E, pre-cache browsers on host via `npx playwright install chromium`
  - *(Optional)* Set `XDG_DATA_HOME` on the host to have the directory mounted read-write and forwarded into agent sandboxes for isolated OpenCode session/cost data (`opencode.db`)

Install dependencies:
```bash
pnpm install
pnpm typecheck
```

## Configuration (`sandcastle.config.json`)

All user-adjustable parameters live in [`sandcastle.config.json`](./sandcastle.config.json). You can also place a `sandcastle.config.json` in the root of your target repository (with only the fields you want to override) or pass `--config <path>`.

**Precedence (highest wins):**
1. CLI flags
2. `--config <path>` (if passed) or `<target-repo>/sandcastle.config.json`
3. `<sandcastle-runner>/sandcastle.config.json`
4. Built-in defaults

| Parameter (`sandcastle.config.json`) | CLI Override | Default | Description |
| --- | --- | --- | --- |
| `mode` | `--mode <auto\|direct\|subagents\|worktrees>` / `--strict` | `"auto"` | Execution mode; `auto` routes multi-ticket Specs to `subagents` and single-ticket tasks to `direct` unless live pre-flight triage escalates; `--strict` is an alias for `--mode worktrees` |
| `baseBranch` | `--base-branch <branch>` | `"main"` | Base branch used to create/compare the integration branch |
| `builderModel` | `--builder <ModelSpec>` | `"opencode-go/deepseek-v4.1-flash#high"` | OpenCode `ModelSpec` (`provider/model[#effort]`) for Builder; omit `#<effort>` for provider default |
| `orchestratorModel` | `--orchestrator <ModelSpec>` | defaults to `builderModel` | OpenCode `ModelSpec` for the `subagents` mode Orchestrator session |
| `triageModel` | `--triage-model <ModelSpec>` / `--no-triage` | `"opencode-go/claude-haiku-5-5"` | Fast System 1 model for pre-flight routing and PostFlightGate Layer 2 risk checklist; `--no-triage` disables all System 1 calls |
| `triageShadow` | `--triage-shadow` / `--no-triage-shadow` | `true` | Log PostFlightGate Layer 2 risk flags and ship/escalate vote in `RunSummary` while still running the System 2 Verifier for false-negative calibration |
| `escalateDiffLines` | - | `150` | PostFlightGate Layer 1 hard-escalation threshold: changed lines strictly greater than this value escalate to System 2 |
| `escalateDiffFiles` | - | `5` | PostFlightGate Layer 1 hard-escalation threshold: changed files strictly greater than this value escalate to System 2 |
| `verifierModels` | `--verifiers <ModelSpec,ModelSpec>` | `["opencode-go/hy4-flash#high", "opencode-go/qwen3.8-flash#high"]` | 1+ OpenCode `ModelSpec` entries (`provider/model[#effort]`) for Verifiers (2+ enables peer debate & consensus; `verifierModels[0]` synthesizes the Phase 3 consensus verdict); effort is tuned per model or omitted for provider default |
| `prModel` | `--pr-model <ModelSpec>` | `"opencode-go/qwen3.8-flash#xhigh"` | OpenCode `ModelSpec` (`provider/model[#effort]`) used to generate the PR body via the `pr` skill |
| `maxRounds` | `--max-rounds <n>` | `4` | Max Builder ↔ Verifier rounds per ticket |
| `builderMaxIterations` | `--builder-iterations <n>` | `5` | Max Sandcastle iterations per Builder round |
| `concurrency` | `--concurrency <n>` | `3` | Max parallel tickets scheduled across the DAG frontier |
| `verifierIdleTimeoutSeconds` | `--verifier-timeout <sec>` | `1200` | Idle timeout (seconds) for Verifier sessions |
| `builderShellOnly` | `--builder-full-tools` | `true` | Restrict Builder to shell-only tool (`--builder-full-tools` grants full OpenCode tools) |
| `resumeTicket` | `--fresh` | `true` | Preserve existing ticket commits ahead of integration branch (`--fresh` hard-resets) |
| `noPr` | `--no-pr` | `false` | Skip pushing and creating/updating the GitHub PR (always `true` for `--spec-file` runs) |
| `verifyCommand` | `--verify-command <cmd>` | `"pnpm verify"` | Shell command executed via `sh -lc` for the deterministic gate, merge/integration-branch verification, and final host verification |
| `allowWeb` | `--no-web` | `true` | Allow `websearch` and `webfetch` for Builder, Orchestrator, and Verifier sessions/subagents (`--no-web` denies both) |
| `fastVerify` | `--fast` | `false` | Use only `verifierModels[0]` on small/clean ticket diffs (<= 150 changed lines, <= 5 files, no deterministic-gate retry); large diffs and final integration review always use full multi-verifier consensus |
| `skillsDir` | `--skills-dir <path>` | `"~/.agents/skills"` | Host directory mounted read-only into sandboxes for agent skills |

## Usage

Dry run (inspects GitHub or local task graph and active config without launching agents):
```bash
pnpm run:spec -- --repo /path/to/repo --spec 15 --dry-run
```

Run completely offline from a local Spec JSON file (implies `noPr: true`, skips all `gh` calls, and defaults the integration branch to `integration/spec-<specNumber>`):
```bash
pnpm run:spec -- --repo /path/to/repo --spec-file /path/to/spec.json --dry-run
```

Offline Spec JSON shape (`tickets` may be empty/omitted for a standalone Spec):
```json
{
  "specNumber": 42,
  "specTitle": "Offline Spec",
  "specBody": "Spec description",
  "repoSlug": "local/offline",
  "specUrl": "",
  "tickets": [
    { "number": 100, "title": "First ticket", "body": "Details" },
    { "number": 101, "title": "Second ticket", "body": "Details", "blockedBy": [100] }
  ]
}
```

Run a **single ticket** first (keeps the PR as Draft so you can inspect prompts, logs, and diff):
```bash
pnpm run:spec -- --repo /path/to/repo --spec 15 --ticket 16
```

Run the **entire spec** (default `auto` routes multi-ticket Specs to `subagents`; use `--mode worktrees` for the isolated parallel worktree DAG):
```bash
pnpm run:spec -- --repo /path/to/repo --spec 15
```

Run against a repository that uses `npm test` instead of `pnpm verify`, with Verifier web access disabled:
```bash
pnpm run:spec -- --repo /path/to/repo --spec 15 --verify-command "npm test" --no-web
```

Run the worktrees pipeline with a single fast verifier on small clean ticket diffs (large diffs still escalate to full consensus):
```bash
pnpm run:spec -- --repo /path/to/repo --spec 15 --mode worktrees --fast
```

### Additional CLI Flags
- `--repo <path>` — path to target Git repository (default: current directory)
- `--spec <number>` — parent GitHub spec issue number (exactly one of `--spec` or `--spec-file` is required)
- `--spec-file <path>` — local JSON Spec + Ticket dependency graph; mutually exclusive with `--spec`, implies `--no-pr`, and skips all `gh` CLI calls
- `--ticket <number>` — run only a single unblocked sub-issue and stop (optional)
- `--config <path>` — explicit path to a `sandcastle.config.json` file
- `--integration <branch>` — integration branch name (default: `integration/spec-<N>`)
- `--verify-command <cmd>` — override `verifyCommand` (non-empty shell command executed via `sh -lc`)
- `--no-web` — deny `websearch` and `webfetch` for Builder, Orchestrator, and Verifier sessions/subagents
- `--fast` — set `fastVerify: true` (single `verifierModels[0]` review on small/clean ticket diffs; full consensus on large diffs and final integration review)
- `--mode <auto|direct|subagents|worktrees>` / `--strict` — execution mode (default `auto`; `--strict` is an alias for `--mode worktrees`; explicit modes always override `auto`)
- `--orchestrator <ModelSpec>` — override `orchestratorModel` for `subagents` mode (defaults to the resolved `builderModel`)
- `--triage-model <ModelSpec>` — override `triageModel` for System 1 pre-flight routing and PostFlightGate Layer 2
- `--no-triage` — disable all System 1 triage calls (pre-flight routing falls back to `direct` for single-ticket tasks)
- `--triage-shadow` / `--no-triage-shadow` — enable or disable PostFlightGate Layer 2 shadow mode (default enabled)
- `--dry-run` — print task graph and exit without running agents

## Run Telemetry & Isolated OpenCode Data

- Every non-dry-run Spec execution writes `.sandcastle/logs/run-summary.json` (formatted JSON), including on failure. It records Spec metadata, the active config snapshot (`builderModel`, `verifierModels`, `verifyCommand`, `allowWeb`, `concurrency`, `maxRounds`), `executionMode`, `modeReason`, optional `postFlightGate` outcome (escalation reason, Layer 2 risk flags, shadow vote, Verifier approval), overall status and duration, per-`Ticket` status/duration/rounds/`DeterministicGate` failures/`ConsensusReview` Phase 1/2/3 counts, and the final `IntegrationBranch` review rounds and verification outcome when applicable.
- Per-command verification output logs are written under `.sandcastle/logs/` with bounded tails embedded in verification evidence and PR bodies.
- `worktrees` mode reuses one `Sandbox` handle per ticket worktree, warm-resumes Round 2+ Builder fixes via `RunResult.resume(feedback)`, and runs `verifyCommand` on `integrationBranch` immediately after every ticket merge to surface cross-ticket regressions early. Verifier prompt templates include the 4-point anti-shortcut checklist (fixture/asset authenticity, `CODING_STANDARDS.md` property-test coverage, boot/initial-state symmetry, and UTC rollover/staleness/5xx negative-caching).
- When `XDG_DATA_HOME` is set on the host, the directory is created if needed, mounted read-write into the Seatbelt sandbox, and forwarded as `XDG_DATA_HOME` for isolated OpenCode session/cost accounting (`opencode.db`). When unset, no extra mount or env var is added.
