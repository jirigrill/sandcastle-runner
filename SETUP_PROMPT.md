# Agent Setup Prompt

Copy and paste the prompt below into any coding agent (OpenCode, Claude Code, Codex, Cursor, Antigravity, etc.) to install and configure `sandcastle-runner` for your target repository.

> **Current limitation:** `sandcastle-runner` currently supports **OpenCode models only** (via the `opencode` CLI) and runs inside **macOS Seatbelt sandboxes**.

---

```markdown
Set up `sandcastle-runner` so I can run GitHub Spec + sub-issue pipelines (or offline local Spec JSON files) against my target repository.

Current limitation to respect: `sandcastle-runner` currently only supports models available through the `opencode` CLI (`opencode models`) and requires macOS (Seatbelt sandbox).

Follow these steps and ask me whenever a choice is needed:

1. **Check host prerequisites**
   - Verify macOS, Node.js 22+, `pnpm`, and `opencode --version`.
   - Check `gh auth status` only if I plan to use GitHub `--spec` or `--issue` runs; offline `--spec-file` runs make no `gh` calls and do not require a GitHub remote or credentials.
   - Check that the 4 required global skills exist under `~/.agents/skills` (`tdd/SKILL.md`, `codebase-design/SKILL.md`, `code-review/SKILL.md`, `pr/SKILL.md`). If any are missing, tell me to install them (`npx skills add mattpocock/skills --skill tdd --skill codebase-design --skill code-review --skill pr`) or ask for my custom `skillsDir`.
   - If any prerequisite is missing or unauthenticated, tell me the exact command to fix it and pause until ready.

2. **Install `sandcastle-runner`**
   - Clone or locate `sandcastle-runner` locally and run `pnpm install` and `pnpm verify`.

3. **Discover available OpenCode models**
   - Run `opencode models` to list models I actually have access to in my OpenCode account.
   - Recommend and ask me to confirm:
     - 1 **Builder** model (`builderModel`, e.g. `provider/model#effort`; runs in shell-only mode by default)
     - 1 **Verifier** model (`verifierModel`, cross-family model used for post-integration review and PR body generation)

4. **Configure target repository**
   - Ask me for the path to my target Git repository (and its default base branch if not `main`).
   - Check that the target repository has:
     - `.sandcastle/.gitignore` ignoring `logs/` and `.env` (create it if missing).
     - A fast, zero-network verification command (used in `DeterministicGate` after each ticket/fix and for final host verification). Default is `pnpm verify`; ask me for my repository's command (e.g. `npm test`, `pytest -q`, `go test ./...`, `cargo test`) and configure it as `verifyCommand`.
     - Optional: if the repo has a `test:e2e` script using Playwright, check that Chromium is cached (`~/Library/Caches/ms-playwright`) or tell me to run `npx playwright install chromium`.
   - Ask whether Builder and Verifier sessions should allow web access (`allowWeb`, default `true`; set `allowWeb: false` in `sandcastle.config.json` for strict offline or reproducible runs).
   - Create a `sandcastle.config.json` in the target repository (based on `sandcastle-runner/sandcastle.config.json`) with any overrides from the 11 supported keys: `baseBranch`, `builderModel`, `verifierModel`, `verifierMode`, `verifyCommand`, `maxVerifyRounds`, `maxGateRetries`, `idleTimeoutSeconds`, `allowWeb`, `builderShellOnly`, and `skillsDir`.

5. **Install the runner skill into my harness (optional, recommended)**
   - Offer to symlink `<path-to-sandcastle-runner>/skills/sandcastle-runner` into my coding agent's global skills directory (for example `~/.config/opencode/skills/sandcastle-runner`, `~/.gemini/config/skills/sandcastle-runner`, or `~/.claude/skills/sandcastle-runner`) so I can invoke `/sandcastle-runner <issue-url>` from any workspace.
   - Do **not** place it in `~/.agents/skills/` (that directory is mounted into Sandcastle sandboxes for Builder/Verifier agents).

6. **Smoke-test with `--dry-run`**
   - Ask me for an existing GitHub Spec/issue number in the target repo, or for a local offline Spec JSON file (`specNumber`, `specTitle`, `specBody`, and optional `tickets` with `number`/`title`/`body`/`blockedBy`).
   - Run one of:
     - `pnpm --dir <path-to-sandcastle-runner> run:spec -- --repo <path-to-target-repo> --spec <issue-number> --dry-run`
     - `pnpm --dir <path-to-sandcastle-runner> run:spec -- --repo <path-to-target-repo> --issue <issue-number> --dry-run`
     - `pnpm --dir <path-to-sandcastle-runner> run:spec -- --repo <path-to-target-repo> --spec-file <path-to-spec.json> --dry-run`
   - Confirm the target branch (`integration/spec-<N>`), selected OpenCode models, active `verifyCommand`, and topo-sorted ticket list print cleanly with zero errors. Note that non-dry-run runs emit `.sandcastle/logs/run-summary.json`.
```
