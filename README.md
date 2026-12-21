# sandcastle-runner

Thin TypeScript AFK wrapper built on [`@ai-hero/sandcastle`](https://github.com/mattpocock/sandcastle) that executes a GitHub Spec, standalone issue, or offline local Spec JSON task graph sequentially using a unified **Build → Verify → Finalize** loop in OpenCode inside macOS Seatbelt sandboxes.

> **Current limitation:** `sandcastle-runner` currently supports **OpenCode models only** (via the `opencode` CLI) and requires **macOS** (Seatbelt sandbox).

## How the Pipeline Works

```mermaid
flowchart TD
    Start["Load GitHub Spec, Issue, or --spec-file JSON"] --> Prep["Prepare integration/spec-N from baseBranch"]
    Prep --> Build["Build Phase: warm Builder session across tickets 1..N"]
    Build --> Gate{"Host DeterministicGate: clean git, HEAD ahead, verifyCommand"}
    Gate -->|Fail, retries left| Build
    Gate -->|Exhausted| Fail["Emit run-summary.json and exit 1"]
    Gate -->|Pass| NextTicket{"More tickets?"}
    NextTicket -->|Yes| Build
    NextTicket -->|No| Verify["Verify Phase: cold read-only Verifier on baseSha..HEAD"]
    Verify -->|Issues found, rounds left| Fix["Warm-resume Builder with issues and DeterministicGate"]
    Fix --> Verify
    Verify -->|Exhausted| Fail
    Verify -->|Approved, 0 issues| FinalVerify["Finalize Phase: host verifyCommand and optional test:e2e"]
    FinalVerify --> PR["If PR enabled: push branch, generate PR body, open/update PR"]
    PR --> Summary["Emit .sandcastle/logs/run-summary.json and exit 0"]
```

## How macOS Seatbelt Is Used

When `sandcastle-runner` runs OpenCode unattended (`--auto`), every AI agent session (Builder, Verifier, and PR body generator) executes inside a **macOS Seatbelt sandbox**. Seatbelt acts as an OS-level cage: the agent can read and write inside your target repository (plus explicit auth, skills, and cache mounts), while macOS blocks it from touching anything else on your machine (other repos, `~/.ssh`, personal files). The outer `sandcastle-runner` orchestrator stays on the host to manage git branches, run verification gates, push commits, and open the GitHub PR.

```mermaid
flowchart LR
    subgraph Host["Your Mac (Host)"]
        Runner["sandcastle-runner: git, DeterministicGate, gh PR"]
        Blocked["Blocked: ~/.ssh, other repos, personal files"]
    end

    subgraph Sandbox["macOS Seatbelt Sandbox"]
        Agent["OpenCode Agents: Builder, Verifier, PR Body"]
    end

    Repo["Target Repository"]
    Mounts["Mounted Paths: auth RO, skills RO, Playwright cache RO, XDG and pnpm locks RW"]

    Runner -->|launches| Sandbox
    Agent <-->|read and write| Repo
    Agent <-->|scoped access| Mounts
    Sandbox -.->|denied by macOS| Blocked
```

## Quick Setup

Paste this into your coding agent (OpenCode, Claude Code, Codex, Cursor, Antigravity, etc.):

```text
Follow the setup instructions at https://github.com/jirigrill/sandcastle-runner/blob/main/SETUP_PROMPT.md to install and configure sandcastle-runner for this repository.
```

## Manual Installation & Prerequisites

- **OS:** macOS (Seatbelt sandbox)
- **Runtime:** Node.js 22+ & `pnpm`
- **CLIs:** Authenticated `opencode` CLI (`opencode models` lists available models). The `gh` CLI is only required for GitHub `--spec` / `--issue` runs; offline `--spec-file` runs make zero `gh` calls and require no GitHub remote or credentials.
- **Global agent skills:** `tdd`, `codebase-design`, `code-review`, and `pr` installed under `skillsDir` (default `~/.agents/skills`):
  ```bash
  npx skills add mattpocock/skills --skill tdd --skill codebase-design --skill code-review --skill pr
  ```
- **Target repo:**
  - `.sandcastle/.gitignore` ignoring runtime artifacts (`logs/`, `.env`)
  - A fast, zero-network verification command (default `pnpm verify`, configurable via `verifyCommand` / `--verify-command <cmd>`)
  - *(Optional)* If using Playwright E2E (`pnpm test:e2e`), pre-cache browsers on host via `npx playwright install chromium`
  - *(Optional)* Set `XDG_DATA_HOME` on the host to mount it read-write and forward isolated OpenCode session/cost data (`opencode.db`) into sandboxes

Install and verify:
```bash
pnpm install
pnpm verify
```

## Configuration (`sandcastle.config.json`)

All 11 user-adjustable parameters live in [`sandcastle.config.json`](./sandcastle.config.json). You can place a `sandcastle.config.json` in your target repository root (with only the fields you want to override) or pass `--config <path>`.

**Precedence (highest wins):**
1. CLI flags
2. `--config <path>` (if passed) or `<target-repo>/sandcastle.config.json`
3. `<sandcastle-runner>/sandcastle.config.json`
4. Built-in defaults (`src/config.ts`)

| Key (`sandcastle.config.json`) | CLI Override | Default | Description |
| --- | --- | --- | --- |
| `baseBranch` | `--base-branch <branch>` | `"main"` | Base branch used to create/compare `integration/spec-<N>` |
| `builderModel` | `--builder <ModelSpec>` | `"opencode-go/deepseek-v4.1-flash#high"` | OpenCode `ModelSpec` (`provider/model[#effort]`) for Builder |
| `verifierModel` | `--verifier <ModelSpec>` | `"opencode-go/qwen3.8-flash#xhigh"` | OpenCode `ModelSpec` for post-integration Verifier and PR body |
| `verifierMode` | `--verifier-mode <auto\|single\|parallel>` | `"auto"` | Adaptive Verifier mode: `"auto"` (parallel `correctness` + `quality` lenses for multi-ticket or >1,000-line diffs, else `"single"`), `"single"`, or `"parallel"` |
| `verifyCommand` | `--verify-command <cmd>` | `"pnpm verify"` | Shell command run via `sh -lc` in `DeterministicGate` and Finalize |
| `maxVerifyRounds` | — | `3` | Max cold Verifier ↔ warm Builder fix rounds |
| `maxGateRetries` | — | `3` | Max warm Builder retries per `DeterministicGate` failure |
| `idleTimeoutSeconds` | — | `1200` | Idle timeout (seconds) for Builder and Verifier sessions |
| `allowWeb` | — | `true` | Allow `websearch` and `webfetch` in Builder and Verifier sessions |
| `builderShellOnly` | — | `true` | Restrict Builder to `shell` (+ web tools when `allowWeb: true`), denying `edit`/`task` |
| `skillsDir` | — | `"~/.agents/skills"` | Host directory mounted read-only into sandboxes for agent skills |

## CLI Flags

- `--repo <path>` — target Git repository path (default: current directory)
- `--spec <N>` | `--issue <N>` | `--spec-file <path>` — target Spec/issue (mutually exclusive; one is required; `--spec-file` implies `--no-pr` and skips all `gh` calls)
- `--ticket <N>` — run only a single ticket from the Spec and leave any PR as Draft
- `--builder <ModelSpec>` — override `builderModel`
- `--verifier <ModelSpec>` — override `verifierModel`
- `--verifier-mode <auto|single|parallel>` — override `verifierMode`
- `--verify-command <cmd>` — override `verifyCommand`
- `--base-branch <branch>` — override `baseBranch`
- `--no-pr` — skip pushing and creating/updating the GitHub PR
- `--dry-run` — print the resolved plan and ticket list without launching agents
- `--fresh` — hard-reset `integration/spec-<N>` to `baseBranch` (and push with `--force-with-lease`)
- `--config <path>` — explicit path to a `sandcastle.config.json` file

## Usage

Dry run (inspects GitHub or local task graph and active config without launching agents):
```bash
pnpm run:spec -- --repo /path/to/repo --spec 30 --dry-run
```

Run a standalone GitHub issue:
```bash
pnpm run:spec -- --repo /path/to/repo --issue 42
```

Run completely offline from a local Spec JSON file (implies `--no-pr`, skips all `gh` calls):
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

Run a **single ticket** first (keeps PR as Draft):
```bash
pnpm run:spec -- --repo /path/to/repo --spec 30 --ticket 31
```

Run the **entire spec** sequentially with a custom verification command:
```bash
pnpm run:spec -- --repo /path/to/repo --spec 30 --verify-command "npm test"
```

## Run Telemetry & Isolated OpenCode Data

- Every non-dry-run Spec execution writes `.sandcastle/logs/run-summary.json` (formatted JSON), including on failure. It records `spec`, the active `config` snapshot (`builderModel`, `verifierModel`, `verifierMode`, `verifyCommand`, `allowWeb`, `maxVerifyRounds`, `maxGateRetries`), `status`, `durationMs`, `error`, `prUrl`, per-`Ticket` status (`completed` / `failed` / `skipped`) and `gateRetries`, and `verifyPhase` (`rounds`, `approved`, `blockingIssuesRemaining`, `mode`, `lenses`).
- When `XDG_DATA_HOME` is set on the host, the directory is created if needed, mounted read-write into the Seatbelt sandbox, and forwarded as `XDG_DATA_HOME` alongside `XDG_CACHE_HOME`, `npm_config_store_dir`, and `npm_config_cache` inside it. When unset, no extra mount or env var is added.
