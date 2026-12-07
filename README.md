# sandcastle-runner

Reusable TypeScript orchestrator built on [`@ai-hero/sandcastle`](https://github.com/mattpocock/sandcastle) that implements a GitHub Spec + sub-issue task graph in parallel using an iterative **Builder ↔ Verifier** loop in OpenCode inside macOS Seatbelt sandboxes.

## Defaults
- **Builder:** `opencode-go/deepseek-v4.1-flash`
- **Verifier:** `opencode-go/glm-5.3-flash`
- **Sandbox:** macOS `seatbelt()` (mounts `~/.local/share/opencode/auth.json` and `~/.agents/skills` read-only at runtime; allows Chromium Mach services for Playwright)

## Prerequisites
- Node.js 22+ & `pnpm`
- Authenticated `gh` CLI and `opencode` CLI on your host machine
- Target repo with a `.sandcastle/.gitignore` ignoring runtime artifacts (`logs/`, `worktrees/`, `.env`)

## Usage

Dry run (inspects GitHub task graph without launching agents):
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

### Flags
- `--repo <path>` — path to target Git repository (default: current directory)
- `--spec <number>` — parent GitHub spec issue number (required)
- `--ticket <number>` — run only a single unblocked sub-issue and stop (optional)
- `--integration <branch>` — integration branch name (default: `integration/spec-<N>`)
- `--builder <model>` — OpenCode model ID for Builder (default: `opencode-go/deepseek-v4.1-flash`)
- `--verifier <model>` — OpenCode model ID for Verifier (default: `opencode-go/glm-5.3-flash`)
- `--max-rounds <n>` — max Builder↔Verifier rounds per ticket (default: `4`)
- `--builder-iterations <n>` — max Sandcastle iterations per Builder round (default: `5`)
- `--concurrency <n>` — max parallel tickets (default: `3`)
- `--dry-run` — print task graph and exit without running agents
