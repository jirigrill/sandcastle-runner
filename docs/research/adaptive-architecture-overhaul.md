# Research: Adaptive Multi-Mode Architecture for `sandcastle-runner` v2

**Date:** 2026-12-20  
**Scope:** Primary-source technical investigation for redesigning `sandcastle-runner` into an adaptive three-mode harness:
1. **`direct`** — single warm Seatbelt-sandboxed session + deterministic gate (single tickets / small tasks)
2. **`subagents`** — single warm Seatbelt-sandboxed orchestrator session delegating to custom OpenCode subagents (multi-ticket specs with shared context)
3. **`worktrees`** — isolated git worktree DAG with resumable checkpoints (large, interruptible, or parallel multi-ticket specs)

---

## 1. Exact `@ai-hero/sandcastle` & `opencode` Capabilities and Constraints

All facts below are verified directly against installed `@ai-hero/sandcastle@0.19.0` (`/Users/jirigrill/Developer/sandcastle-runner/node_modules/.pnpm/@ai-hero+sandcastle@0.19.0/node_modules/@ai-hero/sandcastle`), `sandcastle-runner/src/*`, `sandcastle-benchmarks/src/*`, and the locally installed `opencode` CLI.

### 1.1 `@ai-hero/sandcastle@0.19.0` Public API & Internals

| Symbol | Source Location | Exact Capability / Constraint |
| :--- | :--- | :--- |
| `opencode(model, options?)` | `dist/index.d.ts:7433-7477`, `dist/chunk-D6BLY4FI.js:1197-1233` | Builds `opencode run --format json --model <model> [--variant …] [--agent …] [--dangerously-skip-permissions] [--session <id> [--fork]] [...extraArgs] -- <prompt>`. Supports `agent` (maps to `--agent`), `config` (serialized to `OPENCODE_CONFIG_CONTENT`, mutually exclusive with `env.OPENCODE_CONFIG_CONTENT` via `assertOneOpenCodeConfig`), `extraArgs`, `env`, `captureSessions` (default `true`), and `sessionStorage`. **Constraint:** Do not use `options.variant` — it emits `--variant`, which the installed `opencode run` rejects; pass `provider/model#variant` directly in `model` (`sandcastle-runner/src/sandbox.ts:87-93`). |
| `run(options)` & `RunResult` | `dist/index.d.ts:7833-7974` | Supports `branchStrategy` (`{ type: "head" }`, `{ type: "merge-to-head" }`, `{ type: "branch", branch, baseBranch? }`), `hooks` (`SandboxHooks`), `output` (`Output.object` / `Output.string`), `resumeSession`, `signal` (`AbortSignal`), `idleTimeoutSeconds` (default `600`), and `completionTimeoutSeconds` (default `60`). Returns `RunResult` with `.resume(prompt, options)` and `.fork(prompt, options)` whenever `sessionStorage` is populated. |
| Session capture, `.resume()`, `.fork()` | `dist/chunk-D6BLY4FI.js:1167-1211` | `opencode()` populates `sessionStorage` via `makeOpenCodeSessionStorage()`. It detects OpenCode v2 (`opencode --version`) and uses `OPENCODE_V2_INTERCHANGE` (`opencode session export <id> --standalone` / `opencode session import <path> --standalone`). Passing `resumeSession` emits `--session <id>`, and `.fork()` adds `--fork`. **Constraint:** `.fork()` isolates the OpenCode session only, not the git branch or sandbox; concurrent forks require distinct branches (`dist/index.d.ts:7952-7955`). |
| `Output.object()` / `Output.string()` | `dist/index.d.ts:7642-7780` | Extracts XML-tagged structured output from agent stdout and validates against any Standard Schema (e.g., Zod). With `maxRetries > 0`, `run()` automatically resumes the failed session to request corrected output. Throws `StructuredOutputError` carrying `sessionId`, `commits`, `branch`, and `preservedWorktreePath`. Requires `maxIterations: 1`. |
| `createWorktree(options)` & `Worktree` | `dist/index.d.ts:8278-8429` | Creates a first-class git worktree (`branchStrategy` restricted to `"branch"` or `"merge-to-head"` — `"head"` is a compile-time error). Exposes `wt.run(WorktreeRunOptions)`, `wt.createSandbox(WorktreeCreateSandboxOptions)`, `wt.close()`, and `[Symbol.asyncDispose]()`. |
| `createSandbox(options)` & `Sandbox` | `dist/index.d.ts:8204-8275` | Creates a reusable sandbox handle (`sandbox.run()`, `sandbox.exec()`, `sandbox.close()`) backed by a worktree. Eliminates repeated Seatbelt private-dir creation and `onSandboxReady` hook overhead across sequential steps in the same worktree. |
| `SandboxHooks` | `dist/index.d.ts:7603-7621` | Supports `host.onWorktreeReady`, `host.onSandboxReady`, and `sandbox.onSandboxReady`. Currently used by `sandcastle-runner/src/sandbox.ts:184-211` to run `opencode auth import --standalone <authExportPath>` inside the sandbox. |
| `seatbelt(options?)` | `dist/sandboxes/seatbelt.d.ts:18-86`, `dist/sandboxes/seatbelt.js:220-380` | Native macOS 14+ `/usr/bin/sandbox-exec` deny-by-default profile (`BindMountSandboxProvider`). Gives read-only access to the host `PATH` toolchain, read/write access to the worktree, writable git dirs, a **private `HOME`** (`sandcastle-seatbelt-*/home`), and a **private `TMPDIR`** (`sandcastle-seatbelt-*/tmp` with a `mktemp` shim). Protects `.git` control files from writes/unlinks and denies container engine sockets (`.docker`, `.colima`, `.orbstack`, etc.). **Constraint:** Every `mounts` entry must satisfy `sandboxPath === hostPath` (`seatbelt.d.ts:32-34`). |

### 1.2 Installed `opencode` CLI Capabilities

Verified directly via `opencode --help` and `opencode run --help`:
- **Non-interactive execution:** `opencode run [flags] [<message...>]` supports:
  - `--model, -m <provider/model#variant>`
  - `--agent <name>` — runs with a specific built-in or custom agent
  - `--session, -s <id>` and `--continue, -c` — continues an existing session
  - `--fork` — forks the session before continuing
  - `--worktree, -w [=name]` — starts a session in a new git worktree
  - `--format <default|json>` — structured newline-delimited JSON event stream
  - `--auto` — auto-approves permissions not explicitly denied
  - `--archived` — keeps scripted/CI sessions out of interactive session lists
  - `--standalone` — runs with a private server instead of the shared background service
- **Custom subagents (`.opencode/agents/*.md` and `opencode.jsonc`):** Per OpenCode official docs (`opencode.ai`), custom agents are defined in either global `~/.config/opencode/agents/<name>.md`, project-level `.opencode/agents/<name>.md`, or inline under `agents` in `opencode.jsonc` / `OPENCODE_CONFIG_CONTENT`:
  - YAML frontmatter supports `description` (read by the primary model to decide delegation), `mode` (`primary` | `subagent` | `all`), `model` (optional per-subagent model override; inherits parent model if omitted), and `permissions` (fine-grained `allow` / `deny` / `ask` rules for `edit`, `shell`, `read`, `task`, `websearch`, `webfetch`).
- **Offline & subagent permission gating (`sandcastle-benchmarks/src/arms.ts:40-49, 124-181`):**
  - Disabling web access uses `OPENCODE_CONFIG_CONTENT: {"permission":{"websearch":"deny","webfetch":"deny"}}`.
  - Disabling subagent delegation in single-agent arms adds `"task": "deny"` to `permission`.
  - Enabling subagents omits `permission.task = "deny"` and writes `.opencode/agents/builder.md` and `.opencode/agents/verifier-N.md` with explicit `mode: subagent` and `model: <model>` pinning.

### 1.3 Direct Answer: Can `@ai-hero/sandcastle` Run a Single Warm Seatbelt-Sandboxed `opencode` Session with Subagents?

**Yes — natively.** `@ai-hero/sandcastle@0.19.0` already supports:
1. Running `opencode(model, { extraArgs: ["--auto", "--standalone", "--archived"], env })` inside `seatbelt({ mounts, machServices })` with `branchStrategy: { type: "head" }` (no worktree creation) or `{ type: "branch", branch }`.
2. Exposing custom subagent definitions inside the Seatbelt sandbox so the single warm OpenCode orchestrator session can invoke `builder` and `verifier-N` subagents via OpenCode's native `task` tool.
3. Continuing that exact same warm session on deterministic-gate failure via `RunResult.resume(feedbackPrompt)` (backed by `opencode session export/import --standalone` and `opencode run --session <id>`), preserving the conversation history and prompt cache prefix.

---

## 2. Primary-Source Architectural Patterns

### 2.1 Anthropic Engineering: *"Building Effective Agents"*

Anthropic's primary architectural guide (*Building Effective Agents*, `anthropic.com`) establishes a clear complexity ladder:

1. **Start with the simplest pattern that works:** An augmented LLM (single agent loop + tools + deterministic verification) outperforms complex multi-agent frameworks on well-scoped tasks because frameworks obscure prompts, add latency, and multiply token overhead. Complexity should only be added when it delivers measurable value.
2. **Routing:** Classify incoming work and direct it to a specialized workflow so that optimizing for one workload (e.g., a 1-ticket bug fix) does not degrade another (e.g., a 10-ticket DAG). Classification can be deterministic (ticket count, dependency graph shape, `--mode` flag) rather than an extra LLM call.
3. **Orchestrator-Workers:** A central orchestrator LLM dynamically analyzes a complex task, delegates subtasks to specialized worker subagents, and synthesizes results. Unlike rigid predefined pipelines, the orchestrator adapts decomposition and context sharing to what it discovers in the codebase.
4. **Evaluator-Optimizer:** One agent generates/modifies output and a separate agent evaluates it against explicit criteria, feeding targeted defects back in a bounded loop. Works best when clear evaluation criteria exist (spec acceptance criteria + failing tests/diffs) and feedback measurably improves output.

### 2.2 Anthropic Engineering: *"How We Built Our Multi-Agent Research System"* (June 2025)

Anthropic's primary engineering report on multi-agent economics (`anthropic.com`) quantifies the token cost of scaling agent topology:
- **Single-agent loops** consume roughly **~4×** the tokens of a standard chat interaction.
- **Multi-agent systems** (orchestrator + parallel subagents) consume roughly **~15×** the tokens of a standard chat interaction.
- **When multi-agent pays off:** Subagents act as **context compressors** — each explores a slice of a broad problem in its own isolated context window and returns only distilled findings to the orchestrator. Multi-agent architectures are economically justified only when breadth, context isolation, or independent verification yields quality gains that outweigh the ~3–4× token premium over a single agent.

### 2.3 Mapping Primary Patterns to `sandcastle-runner` v2 Modes

| Mode | Primary Pattern(s) | Intended Workload | Execution Topology |
| :--- | :--- | :--- | :--- |
| **`direct`** | Augmented Single Agent + Deterministic Gate (+ optional `.resume()` fix loop) | Single standalone ticket or simple 1-ticket spec | 1 `seatbelt()` sandbox, 1 warm `opencode` session (`permission.task: "deny"`), host deterministic gate (`verifyCommand`). On failure, `result.resume(gateFeedback)` in the same session. |
| **`subagents`** | Warm Orchestrator-Workers + Evaluator-Optimizer | Multi-ticket specs (e.g., 2–5 tickets) or single tickets requiring independent multi-model review | 1 `seatbelt()` sandbox, 1 warm `opencode` orchestrator session with custom `builder` and read-only `verifier-N` subagents (model-pinned). Host deterministic gate runs after orchestrator completes; on failure, `result.resume(gateFeedback)`. |
| **`worktrees`** | Isolated DAG Pipeline + Evaluator-Optimizer (existing v1 engine) | Large specs (>5 tickets), parallel independent branches, or long-running interruptible runs needing per-ticket git checkpoints & resume | Per-ticket `createWorktree()` + `seatbelt()` + `runConsensusReview()` + integration branch merge, with per-ticket state persistence. |

---

## 3. Concrete Trade-Offs & Failure Modes

### 3.1 Prompt Caching & Multi-Session Token Economics

Primary pricing and mechanics from **Anthropic** (`claude.com` / `anthropic.com`), **OpenAI** (`openai.com`), and **DeepSeek** (`deepseek.com`) explain why cold-start multi-session pipelines are drastically more expensive than warm sessions:

| Provider | Caching Mechanism | Cache Read Discount | Cache Write Overhead | Prefix / TTL Constraints |
| :--- | :--- | :--- | :--- | :--- |
| **Anthropic** | Explicit `cache_control` or automatic multi-turn caching | **90% discount** (`0.1×` base input; up to 97.5% on select models) | `1.25×` base input (5-min TTL) or `2.0×` (1-hr TTL) | Byte-for-byte prefix match (tools → system → messages). Break-even after **1 reuse** (`1.25 + 0.1 = 1.35×` vs `2.0×`). **TTL trap:** 5-min clock starts at request *start*, so long tool chains can expire the cache mid-turn. |
| **OpenAI** | Automatic on prompts ≥1,024 tokens | **50%+ discount** on cached input tokens | No write surcharge | Exact byte-for-byte prefix match from token 0. |
| **DeepSeek** | Automatic *Context Caching on Disk* | **~90–98% discount** (e.g., `$0.003` hit vs `$0.15` miss off-peak on `deepseek-flash`; `$0.022` vs `$0.66` on `deepseek-v4-pro`) | No write or storage fee | Exact prefix match from token 0; billed via `prompt_cache_hit_tokens` vs `prompt_cache_miss_tokens`. |

**Why current `sandcastle-runner` v1 multiplies cost:**
- In v1 (`src/ticket-pipeline.ts` + `src/verifier.ts`), every builder round, every verifier in Phase 1, every debate round in Phase 2, and every synthesis round in Phase 3 spawns a **brand-new cold `opencode` session** with a different prompt prefix.
- Every cold session re-reads the repository from scratch, paying full cache-miss / cache-write rates on codebase exploration tokens and re-paying output tokens to reconstruct mental models that a warm session already holds.
- **Warm-session advantage (`direct` & `subagents`):** A single session (and `result.resume()` on gate failure) preserves the growing message prefix, hitting 50–98% cache discounts across turns.
- **Subagent cache caveat:** Spawning a subagent with a *different* model or system prompt starts a fresh prefix for that subagent (zero cross-model cache sharing). Keep subagent system prompts static and avoid dynamic timestamps/IDs before static instructions so multi-turn subagent tool loops still hit their own cache.

### 3.2 Self-Review Blind Spots vs. Independent Verifier Subagents

- **Failure mode of pure `direct` mode:** A single agent asked to self-review in the same context window suffers from **anchoring/confirmation bias** — it rationalizes its own assumptions and misses spec ambiguities or subtle edge cases.
- **Mitigation in `subagents` mode:** Define read-only verifier subagents (`verifier-1`, `verifier-2`, …) with:
  1. **Fresh isolated context** (no builder chain-of-thought anchoring).
  2. **Explicit cross-model pinning** (`model: <verifierModel>` in agent definition).
  3. **Hard read-only permissions** (`edit: deny` in agent YAML/config, and optionally restricted `shell` or read-only inspection) so verifiers cannot silently mutate code while reviewing.
- **Mitigation in `direct` mode:** Rely on **deterministic external verification** (host-executed `verifyCommand` + `git status` + commit check) rather than trusting the agent's self-reported test pass, and route to `subagents` when `--verifiers` specifies independent review models or when the spec has multiple tickets.

### 3.3 Seatbelt Sandbox & Git Cleanliness for `.opencode/agents/`

Inspecting `seatbelt.js:281-377` and `arms.ts:124-181` reveals a subtle failure mode if custom subagents are written naively into `<worktree>/.opencode/agents/`:
1. **Dirty working tree / patch pollution:** Writing `.opencode/agents/*.md` into the repo worktree causes `git status --porcelain` (checked by `runDeterministicGates()` in `src/ticket-pipeline.ts:85-88`) to fail, or causes the agent to accidentally `git add -A` and commit harness agent definitions into the user's PR/patch!
2. **Private `HOME` in `seatbelt()`:** `@ai-hero/sandcastle`'s `seatbelt()` creates an ephemeral private `HOME` (`sandcastle-seatbelt-*/home`), so host `~/.config/opencode/agents/` is **not** visible inside the sandbox.
3. **Clean solutions (in order of preference):**
   - **Option A (Preferred — zero filesystem footprint):** Pass custom subagent definitions inline via `opencode(model, { config: { permission, agents } })` (serialized into `OPENCODE_CONFIG_CONTENT`), which OpenCode deep-merges over project config without creating any files in the worktree. *(Verify against installed OpenCode v2 config schema in a quick smoke test before relying on inline `agents`.)*
   - **Option B (Mount + `onSandboxReady` copy into private `$HOME`):** Write generated `*.md` agent files to a host temp directory (`mkdtempSync`), mount it `readonly: true` in `seatbelt({ mounts })` (satisfying `sandboxPath === hostPath`), and copy them to `"$HOME/.config/opencode/agents/"` in `sandbox.onSandboxReady` — identical to how `sandcastle-runner/src/sandbox.ts:184-211` already injects `auth-export.json`. Zero files ever touch the repo worktree.
   - **Option C (Fallback):** If project-local `.opencode/agents/` is ever used, add `.opencode/agents/` to `.git/info/exclude` (never `.gitignore`) and remove it on cleanup.

### 3.4 Mode-Specific Failure Modes

| Mode | Key Failure Mode | Mitigation |
| :--- | :--- | :--- |
| `direct` | Context exhaustion or missed edge cases on multi-ticket specs; unverified self-approval. | Restrict auto-routing to 1-ticket tasks without `--verifiers` (or explicit `--mode direct`). Enforce host-side deterministic gate (`verifyCommand`) + bounded `result.resume()` fix loop (e.g., max 2–3 resumes). |
| `subagents` | Orchestrator ignores subagents and edits everything itself, or spawns unbounded subagent loops (15×+ token blowup); 5-min prompt cache TTL expires during long subagent calls. | Explicitly cap review rounds in orchestrator prompt (e.g., max 2–3 rounds), set `idleTimeoutSeconds`, and optionally restrict orchestrator's own `edit` permission if strict delegation is desired. Track token usage per session via OpenCode SQLite / JSON stream. |
| `worktrees` | Cold-start cost explosion on small specs; merge conflicts across parallel branches. | Only auto-route to `worktrees` for large DAGs (e.g., >5 tickets or explicit `--mode worktrees` / `--parallel`). Reuse `wt.createSandbox()` within a ticket's builder + fix rounds instead of recreating the sandbox per round, and use `result.resume()` for fix rounds inside the same ticket worktree! |

---

## 4. Actionable Design Implications for `sandcastle-runner` v2

1. **Add deterministic mode routing (`--mode auto|direct|subagents|worktrees`):**
   - `auto` heuristic (deterministic, zero extra LLM calls):
     - **1 ticket & no independent verifiers** (or `--no-review`) → `direct`
     - **1–5 tickets** (or 1 ticket with `--verifiers`) → `subagents`
     - **>5 tickets** or explicit `--resume` / `--parallel` DAG requirements → `worktrees`
   - Keep `--mode` explicitly overridable for benchmarking and user control.

2. **Use `RunResult.resume()` for deterministic-gate fix rounds across ALL modes:**
   - Currently `ticket-pipeline.ts` starts a fresh `wt.run()` cold session on every fix round. Switching fix rounds to `lastResult.resume(buildFeedbackBlock(round, feedback))` (already supported by `@ai-hero/sandcastle@0.19.0` for `opencode()`) preserves warm context and prompt cache hits while keeping the host deterministic gate (`runDeterministicGates()`) strictly outside the sandbox.

3. **Reuse `Sandbox` handles (`createSandbox()` / `wt.createSandbox()`) where multiple commands run in the same worktree:**
   - Avoids repeated Seatbelt private directory setup and `opencode auth import --standalone` hook execution between sequential steps.

4. **Inject subagent definitions cleanly into private `$HOME/.config/opencode/agents/` (or `OPENCODE_CONFIG_CONTENT`):**
   - Never write temporary `.opencode/agents/*.md` files into the tracked repo worktree. Follow the exact readonly-mount + `sandbox.onSandboxReady` pattern already proven in `sandcastle-runner/src/sandbox.ts:135-211`.
   - Pin `builder` to `--builder` model and `verifier-1..N` to `--verifiers` models with read-only permissions (`edit: deny`).

5. **Align `opencode()` flags for headless isolation:**
   - Pass `extraArgs: ["--auto", "--standalone", "--archived"]` in `createAgent()` (`sandcastle-runner/src/sandbox.ts:90`) so scripted runs do not contend on a shared background OpenCode daemon or pollute interactive session history, while keeping `XDG_DATA_HOME` isolation intact for SQLite telemetry.

6. **Instrument cache-hit & token economics per mode:**
   - Capture `IterationResult.usage` / OpenCode SQLite token columns (`cache_read`, `cache_write`, `input`, `output`) in `run-summary.ts` so `sandcastle-benchmarks` can directly validate whether `direct` and `subagents` beat `worktrees` on cost/latency without sacrificing pass rate.

---

## Primary Sources Cited

1. `@ai-hero/sandcastle@0.19.0` TypeScript definitions & compiled runtime:
   - `dist/index.d.ts` (`OpenCodeOptions`, `RunOptions`, `RunResult`, `Output`, `SandboxHooks`, `Sandbox`, `Worktree`, `createWorktree`, `BranchStrategy`)
   - `dist/chunk-D6BLY4FI.js` (`opencode`, `buildOpenCodePrintCommand`, `OPENCODE_V2_INTERCHANGE`, `makeOpenCodeSessionStorage`)
   - `dist/sandboxes/seatbelt.d.ts` & `dist/sandboxes/seatbelt.js` (`seatbelt`, `buildSeatbeltPolicy`, `makePrivateDirs`)
2. `sandcastle-runner` source code:
   - `src/sandbox.ts`, `src/ticket-pipeline.ts`, `src/verifier.ts`
3. `sandcastle-benchmarks` source code:
   - `src/arms.ts`, `src/sandbox-exec.ts`
4. Local `opencode` CLI (`opencode --help`, `opencode run --help`) & OpenCode official documentation (`https://opencode.ai` — custom agents, permissions, `opencode run`).
5. Anthropic Engineering, *"Building Effective Agents"* (`https://www.anthropic.com/engineering/building-effective-agents` — Augmented LLM, Routing, Orchestrator-Workers, Evaluator-Optimizer).
6. Anthropic Engineering, *"How We Built Our Multi-Agent Research System"* (June 13, 2025, `https://www.anthropic.com/engineering/multi-agent-research-system` — 4× single-agent vs 15× multi-agent token multipliers, subagents as context compressors).
7. Prompt Caching primary documentation:
   - Anthropic Prompt Caching (`claude.com` / `anthropic.com` — 1.25×/2.0× write, 0.1× read, 5-min/1-hr TTL, exact prefix matching)
   - OpenAI Prompt Caching (`openai.com` — automatic ≥1,024-token exact prefix, ≥50% discount)
   - DeepSeek Context Caching on Disk (`deepseek.com` — zero write fee, cache-hit vs cache-miss metering)
