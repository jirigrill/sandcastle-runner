# Research: AFK Sandboxing & Runner Foundations for `sandcastle-runner` v2

**Date:** 2026-12-20  
**Scope:** Primary-source technical comparison of four AFK sandboxing and OpenCode execution foundations for redesigning `sandcastle-runner` (currently 5,084 LOC across `src/*.ts`) into a thin, maintainable ~600–1,200 LOC wrapper around OpenCode on macOS.

---

## 1. Environment & Primary Sources Verified

All claims below are verified directly against:
- **Installed `@ai-hero/sandcastle@0.19.0`:** `node_modules/@ai-hero/sandcastle/dist/` (`index.js`, `index.d.ts`, `sandboxes/seatbelt.js`, `sandboxes/seatbelt.d.ts`, `SandboxProvider-CwRLxIXZ.d.ts`, `chunk-D6BLY4FI.js`, `chunk-V42XKG4R.js`, `chunk-XQYORRHE.js`, `chunk-4BB7DNPW.js`, `chunk-PRJDT5OT.js`)
- **Local `opencode` CLI:** `opencode v2.6.6` (`opencode --help`, `opencode run --help`, `opencode auth --help`, `opencode session --help`, `opencode debug paths`)
- **Local macOS host:** macOS 26.7.3 (`Build 25G342`), `/usr/bin/sandbox-exec` (`man sandbox-exec`), Docker 29.10.2 (`docker --version`); `srt` and Apple `container` CLI not installed locally
- **Current codebase:** `src/sandbox.ts`, `src/subagent-definitions.ts`, `src/config.ts`, `prompts/*.md`
- **Official documentation:** OpenCode CLI & SDK docs (`opencode.ai`), Anthropic `sandbox-runtime` (`github.com/anthropics/sandbox-runtime`), Apple `container` (`github.com/apple/container`)

---

## 2. Candidate Deep Dives

### Candidate 1: Keep `@ai-hero/sandcastle@0.19.0` — Minimal Subset

Instead of using `sandcastle`'s worktree DAGs, `promptFile`/`promptArgs` templating, or multi-iteration completion-signal loops, use only **4 public symbols**: `run`, `opencode`, `seatbelt`, and `Output` (or `createSandbox` when a branch-isolated worktree is explicitly desired).

#### 2.1 Seatbelt Profile & Isolation Internals (`dist/sandboxes/seatbelt.js`, 610 LOC)

`seatbelt()` builds a **deny-by-default** macOS `/usr/bin/sandbox-exec` profile (`dist/sandboxes/seatbelt.js:126-300`):
- **Default policy:** `(version 1)` + `(deny default)` (`seatbelt.js:126-127`). Only explicitly listed `readableRoots`, `writableRoots`, system sysctls, devices (`/dev/null`, `/dev/zero`, `/dev/tty`, `/dev/ptmx`, `/dev/random`, `/dev/urandom`, `/dev/fd`), and minimal Mach services (`opendirectoryd`, `trustd`, `SecurityServer`, `networkd`, `DNSConfiguration`, `configd`, etc.) are allowed (`seatbelt.js:129-227`).
- **Private `HOME` & `TMPDIR`:** Creates a temporary `sandcastle-seatbelt-*` directory containing `home/`, `tmp/`, and `bin/` (`seatbelt.js:354-366`), sets `HOME`, `TMPDIR`, `CLAUDE_CODE_TMPDIR`, and `xcrun_db` to the private dirs (`seatbelt.js:414-431`), and removes them on `close()` and process exit/SIGINT/SIGTERM (`chunk-V42XKG4R.js:45-51`). Because host `$HOME` is never in `readableRoots`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/Library/Keychains`, `~/.gitconfig`, and host `~/.local/share/opencode/opencode.db` are **unreadable and unwritable** by default.
- **Subtle macOS ergonomics handled out of the box:**
  - **`mktemp` shim (`seatbelt.js:318-348`):** Apple's `/usr/bin/mktemp` ignores `TMPDIR` and writes to the host per-user `/var/folders/.../T` dir (which the sandbox denies). Sandcastle prepends a private `bin/mktemp` wrapper on `PATH` that injects `-p "$TMPDIR"`.
  - **`xcrun_db` (`seatbelt.js:419-422`):** `/usr/bin/git` invokes `xcrun`, which errors on every call if its cache DB in the host per-user temp dir is unwritable.
  - **Host `PATH` toolchain resolution (`chunk-V42XKG4R.js:116-140`):** Walks `process.env.PATH`, resolves symlinks (Homebrew/nvm/pnpm shims) up to their `node_modules` package install roots, and **refuses** `isHomeOrAncestor(path, hostHome)` and git repo roots so host `$HOME` is never leaked.
- **Escape & tamper mitigations:**
  - **Container engines blocked (`seatbelt.js:64-83, 286-288`):** Explicitly denies reads, writes, network, and exec on `.docker`, `.colima`, `.orbstack`, `.lima`, `.rd`, Podman machine dirs, `/private/var/run/docker.sock`, and `/private/var/run/com.docker.vmnetd.sock`.
  - **XPC & `fcntl` write-through bypasses blocked (`seatbelt.js:289, 297`):** `(deny mach-lookup (xpc-service-name-prefix ""))` and `(deny system-fcntl (fcntl-command 80 110))` (`F_MAKECOMPRESSED`, `F_TRANSFEREXTENTS`).
  - **`.git` control-file protection + directory-anchor anti-rename (`chunk-XQYORRHE.js:2520-2640`, `seatbelt.js:290-295`):** Marks `.git/config`, `.git/hooks`, `.git/info`, and linked-worktree `commondir`/`gitdir` read-only, and denies `file-write-unlink` on ancestor directories so the agent cannot `mv` a directory aside to plant a malicious git hook that executes on the host.
  - **Orphan-process watchdog (`seatbelt.js:483-510`):** Spawns `sandbox-exec` with `detached: true` and attaches a detached host watchdog (`read -r reply || kill -9 -- "-$1"`) that `SIGKILL`s the entire process group if the parent Node process dies unexpectedly.
- **Security gaps in `seatbelt()`:**
  - **Network:** Coarse-grained only — `"host"` (default, full internet + host `localhost`) or `"none"` (no IP traffic at all) (`seatbelt.js:103-109, 396-405`). No domain allowlisting.
  - **In-repo `.env` files:** Because the repo checkout is in `writableRoots`, any `.env` file present inside the target working directory is readable and writable in `branchStrategy: { type: "head" }` mode. (Linked worktrees created by `git worktree add` do not copy untracked `.env` files, which incidentally avoids this.)
  - **Cannot call `seatbelt()` standalone cleanly:** At runtime `seatbelt()` returns `{ tag: "bind-mount", create }` (`chunk-4BB7DNPW.js:6-12`), but `.create` is intentionally omitted from the public `BindMountSandboxProvider` TypeScript type (`SandboxProvider-CwRLxIXZ.d.ts:175-186`) and `protectGitControlFiles()` lives in `run()`/`createSandbox()` (`chunk-XQYORRHE.js:2613`), not inside `seatbelt.js`.

#### 2.2 OpenCode Spawning, Resume, Structured Output & Known Friction

- **Command construction (`dist/chunk-D6BLY4FI.js:1197-1211`):**
  ```
  [export OPENCODE_CONFIG_CONTENT=...; ]opencode run --format json --model <model> [--variant ...] [--agent ...] [--dangerously-skip-permissions] [--session <id> [--fork]] [...extraArgs] -- <prompt>
  ```
- **Warm session resume (`dist/chunk-D6BLY4FI.js:1167-1195`):** Detects OpenCode v2 via `opencode --version` and transfers sessions between host (`~/.local/share/opencode/sandcastle-sessions/<id>.json`) and sandbox using `opencode session export <id> --standalone` and `opencode session import <path> --standalone`, then passes `--session <id>` (and `--fork` for `.fork()`).
- **Structured output (`dist/index.js:884-965`):** `Output.object({ tag, schema, maxRetries })` extracts the last `<tag>...</tag>` block from stdout, strips markdown fences, JSON-parses, and validates via Standard Schema (Zod). When `maxRetries > 0`, `run()` automatically resumes the session to request valid output. Requires `maxIterations: 1` (`index.js:1198-1203`).
- **Token metering gap (`dist/chunk-D6BLY4FI.js:1138-1140`, `dist/index.js:592-605`):** `parseOpenCodeStreamLine()` extracts `sessionID` (`step_start`), `text`, `tool_use`, `error`, and **only** `contextWindowEvent(t.input, t.cache?.read, t.cache?.write)` from `step_finish`. It does **not** implement `parseSessionUsage` and drops `tokens.output`, `tokens.reasoning`, and `part.cost`.
- **Exact bugs/friction we hit — and whether they disappear in a minimal subset:**

| Friction Hit in v1/v2 | Root Cause (Primary Source) | Avoidable in Minimal Subset? |
| :--- | :--- | :--- |
| `SOURCE_BRANCH` / `TARGET_BRANCH` reserved `promptArgs` crash | `BUILT_IN_PROMPT_ARG_KEYS = ["SOURCE_BRANCH", "TARGET_BRANCH"]` throws `PromptError` whenever passed in `promptArgs` (`dist/index.js:775-805`). | **Yes — 100% eliminated** by passing inline `prompt` (template interpolation in our own TS, never `promptFile`/`promptArgs`). |
| Hidden 5× iteration loops when `<promise>COMPLETE</promise>` is omitted | `orchestrate()` loops `1..iterations` checking `DEFAULT_COMPLETION_SIGNAL = "<promise>COMPLETE</promise>"` (`dist/index.js:406, 439, 608`), and `src/config.ts:96` sets `builderMaxIterations: 5`. | **Yes — 100% eliminated** by hardcoding `maxIterations: 1` on every `run()` call and driving fix rounds via explicit `result.resume(feedback)`. |
| `options.variant` rejected by `opencode v2.6.6` | `buildOpenCodePrintCommand` emits `--variant` (`chunk-D6BLY4FI.js:1203`), which `opencode run` does not accept (`opencode run --help`). | **Yes** — pass `provider/model#variant` in `model` (`src/sandbox.ts:103-108`). |
| `onSandboxReady` copy hook for `$HOME/.config/opencode/agents/` | `seatbelt()` mounts are identity-path only (`sandboxPath === hostPath`, `seatbelt.d.ts:32-34`), so `src/sandbox.ts:289-316` mounts a temp dir and runs `cp` inside `onSandboxReady`. | **Yes** — mount a read-only config dir and pass `OPENCODE_CONFIG_DIR=<dir>` in `env` (OpenCode loads `agents/*.md` directly from `$OPENCODE_CONFIG_DIR/agents/`). Auth import (`opencode auth import --standalone`) still requires 1 `onSandboxReady` command. |

---

### Candidate 2: Direct `opencode run --format json` (or `@opencode-ai/sdk`) + Own macOS `sandbox-exec` Launcher

Drop `@ai-hero/sandcastle` completely and build a ~200–350 LOC launcher that spawns `/usr/bin/sandbox-exec -p <profile> -D... -- opencode run --format json ...` directly via `node:child_process`.

#### 2.1 Local `opencode v2.6.6` Capabilities

Verified directly from `opencode --help`, `opencode run --help`, `opencode auth --help`, `opencode session --help`, and `opencode debug paths`:
- **Exact `opencode run` flags:** `--model / -m <provider/model#variant>`, `--agent <name>`, `--format <default|json>`, `--session / -s <id>`, `--continue / -c`, `--fork`, `--worktree / -w [=name]`, `--file / -f <path>`, `--title <string>`, `--archived`, `--thinking`, `--auto`, `--standalone`, `--server <url>`.
- **No CLI structured-output flag:** `opencode run` has **no** `--schema` or `--output-schema` flag. Structured output via CLI requires either extracting an XML/JSON block from the final `text` event and validating with Zod (~35 LOC), or using the SDK's `session.prompt({ format: { type: "json_schema", ... } })` (`opencode.ai` SDK docs), which requires running an OpenCode HTTP server (`opencode serve` / `@opencode-ai/sdk`).
- **NDJSON event stream (`--format json`):** Emits newline-delimited JSON events including `step_start` (`sessionID`), `step_finish` (`part.tokens` + `part.cost`), `text` (`part.text`), `tool_use` (`part.tool`, `part.state`), and `error` (`chunk-D6BLY4FI.js:1120-1155`). Parsing this directly in ~40 LOC unlocks **full token & USD cost metering** that `@ai-hero/sandcastle@0.19.0` drops.
- **Warm session resume without export/import:** Because our launcher owns the sandbox's private `HOME` directory across rounds of a single run, Round 1 writes to `$PRIVATE_HOME/.local/share/opencode/opencode.db` and Round 2+ simply passes `--session <sessionID> --standalone` with the same `PRIVATE_HOME`—eliminating `opencode session export/import` round-trips entirely.
- **Clean subagent injection:** Setting `OPENCODE_CONFIG_DIR=<tempDir>` (with `<tempDir>/agents/*.md` mounted read-only) injects `builder` and `verifier-N` subagents with zero edits to the target repo and zero `cp` hooks (`opencode.ai` docs).
- **Auth forwarding:** `opencode debug paths` confirms v2 stores credentials in `~/.local/share/opencode/opencode.db` (292 MB SQLite DB with WAL). Forwarding auth safely into a private `HOME` still requires the exact `opencode auth export` → `0600` temp file → `opencode auth import --standalone` flow we already have in `src/sandbox.ts:144-174`.

#### 2.2 macOS `sandbox-exec` Deprecation Reality & Hand-Rolling Pitfalls

- **Deprecation status vs. reality:** `man sandbox-exec` has carried the notice `"The sandbox-exec command is DEPRECATED"` since **March 9, 2017** (`SANDBOX-EXEC(1)`), pointing developers to App Sandbox entitlements. Yet on **macOS 26.7.3** (nearly a decade later), `/usr/bin/sandbox-exec` remains shipped and functional because macOS provides **no non-deprecated user-space API** to sandbox arbitrary CLI binaries. Consequently, Claude Code (`@anthropic-ai/sandbox-runtime`), OpenAI Codex CLI, Chromium/Firefox, Nix, Bazel, and `@ai-hero/sandcastle` all rely on `sandbox-exec` on macOS.
- **Security & ergonomics pitfalls of hand-rolling `.sb`:** A naive ~80-LOC `.sb` profile is easy to write and **easy to get wrong**. Sandcastle's `seatbelt.js` + `chunk-V42XKG4R.js` + `protectGitControlFiles` totals **~890 LOC** specifically because of real macOS traps:
  1. **Symlink escapes & `PATH` traversal:** Resolving Homebrew/nvm/pnpm shims without accidentally granting read access to `$HOME` or ancestor directories.
  2. **Host temp-dir quirks:** `/usr/bin/mktemp` shim, `xcrun_db` for `/usr/bin/git`, and pnpm v12 ignoring `TMPDIR` (`/private/tmp/pnpm-store-operation-locks-<uid>`, `src/sandbox.ts:242-248`).
  3. **Git-hook host escape:** Protecting `.git/config`, `.git/hooks`, `.git/info` AND anchoring parent directories against `rename`/`unlink`.
  4. **Container-socket & Mach/XPC/fcntl escapes:** Denying Docker/OrbStack/Colima/Podman sockets, XPC services, and `fcntl` 80/110.
  5. **Orphan process cleanup:** Detached PGID + watchdog process to reap hung subshells/Chromium workers on `SIGKILL` or idle timeout.
  6. **One advantage of owning the `.sb` profile:** We *can* trivially add `(deny file-read* file-write* (regex #"/\.env(\.|$)"))` to block in-repo `.env` secrets even during in-place (`head`) runs—something `@ai-hero/sandcastle`'s `seatbelt()` does not currently offer.

---

### Candidate 3: Direct `opencode` + `@anthropic-ai/sandbox-runtime` (`srt`)

Anthropic's open-source Apache-2.0 sandboxing runtime (`github.com/anthropics/sandbox-runtime`, used by Claude Code) provides both a `srt` CLI and a Node.js `SandboxManager` / `wrapWithSandbox` API.

- **Architecture on macOS:** Compiles a declarative JSON policy into an SBPL profile for `/usr/bin/sandbox-exec`, blocks direct outbound IP sockets in Seatbelt, and funnels allowed outbound traffic through **host-side HTTP and SOCKS5 proxies** that enforce a **domain allowlist** (`github.com/anthropics/sandbox-runtime`).
- **Where it shines:** It is the **only** lightweight macOS Seatbelt option with **domain-level egress filtering** (e.g. allowing only LLM API hosts + `registry.npmjs.org` while blocking arbitrary exfiltration endpoints and host `localhost` services).
- **Why it is a poor fit for `sandcastle-runner`:**
  1. **Allow-by-default reads:** To avoid breaking developer toolchains, `srt` uses a **broad-read, deny-list** model rather than `seatbelt()`'s deny-by-default + private `HOME`. Any unlisted sensitive dotfile or cache under `$HOME` (e.g. `~/.local/share/opencode/opencode.db`, `~/.netrc`, `~/.npmrc`, custom credential stores) remains readable unless explicitly enumerated in `denyRead`.
  2. **No private `HOME` / `TMPDIR` or macOS shims:** Does not isolate `$HOME` per run, so `opencode` would share the host's `~/.local/share/opencode/opencode.db` and `~/.config/opencode/` unless we build private-dir + `mktemp`/`xcrun_db` wrapping ourselves.
  3. **Proxy compliance friction:** All tools inside the sandbox (Node `fetch`, `opencode`, `pnpm`, Playwright headless Chromium) must honor `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`; non-proxy-aware binaries fail silently or hang.
  4. **No nested Seatbelt:** Same macOS kernel restriction as Candidates 1 & 2.

---

### Candidate 4: Docker / Apple `container` CLI

Run `opencode` inside a Linux container via Docker (`Docker 29.10.2` installed locally) or Apple's open-source Swift `apple/container` CLI (per-container micro-VM via Apple Virtualization framework on macOS 15+ Apple Silicon; not installed locally).

- **Where it shines:**
  - **Strongest isolation:** Separate Linux kernel (Docker VM or per-container micro-VM in Apple `container`), zero Seatbelt deprecation risk, clean network-namespace isolation and firewalling, host `~/.ssh`/`~/.aws`/Keychain completely invisible unless bind-mounted, and untracked `.env` files can be masked with `/dev/null` bind mounts.
- **Severe friction for local macOS repo workflows:**
  1. **macOS ↔ Linux binary incompatibility:** Bind-mounting a host macOS repo breaks `node_modules` containing platform-native binaries (`esbuild`, `rollup`, `sharp`, `@swc/core`, `better-sqlite3`), forcing a separate Linux `pnpm install` inside the container.
  2. **Playwright & browser caches:** Host `~/Library/Caches/ms-playwright` contains macOS Chromium binaries and cannot be mounted into Linux; the container image must bundle Linux Chromium + system libs (+1–2 GB image).
  3. **Image & toolchain maintenance:** Must build and keep an image in sync with `opencode v2.6.6`, Node, `pnpm`, `git`, `ripgrep`, and project-specific runtimes (Python/Rust/Go if target repos vary).
  4. **Startup & filesystem overhead:** Container/VM boot + `virtiofs` mount overhead on `node_modules`-heavy `pnpm verify` runs (typically 2–5× slower than native APFS on macOS), plus `git`/`gh` host-integration friction.

---

## 3. Side-by-Side Comparison Matrix

| Dimension | 1. `@ai-hero/sandcastle@0.19.0` (Minimal Subset) | 2. Direct `opencode` + Own `sandbox-exec` | 3. Direct `opencode` + `@anthropic-ai/sandbox-runtime` (`srt`) | 4. Docker / Apple `container` |
| :--- | :--- | :--- | :--- | :--- |
| **1. macOS AFK safety** | **Strong (deny-by-default).** Private `HOME`/`TMPDIR`; host `~/.ssh`/`~/.aws`/Keychain unreachable; `.git/hooks` + dir anchors + container sockets + `fcntl` blocked. **Gaps:** network is all-or-none (`host`/`none`), in-repo `.env` readable in `head` mode. | **Strong if hardened (~300+ LOC), risky if naive.** Can match Candidate 1 **plus** block in-repo `.env` via SBPL regex. Same Seatbelt network limitation (all-or-none). | **Mixed.** Best-in-class **domain-level egress allowlisting** via host proxy, but **allow-by-default reads** (weaker secrets isolation than private `HOME`) and no `.git` anchor hardening. | **Strongest.** Separate Linux kernel/VM, full network namespace control, zero host filesystem leakage, `.env` easily masked. |
| **2. OpenCode subagents & clean config injection** | **Clean.** Mount read-only temp dir + set `OPENCODE_CONFIG_DIR` (or `onSandboxReady` copy into private `$HOME/.config/opencode/agents/`). Zero target-repo git pollution. | **Cleanest.** Mount read-only temp dir + `OPENCODE_CONFIG_DIR=<dir>`. Zero target-repo git pollution, zero copy hooks. | **Needs wrapper.** Must manually isolate `HOME` and set `OPENCODE_CONFIG_DIR` so host `~/.config/opencode` isn't shared. | **Clean** (bind-mount read-only config dir into `/etc/opencode` or `$OPENCODE_CONFIG_DIR`), but requires auth export/import into container. |
| **3. Warm session resume & prompt-cache** | **Built-in** (`RunResult.resume()`), using `opencode session export/import --standalone` + `--session <id>`. Preserves prompt cache; minor export/import overhead per round. | **Best.** Reuse same private `HOME` across rounds → `opencode run --session <id> --standalone` reads local `opencode.db` directly (zero export/import). | **Good** if private `HOME` is managed by our wrapper; otherwise pollutes host `opencode.db`. | **Good** inside a long-lived container (`docker exec ... --session <id>`); requires volume persistence across runs. |
| **4. Streaming, structured output, timeouts & metering** | **Good, with 1 gap.** Live `onLine`, `Output.object()` with auto-retry, `idleTimeoutSeconds`, detached PGID watchdog. **Gap:** drops `tokens.output` and `part.cost` from OpenCode `step_finish`. | **Best.** Direct NDJSON parsing gives **full token + USD cost metering**, live streaming, custom idle-timeout + PGID watchdog, and ~35-LOC Zod XML/JSON extractor. | **Same as Candidate 2** (we still write our own `opencode` NDJSON parser, timeout, watchdog, and Zod extractor). | **Same as Candidate 2** + `docker kill` / container ID for clean hang termination. |
| **5. Maintenance burden & LOC** | **Lowest (~80–120 LOC wrapper).** Reuses ~890 LOC of battle-tested Seatbelt hardening from upstream. Risk: upstream breaking changes in `0.x` releases. | **Medium (~250–380 LOC).** Zero sandbox dependency, zero upstream churn, full control; we own macOS Seatbelt edge-case maintenance. | **Medium-High (~200–300 LOC + `srt` dep).** Still need private `HOME`, shims, OpenCode runner, and proxy debugging. | **Highest** (Dockerfile/image maintenance, Linux `node_modules`/Playwright mismatch, VM daemon dependency). |

---

## 4. Concrete Verdict & Recommendation

### Verdict: **Candidate 1 (Minimal `@ai-hero/sandcastle` subset) now, behind a ~100-LOC `AgentRunner` seam — with Candidate 2 as the planned exit ramp if needed.**

1. **Why Candidate 1 wins for a 600–1,200 LOC v2 redesign:**
   - Re-implementing `@ai-hero/sandcastle`'s deny-by-default Seatbelt hardening (`mktemp` shim, `xcrun_db`, safe `PATH` symlink-to-`node_modules` resolution, `.git/hooks` + directory-anchor anti-rename, container-engine socket denials, `fcntl 80/110` blocks, detached PGID watchdog) would consume **300–500+ LOC**—roughly half of our entire LOC budget—on security-critical macOS plumbing that is easy to get subtly wrong.
   - Every operational bug we hit in v1/v2 (`SOURCE_BRANCH`/`TARGET_BRANCH` reserved-arg crashes, silent 5× `<promise>COMPLETE</promise>` loops, `--variant` rejection, `onSandboxReady` agent copy) is **completely eliminated** by restricting usage to **4 symbols** (`run`, `opencode`, `seatbelt`, `Output`) with four strict rules:
     1. **Inline `prompt` only** (never `promptFile`/`promptArgs`).
     2. **`maxIterations: 1` always** (never depend on `<promise>COMPLETE</promise>`; drive retries via `result.resume(feedback)`).
     3. **Pass `provider/model#variant` in `model`** (never `options.variant`).
     4. **Mount a read-only temp dir and pass `OPENCODE_CONFIG_DIR`** for subagents (keeping only `opencode auth import --standalone` in `onSandboxReady`).

2. **When to switch to Candidate 2 (Direct `opencode` + own `sandbox-exec`):**
   - Keep all `@ai-hero/sandcastle` imports isolated inside a single `src/runner.ts` (~100 LOC) behind a narrow `AgentRunner` interface (`run()`, `resume()`, `runStructured()`).
   - Flip to Candidate 2 if any of these become hard requirements:
     - Exact per-step **USD cost and output-token metering** from OpenCode's `step_finish` NDJSON stream (dropped by `sandcastle@0.19.0`).
     - Blocking **in-repo `.env` files** during in-place (`head`) runs via a custom SBPL `(deny file-read* file-write* (regex #"/\.env(\.|$)"))` rule.
     - Upstream `0.x` breaking changes in `@ai-hero/sandcastle` creating more churn than owning a ~300-LOC Seatbelt launcher.

3. **Why Candidates 3 and 4 are rejected for the default local workflow:**
   - **Candidate 3 (`@anthropic-ai/sandbox-runtime`):** Only worth adopting if domain-level network egress allowlisting becomes mandatory; otherwise its allow-by-default read policy and lack of private `HOME`/macOS shims are a net downgrade from `seatbelt()`.
   - **Candidate 4 (Docker / Apple `container`):** Too much macOS↔Linux `node_modules`/Playwright friction and image overhead for trusted personal repos; reserve containers for untrusted third-party codebases that require kernel/VM isolation.
