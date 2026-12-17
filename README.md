# sandcastle-runner

Reusable TypeScript orchestrator built on [`@ai-hero/sandcastle`](https://github.com/mattpocock/sandcastle) that implements a GitHub Spec + sub-issue task graph in parallel using an iterative **Builder ↔ Verifier** loop in OpenCode inside macOS Seatbelt sandboxes.

> **Current limitation:** `sandcastle-runner` currently supports **OpenCode models only** (via the `opencode` CLI) and requires **macOS** (Seatbelt sandbox).

## How the Pipeline Works

```mermaid
flowchart TD
    Start["Load GitHub Spec + Sub-issues DAG"] --> Prep["Prepare integration branch from baseBranch"]
    Prep --> Scheduler["DAG Scheduler (bounded concurrency)"]

    subgraph Ticket ["Per-Ticket Pipeline (isolated git worktree)"]
        WT["Create worktree (resume commits or --fresh)"] --> Build["Builder (shell-only default): R1 TDD + self-check, R2+ minimal-diff"]
        Build --> Gate{"Deterministic Gates: clean git, commits ahead, pnpm verify"}
        Gate -->|Fail| Build
        Gate -->|Pass| V1["Verifiers Phase 1: independent parallel reviews (full tools + web)"]
        V1 --> Unanimous1{"All approved?"}
        Unanimous1 -->|Yes| Merge["Sync merge + conflict fix + pnpm verify"]
        Unanimous1 -->|No| V2["Verifiers Phase 2: peer cross-critique / debate"]
        V2 --> Unanimous2{"All approved?"}
        Unanimous2 -->|Yes| Merge
        Unanimous2 -->|No| V3["Verifiers Phase 3: verifierModels[0] synthesizes deduplicated consensus"]
        V3 --> Rounds{"Rounds left?"}
        Rounds -->|Yes| Build
        Rounds -->|No| Fail["Fail ticket"]
    end

    Scheduler --> WT
    Merge --> Integration["Merge ticket into integration branch + pnpm verify + Draft PR"]
    Integration -->|More ready tickets| Scheduler
    Integration -->|All tickets complete| FinalReview["Final Full-Branch Consensus Review (max 2 rounds)"]
    FinalReview -->|Issues & rounds left| FinalFix["Final Builder Fix Pass + clean git check"]
    FinalFix --> FinalReview
    FinalReview -->|Approved| FinalVerify["Host pnpm verify + optional pnpm test:e2e (persisted logs)"]
    FinalVerify --> PR["Push branch · Generate PR body · Mark PR Ready"]
    FinalReview -->|Max rounds exhausted| DraftVerify["Host pnpm verify + optional pnpm test:e2e (persisted logs)"]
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
- **CLIs:** Authenticated `gh` CLI and `opencode` CLI (`opencode models` lists available models)
- **Global agent skills:** `tdd`, `code-review`, and `pr` installed under `skillsDir` (default `~/.agents/skills`):
  ```bash
  npx skills add mattpocock/skills --skill tdd --skill code-review --skill pr
  ```
- **Target repo:**
  - `.sandcastle/.gitignore` ignoring runtime artifacts (`logs/`, `worktrees/`, `.env`)
  - A fast, zero-network `pnpm verify` script in `package.json`
  - *(Optional)* If using Playwright E2E, pre-cache browsers on host via `npx playwright install chromium`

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
| `baseBranch` | `--base-branch <branch>` | `"main"` | Base branch used to create/compare the integration branch |
| `builderModel` | `--builder <ModelSpec>` | `"opencode-go/deepseek-v4.1-flash#high"` | OpenCode `ModelSpec` (`provider/model[#effort]`) for Builder; omit `#<effort>` for provider default |
| `verifierModels` | `--verifiers <ModelSpec,ModelSpec>` | `["opencode-go/hy4-flash#high", "opencode-go/qwen3.8-flash#high"]` | 1+ OpenCode `ModelSpec` entries (`provider/model[#effort]`) for Verifiers (2+ enables peer debate & consensus; `verifierModels[0]` synthesizes the Phase 3 consensus verdict); effort is tuned per model or omitted for provider default |
| `prModel` | `--pr-model <ModelSpec>` | `"opencode-go/qwen3.8-flash#xhigh"` | OpenCode `ModelSpec` (`provider/model[#effort]`) used to generate the PR body via the `pr` skill |
| `maxRounds` | `--max-rounds <n>` | `4` | Max Builder ↔ Verifier rounds per ticket |
| `builderMaxIterations` | `--builder-iterations <n>` | `5` | Max Sandcastle iterations per Builder round |
| `concurrency` | `--concurrency <n>` | `3` | Max parallel tickets scheduled across the DAG frontier |
| `verifierIdleTimeoutSeconds` | `--verifier-timeout <sec>` | `1200` | Idle timeout (seconds) for Verifier sessions |
| `builderShellOnly` | `--builder-full-tools` | `true` | Restrict Builder to shell-only tool (`--builder-full-tools` grants full OpenCode tools) |
| `resumeTicket` | `--fresh` | `true` | Preserve existing ticket commits ahead of integration branch (`--fresh` hard-resets) |
| `noPr` | `--no-pr` | `false` | Skip pushing and creating/updating the GitHub PR |
| `skillsDir` | `--skills-dir <path>` | `"~/.agents/skills"` | Host directory mounted read-only into sandboxes for agent skills |

## Usage

Dry run (inspects GitHub task graph and active config without launching agents):
```bash
pnpm run:spec -- --repo /path/to/repo --spec 15 --dry-run
```

Run a **single ticket** first (keeps the PR as Draft so you can inspect prompts, logs, and diff):
```bash
pnpm run:spec -- --repo /path/to/repo --spec 15 --ticket 16
```

Run the **entire spec** in parallel across the dependency frontier:
```bash
pnpm run:spec -- --repo /path/to/repo --spec 15
```

### Additional CLI Flags
- `--repo <path>` — path to target Git repository (default: current directory)
- `--spec <number>` — parent GitHub spec issue number (required)
- `--ticket <number>` — run only a single unblocked sub-issue and stop (optional)
- `--config <path>` — explicit path to a `sandcastle.config.json` file
- `--integration <branch>` — integration branch name (default: `integration/spec-<N>`)
- `--dry-run` — print task graph and exit without running agents
