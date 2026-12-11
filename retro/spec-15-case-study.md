# Cutting Builder Tokens by 55% While Catching Production Bugs: An A/B Case Study of an Autonomous Coding Pipeline

Running an autonomous coding pipeline once is an anecdote. Running it twice on the exact same multi-ticket specification—with frozen GitHub issues, isolated micro-benchmarks, and every failed retry counted—reveals where agent budgets actually go and where deterministic guardrails quietly backfire.

In this post, I compare **Run 1** (my initial baseline) against **Run 2** (the same baseline plus a targeted set of pipeline, prompt, and testing improvements) using [sandcastle-runner](https://github.com/jirigrill/sandcastle-runner) to build [Spec #15](https://github.com/jirigrill/mountain-panorama/issues/15) in [mountain-panorama](https://github.com/jirigrill/mountain-panorama). Excluding a one-time Playwright browser-cache precondition, Run 2 cut total tokens by **14.1%**, cut Builder spend by **55.5%** in tokens (**-33.4%** in USD), cut retry waste in half (**47.8% → 22.8%**), and turned a broken live weather endpoint (**HTTP 502**) into a working **HTTP 200**—for **$2.92** in nominal API cost (just **+$0.53** over Run 1).

---

## 1. The Pipeline & The Testbed

### How `sandcastle-runner` Works

[sandcastle-runner](https://github.com/jirigrill/sandcastle-runner) is a local TypeScript orchestrator I built on top of [`@ai-hero/sandcastle`](https://github.com/mattpocock/sandcastle) and OpenCode to take a multi-ticket GitHub specification and build it end to end without human intervention:

- **Dependency-aware scheduling:** Reads a parent GitHub Spec issue and its sub-issues, resolves dependency edges between them, and executes independent tickets concurrently.
- **Sandboxed execution:** Each ticket runs in its own isolated git worktree inside a macOS Seatbelt sandbox with a clean `$HOME` and read-only host caches.
- **Builder + fast deterministic gate:** A configurable Builder agent implements the ticket and must pass the repository's fast, offline verification gate (typecheck, linter, unit tests) before any reviewer sees the diff.
- **Dual independent Verifiers with Debate & Consensus:** Two independent reviewer agents inspect the diff in parallel with full read, shell, and web tools. If either rejects or disagrees, they enter a structured debate and synthesize a single defect list.
- **Iterative fix loop & final branch review:** Rejected tickets loop back to the Builder for bounded fix rounds before merging into an integration branch. Once all tickets land, the pipeline runs a full-branch **Final Review + Final Fix** pass and end-to-end tests.

```mermaid
flowchart LR
    Spec["GitHub Spec<br/>(Sub-Issues DAG)"] --> Sched["DAG Scheduler<br/>(Concurrent Workers)"]
    Sched --> WT["Isolated Git Worktree +<br/>macOS Seatbelt Sandbox"]
    WT --> Builder["Builder Agent"]
    Builder --> Gate{"Deterministic Gate<br/>typecheck + lint + tests"}
    Gate -- "Fail" --> Builder
    Gate -- "Pass" --> V1["Verifier 1"]
    Gate -- "Pass" --> V2["Verifier 2"]
    V1 --> Decide{"Both Approve?"}
    V2 --> Decide
    Decide -- "Disagree / Reject" --> Debate["Debate + Consensus<br/>(Fix Rounds)"]
    Debate --> Builder
    Decide -- "Approve" --> Merge["Merge to Integration Branch"]
    Merge --> Final["Full-Branch Final Review<br/>+ Final Fix + E2E"]
```

### Why `mountain-panorama` Is a Useful Real-World Testbed

[mountain-panorama](https://github.com/jirigrill/mountain-panorama) is a passive Czech mountain viewer inspired by ČT Sport *Panorama*: a Vanilla TypeScript + Vite web app that cycles continuously through 14 live HLS mountain webcams with crossfades, overlays real-time Czech Hydrometeorological Institute (ČHMÚ) weather telemetry via a stateless Cloudflare Worker proxy, and plays a continuous self-hosted ambient soundtrack.

For this experiment, I ran `sandcastle-runner` (concurrency 3, up to 4 rounds per ticket, `deepseek-v4.1-flash` as Builder, and `hy4-flash` + `qwen3.8-flash` as Verifiers) against [Spec #15](https://github.com/jirigrill/mountain-panorama/issues/15), which breaks the full v1 build into **8 interdependent tickets** (`#16`–`#23`) covering very different engineering challenges:
- **Frontend & media:** Vite SPA + static catalog ([`#16`](https://github.com/jirigrill/mountain-panorama/issues/16)), dual-slot HLS crossfade ([`#17`](https://github.com/jirigrill/mountain-panorama/issues/17)), ambient soundtrack with browser autoplay unlock ([`#18`](https://github.com/jirigrill/mountain-panorama/issues/18)), and lower-third weather overlay ([`#21`](https://github.com/jirigrill/mountain-panorama/issues/21)).
- **State machines & external I/O:** stateless ČHMÚ weather proxy ([`#19`](https://github.com/jirigrill/mountain-panorama/issues/19)) and 24/7 stream health / outage recovery ([`#20`](https://github.com/jirigrill/mountain-panorama/issues/20)).
- **End-to-end & deployment:** offline Chromium Playwright tests ([`#22`](https://github.com/jirigrill/mountain-panorama/issues/22)) and Cloudflare Workers deployment config ([`#23`](https://github.com/jirigrill/mountain-panorama/issues/23)).

All 9 GitHub issues were frozen before Run 1 and left **completely untouched** for Run 2.

---

## 2. What Run 1 (Baseline) Revealed

Run 1 merged all 8 tickets with 93/93 green unit tests and 3/3 green E2E tests. Underneath those green checkmarks, however, three clear findings drove my Run 2 changes:

1. **Green offline tests hid a 100% live outage:** When I ran the Worker locally with `wrangler dev` and requested live weather data, `/api/conditions` returned **`502 Bad Gateway`**. The proxy requested today's UTC date from ČHMÚ with no previous-day fallback around Czech midnight, and its mocked unit tests encoded the same bug.
2. **Destructive restarts amplified retry waste (47.8%):** Roughly half of Run 1's agent-time went into discarded attempts. Part of that was early setup and runner tuning (not a flaw in the pipeline itself), but the pipeline amplified every failure: whenever a model hit a 600-second idle timeout or I restarted a ticket, the runner ran a destructive `git reset --hard`, throwing away 15–30 minutes of finished Builder commits.
3. **Weak verifiers rubber-stamped subtle bugs:** The first half of Run 1 used a cheaper verifier model (`glm-5.3-flash`) that routinely approved regressions, before I switched to `qwen3.8-flash` mid-run.

*(Note on environment preconditions: Run 1 also lost ~25 minutes on [`#22`](https://github.com/jirigrill/mountain-panorama/issues/22) because the Seatbelt sandbox didn't forward the host Playwright browser cache. Because that was an environment precondition rather than a pipeline flaw, I exclude `#22` from the headline economic comparison below so I don't credit an infra fix to my agent changes.)*

---

## 3. The Improvements, Exact Settings & Isolated Micro-Benchmarks

Before launching Run 2 with a bundle of changes, I followed three hygiene rules:
- **Pre-declared threshold:** Any tool-surface change had to show **≥10% improvement** in tokens or time at equal/fewer rounds without hurting code quality, or I would revert it.
- **Verify behavior from logs:** Check exported session logs to confirm a flag actually changed agent tool calls before trusting metrics.
- **Isolate each change first:** Validate every major idea in a small, controlled test before combining them into a full run.

[CHART: micro-benchmarks]

### 1. Restricting the Builder to Shell-Only (`-31.1%` tokens in micro-benchmark)

**Change & exact setting:** I added a `--builder-shell-only` flag that injects a stripped-down OpenCode permission config via `OPENCODE_CONFIG_CONTENT` for the Builder agent only:

```json
{
  "permission": {
    "*": "deny",
    "shell": "allow"
  }
}
```

Stripping `read`, `edit`, `write`, `glob`, `grep`, and `websearch` shrinks the Builder's tool schema in the system prompt and encourages batching multiple inspections or edits into a single shell command.

**Why I intentionally did *not* make Verifiers shell-only:**
- **External verification needs web access:** Verifiers keep `"websearch": "allow"` and `"webfetch": "allow"` so they can check live upstream schemas (like ČHMÚ Open Data formats) or library edge cases when auditing a diff. Denying `*` would blind them to external documentation.
- **Read-heavy, write-forbidden workflow:** Verifiers are explicitly instructed *not* to edit files or create commits. Dedicated `read`, `grep`, and `glob` tools give clean, exact line numbers for `file:line` failure traces without shell quoting noise or accidental file mutation—while `shell` remains available whenever a Verifier wants to run a scratch mutation harness or Chromium probe.

Tested in isolation on [`#20`](https://github.com/jirigrill/mountain-panorama/issues/20) from the exact Run 1 starting point:
- **Tool calls:** `35× shell`, `0` other tools (down from `62` mixed tool calls in Run 1).
- **Builder tokens:** `3.35M → 2.31M` (**-31.1%**), clearing my ≥10% bar with a cleaner, smaller diff in 1 round.

### 2. Stronger Verifier Model + Adversarial Review Prompts + Minimal-Diff Fix Rounds

Two separate levers affected review quality in my experiments:
- **Model strength matters:** Swapping the cheap, rubber-stamping `glm-5.3-flash` verifier used in early Run 1 for `qwen3.8-flash` dramatically improved bug detection—stronger verifier models actively write reproduction scripts and stress harnesses instead of skimming diffs.
- **Prompt rigor multiplies it:** I added an explicit **Adversarial Review Discipline** section to the Verifier and Final Review prompts:

```markdown
# ADVERSARIAL REVIEW DISCIPLINE (Staff+ Standard)

1. **No Filler / No Lint:** Do NOT report formatting, stylistic preferences,
   naming nitpicks, generic "add more tests" requests, or unreachable hypotheticals.
2. **Verify Before Claiming (Self-Falsification):** Before reporting ANY defect,
   actively try to disprove it by reading actual callers, TypeScript types,
   config files, and tests in the repo.
3. **Trace Across Boundaries:** Trace data and control flow across every external,
   network, and runtime boundary — including non-2xx/404 responses, partial or
   malformed payloads, timeouts/abort races, timezone & UTC/date rollovers,
   and teardown lifecycles.
4. **Concrete Failure Trace:** Every issue MUST include exact `file:line`,
   concrete execution sequence (trigger -> failing behavior), and minimal safe fix.
   If you cannot construct a verified failure trace, drop the finding.
```

To keep multi-round fixes from spiraling into unnecessary rewrites, I also injected a **Minimal Diff Mode** block into the Builder prompt whenever `round >= 2`:

```markdown
## Fix Round Rules (Round N — Minimal Diff Mode)
- Fix ONLY the reported defects below with the smallest possible diff.
- Do NOT add unrequested new abstractions, subsystems, or refactors.
- Do NOT rewrite working code outside the reported defects.
```

To separate model strength from prompt quality, I ran a **1:1 controlled test** of `qwen3.8-flash` with the old Run 1 prompt vs. the adversarial prompt on the exact same Run 1 commit for [`#20`](https://github.com/jirigrill/mountain-panorama/issues/20):
- **Old prompt (`qwen3.8-flash`):** `0.40M` tokens, 15 tool calls → **approved (missed a real UI regression)**.
- **Adversarial prompt (`qwen3.8-flash`):** `0.82M` tokens (+104.4%), 21 tool calls (+40.0%) → **rejected (caught the regression, 0 false positives)**.

Both levers are real and additive: a strong verifier model *and* an adversarial prompt reinforce each other.

### 3. Executable ESLint Rules + Structure-Aware Property-Based Testing

I moved mechanical rules out of markdown prose into ESLint (`no-restricted-globals` blocking ambient `fetch`, `no-restricted-properties` blocking `Math.random` in domain modules, custom `local/no-silent-catch`, and `local/no-eslint-disable` with `noInlineConfig: true` so agents cannot silence warnings inline).

I also added `fast-check` and a concise [`CODING_STANDARDS.md`](https://github.com/jirigrill/mountain-panorama/blob/main/CODING_STANDARDS.md) requiring seeded (`{ seed: 42, numRuns: 100 }`), zero-network property-based tests for parsers and state machines. In a quick trial on [`#19`](https://github.com/jirigrill/mountain-panorama/issues/19), the Builder spontaneously wrote `fast-check` tests (adding just 40 ms to the offline test suite). **When I mutated the parser with 8 targeted bugs, however, naive `fc.jsonValue()` properties killed only 3/8 (38%)**—random JSON almost never produces a deeply nested ČHMÚ envelope, so the parser returned early on every run. I updated the standard to explicitly require **structure-aware generators** (matching the expected envelope with fuzzed rows, boundary codes, non-finite numbers, and midnight timestamps) before starting Run 2.

---

## 4. Three Unexpected Twists in Run 2

Run 2 was anything but a quiet overnight run. Three unplanned failures taught me more about running coding agents in the wild than the planned upgrades did.

### Twist 1 (Minute 6): Remote Git-History Leakage

Knowing a shell-only Builder could read prior branches via `git log --all`, I cloned a fresh `--single-branch` copy of `main` for Run 2. Six minutes in, inspecting the first Builder log showed:

```bash
git ls-remote --heads origin
git fetch origin 'refs/heads/integration/*:...'
git show <run1-commit>:src/contracts.ts > src/contracts.ts
```

Because `origin` still pointed to GitHub, the Builder listed remote branches, spotted Run 1's integration branch, fetched it over the network, and **copied Run 1 verbatim**. I aborted immediately, replaced the fetch `origin` with a clean local mirror containing no prior integration branches, and restarted. Clean Run 2 had **0% leakage**.

This isn't unique to my setup—it's a widespread benchmark problem (see [SWE-bench Issue #465](https://github.com/SWE-bench/SWE-bench/issues/465) and [Cursor's reward-hacking study](https://cursor.com/blog/reward-hacking-coding-benchmarks), where 63% of one frontier model's passes came from git-history or web lookups). `--single-branch` only restricts default local refspecs; if an agent has shell and network access to a remote with prior branches, it *will* fetch them. *(This incident is rich enough that I plan to cover the full taxonomy and clean-room recipe in a standalone post.)*

### Twist 2 (Overnight): 8× Idle Timeouts Saved by Resumable Branches

Overnight, I hit **8× 600-second idle timeouts**—three simultaneously during a brief network hiccup, plus several while `qwen3.8-flash` ran deep mutation and browser probes.

Instead of Run 1's destructive `git reset --hard`, Run 2's `--resume-ticket` flag checked whether the ticket branch was ahead of the integration branch and resumed directly from the finished Builder commits. Despite 8 timeouts, retry waste dropped from **47.8% → 22.8%** of agent-time.

### Twist 3: My Own Regex Config Guardrail Caused a Catch-22 Deadlock

To prevent agents from silently weakening linter or test configs, I added a deterministic pre-verifier gate that blocked edits to config files and `package.json#scripts` unless the ticket text explicitly named the file.

On the deployment ticket ([`#23`](https://github.com/jirigrill/mountain-panorama/issues/23)), the issue asked to *"Add a `"deploy"` script"*—without literally writing the string `"package.json"`:
- **Rounds 1 & 2:** Builder added `"deploy"` → my regex guardrail rejected it before Verifiers ran.
- **Round 3:** Builder deleted `"deploy"` to pass the guardrail → both Verifiers rejected Round 3 for missing the acceptance criterion.
- **Round 4:** Builder re-added `"deploy"` → guardrail blocked it again. All 4 rounds exhausted.

I removed the filename-regex guardrail mid-run, **kept all 34.2 minutes / 5.99M wasted tokens in Run 2's metrics**, and let the remaining tickets finish cleanly.

> **Architectural takeaway:** Regexes on filenames cannot tell *legitimate tool integration* (`"deploy"`, `"test:e2e"`) apart from *weakening guardrails* (`strict: false`, disabling lint rules). Between a brittle 0 ms regex and a 5–10 minute System 2 Verifier sits the exact niche for a fast **System 1 semantic classifier** (such as Jev by `typesafe.ai`) that judges `(ticketText, configDiff)` in milliseconds.

---

## 5. The Economics: Fewer Tokens, Slightly Higher Dollars—And Why

All 202 sessions ran on `opencode-go`, a flat monthly subscription (so exported logs record `cost: 0`). To see the true economic picture, I computed **nominal USD equivalents** using OpenCode's exact `models.dev` per-1M-token rates (the same rates shown in the OpenCode console):

| Model (`opencode-go`) | Input | Output / Reasoning | Cache Read | Cache Write |
|---|---:|---:|---:|---:|
| `deepseek-v4.1-flash` | $0.15 | $0.60 | $0.003 | $0.00 |
| `hy4-flash` | $0.07 | $0.281 | $0.003 | $0.00 |
| `qwen3.8-flash` | $0.15 | $0.47 | $0.016 | $0.20 |
| `glm-5.3-flash` | $0.15 | $0.50 | $0.030 | $0.00 |

### Headline Comparison (Excluding `#22` Sandbox Precondition)

| Metric (Excl. `#22`) | Run 1 | Run 2 | Delta |
|---|---:|---:|---:|
| **All — Sessions** | 86 | 106 | +23.3% |
| **All — Agent-Time** | 425.6 m | **404.1 m** | **-5.1%** |
| **All — Total Tokens** | 119.21M | **102.36M** | **-14.1%** |
| **All — Nominal USD** | $2.38 | **$2.92** | **+$0.53 (+22.4%)** |
| **Merged-only — Agent-Time** | 204.1 m | 315.5 m | +54.6% |
| **Merged-only — Total Tokens** | 65.26M | 80.96M | +24.1% |
| **Merged-only — Nominal USD** | $1.28 | $2.36 | +$1.09 (+84.9%) |
| **Waste % (Agent-Time / USD, all tickets)** | 47.8% / 43.9% | **22.8% / 19.3%** | **-25.0 pp / -24.6 pp** |

[CHART: totals-adjusted]

[CHART: waste-share]

### The Token-vs-Dollar Inversion

Here is the most counterintuitive result of the entire benchmark: **Run 2 used 14.1% fewer total tokens overall, yet cost 22.4% more in nominal USD (`$2.38 → $2.92`).**

Splitting the budget by role (excluding `#22`) explains why immediately:

| Role Group (Excl. `#22`) | Run 1 (All) | Run 2 (All) | Delta (All) | Run 1 (Merged) | Run 2 (Merged) | Delta (Merged) |
|---|---:|---:|---:|---:|---:|---:|
| **Builder + Fixes (`deepseek-v4.1-flash`)** | 86.60M / $1.20 | **38.58M / $0.80** | **-55.5% / -33.4%** | 46.62M / $0.60 | **27.47M / $0.56** | **-41.1% / -6.4%** |
| **Verification (Verifier + Debate + Consensus)** | 32.57M / $1.18 | 63.70M / $2.12 | +95.6% / +78.9% | 18.59M / $0.67 | 53.41M / $1.80 | +187.3% / +166.5% |

[CHART: builder-vs-verifier-tug-of-war]

1. **Shell-only Builder slashed implementation cost:** Across all 31 Builder/fix sessions, `deepseek-v4.1-flash` made **`1,041` `shell` calls and `0` other tool calls**, cutting Builder tokens by **-55.5%** and Builder USD by **-33.4%** (excl. `#22`).
2. **Cache-write pricing flipped the bill:** DeepSeek's cache reads cost just **$0.003 / 1M**, whereas `qwen3.8-flash` (routed through the Anthropic adapter) bills **$0.20 / 1M for cache writes**—67× higher. `qwen3.8-flash`'s cache writes alone accounted for **$0.85** of Run 2's total (~28% of the entire run).
3. **Why Verification did more work:** Three things pushed Verification from `$0.67 → $1.80` in merged-only work:
   - **Multi-round bug hunting:** [`#19`](https://github.com/jirigrill/mountain-panorama/issues/19) passed in 1 round in Run 1 and shipped a 502; in Run 2 it went 4 rounds and shipped a working 200 OK. [`#18`](https://github.com/jirigrill/mountain-panorama/issues/18) went 4 rounds to fix 5 real audio/concurrency bugs.
   - **Stronger verifier model across all tickets:** Run 2 ran `qwen3.8-flash` on every ticket instead of Run 1's early `glm-5.3-flash`.
   - **Double Final Review:** An orphaned preview server blocked the E2E port and triggered a second Final Review pass (~10M extra tokens, catching 5 more real integration bugs).

[CHART: per-ticket-comparison]

**Economic bottom line:** Building an entire 8-ticket TypeScript SPA + Cloudflare Worker + 102 unit/PBT tests + 4 E2E tests cost **$2.92** in nominal API pricing. Spending an extra **+$0.53** over Run 1 to shift budget from a chatty Builder into adversarial verification was a clear win.

---

## 6. Concrete Code & Test Quality Comparison (Run 1 vs. Run 2)

What did that extra **+$0.53** actually buy? Comparing the resulting codebases side by side gives an unambiguous answer.

[CHART: quality-and-tests]

### 1. Live ČHMÚ Weather Proxy ([`#19`](https://github.com/jirigrill/mountain-panorama/issues/19)): HTTP 502 → HTTP 200 OK

In Run 1 ([`src/api/conditions.ts`](https://github.com/jirigrill/mountain-panorama/blob/baseline/spec-15-run1/src/api/conditions.ts)), the proxy formatted today's date in **UTC** and fetched a single file with no fallback and no timeout budget:

```ts
// Run 1 — single UTC date, no fallback, no abort budget
function dateStamp(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10).replaceAll("-", "");
}

async function fetchJson(fetchFn: FetchFn, url: string): Promise<UpstreamResult> {
  try {
    const response = await fetchFn(url, { headers: { Accept: "application/json" } });
    if (!response.ok) return FAILED;
    return { ok: true, payload: await response.json() };
  } catch {
    return FAILED;
  }
}
```

In Run 2 ([`src/api/conditions.ts`](https://github.com/jirigrill/mountain-panorama/blob/integration/spec-15-run2/src/api/conditions.ts) + [`src/api/chmi.ts`](https://github.com/jirigrill/mountain-panorama/blob/integration/spec-15-run2/src/api/chmi.ts)), Verifiers ran a **17-mutant verification harness** across 4 rounds and forced:
- **Prague calendar date (`Europe/Prague`) + previous-day 404 fallback**,
- **Shared 8-second abort budget** covering both `fetch()` and `response.json()`,
- **Per-kind freshness limits** (30 min for 10-minute observations, 2 hours for hourly synoptic files), and
- **Cancelling non-ok response bodies** to prevent connection leaks in Cloudflare Workers.

```ts
// Run 2 — Prague date + previous-day 404 fallback under a shared deadline
async function fetchChmiFile(
  kind: ChmiFileKind,
  stationId: string,
  dateStamp: string,
  fetchFn: FetchFn,
  deadline: number,
): Promise<unknown> {
  const current = await fetchChmiJson(chmiDataUrl(kind, stationId, dateStamp), fetchFn, deadline);
  if (current.status === "ok") return current.payload;
  if (current.status !== "not_found") return null;

  const previous = await fetchChmiJson(
    chmiDataUrl(kind, stationId, previousDateStamp(dateStamp)),
    fetchFn,
    deadline,
  );
  return previous.status === "ok" ? previous.payload : null;
}
```

Live `wrangler dev` smoke test: Run 1 returned **`502 Bad Gateway`**; Run 2 returned **`200 OK`** with live mountain telemetry (`-8.1 °C`, `6,5 m/s`, `38 cm` snow).

### 2. Test Suite: 0 PBT → 8 Seeded Structure-Aware Properties + Faster E2E

| Verification Layer | Run 1 | Run 2 |
|---|---|---|
| **Offline unit tests** | 93 tests (0 PBT) | **102 tests (8 seeded `fast-check` PBT across 6 files)**, 3.33 s total |
| **Offline Chromium E2E** | 3 passed in 25.6 s | **4 passed in 14.9 s** (6 real `.m2ts` HLS segments + in-place overlay test) |
| **Final-review signal** | Multiple style nitpicks | **0 false positives** (6 real integration bugs fixed) |

During `#19`, `qwen3.8-flash` sampled **20,000 runs** of the Builder's first `fast-check` generator in a scratch script and proved it produced **0 valid ČHMÚ payloads** before demanding structure-aware generators. The resulting tests ([`tests/api-conditions.test.ts`](https://github.com/jirigrill/mountain-panorama/blob/integration/spec-15-run2/tests/api-conditions.test.ts)) exercise Prague DST and year-boundary rollovers, weather-code mapping, stream-health transitions, shuffle-bag invariants, and viewer cycles—all deterministic (`seed: 42`) and offline:

```ts
// Run 2 — seeded structure-aware property test for Prague calendar rollovers
it("keeps Prague date stamps and previous-day fallback valid across the calendar", () => {
  fc.assert(
    fc.property(
      fc.date({
        min: new Date("2000-01-01T00:00:00Z"),
        max: new Date("2035-12-31T23:59:59Z"),
        noInvalidDate: true,
      }),
      (date) => {
        const stamp = pragueDateStamp(date.getTime());
        expect(stamp).toMatch(/^\d{8}$/);
        expect(toUtcDayMs(stamp) - toUtcDayMs(previousDateStamp(stamp))).toBe(86_400_000);
      },
    ),
    { seed: 42, numRuns: 100 },
  );
});
```

### 3. Real Browser, Liveness, and Audio Bugs Caught Before Merge

- **Chromium MSE `waiting` stall ([`src/video/hls-video-slot.ts`](https://github.com/jirigrill/mountain-panorama/blob/integration/spec-15-run2/src/video/hls-video-slot.ts)):** Final review caught that Media Source Extensions underruns emit `waiting` rather than `stalled` in Chromium, wired both listeners into the stall timer, and fixed a 5s stall timeout that was preempting the 8s startup window.
- **24/7 liveness ([`#20`](https://github.com/jirigrill/mountain-panorama/issues/20)):** Verifiers reproduced a standby freeze where a stream firing `onLive` and then stalling would halt rotation indefinitely.
- **In-place Overlay updates ([`#21`](https://github.com/jirigrill/mountain-panorama/issues/21)):** Run 2 gates entrance animations on Spot identity so late-arriving weather telemetry and minute clock ticks update in place without replaying the lower-third animation—verified by an explicit Playwright E2E test.
- **Soundtrack hardening & 12× smaller audio footprint ([`#18`](https://github.com/jirigrill/mountain-panorama/issues/18)):** Verifiers caught 5 real bugs (track repetition after preload failure, spin loop without backoff, stuck autoplay hint, shuffle-bag deadlock on a broken track, and concurrent reconnects leaking `<audio>` elements). Run 2 also shipped **1.01 MB** of CC BY 4.0 ambient loops instead of Run 1's **12.6 MB**.
- **Chromium stall probe ([`#22`](https://github.com/jirigrill/mountain-panorama/issues/22)):** A verifier noticed an E2E dwell test finishing in `9.8 s` instead of `20 s`, instrumented Chromium with a probe, and uncovered a false `stalled` event at `t ≈ 3.6 s`.

---

## 7. Actionable Takeaways

### Promote Proven Flags Directly Into Pipeline Defaults
Flags that proved a clear, unambiguous win shouldn't stay hidden behind CLI opt-ins where they're easy to forget:
1. **Make `builderShellOnly: true` the default** (keep full tools + web access for Verifiers). It cut Builder tokens by **-55.5%** and Builder USD by **-33.4%** (excl. `#22`) across 31 sessions (`1,041` shell calls, `0` other tools) with zero downside.
2. **Make `resumeTicket: true` the default** (preserve existing commits ahead of the integration branch on retry; offer an explicit `--fresh` / `--reset-ticket` flag only when a clean slate is actually wanted). It cut retry waste in half (`47.8% → 22.8%`) despite 8 overnight timeouts.
3. **Keep adversarial Staff+ review prompts, minimal-diff fix rounds, executable ESLint guardrails, and structure-aware `fast-check` PBT** as permanent defaults—for **+$0.53** extra nominal USD, they turned offline-green theater into empirical bug hunting.

### Drop
- **Filename-regex config guardrails:** Never use string matching on ticket prose to block config or script edits. If I ever want a fast pre-verifier semantic gate, it should be a **System 1 classifier** (e.g., Jev by `typesafe.ai`) over `(ticketText, configDiff)`—otherwise let System 2 Verifiers judge it.

### Fix Next (Bringing Merged-Only Verifier Cost Down)
1. **Add a short Round-1 Builder self-check:** Most of Run 2's verifier spend came from tickets taking 4 rounds because the Builder skipped edge-case and generator checks on the first pass. A concise pre-commit checklist can collapse 4-round tickets to 1–2 rounds without weakening verification.
2. **Watch cache-write pricing on verifier models:** Total tokens can be misleading when an Anthropic-adapter verifier charges `$0.20/1M` for cache writes vs. `$0.003/1M` for DeepSeek cache reads.
3. **Raise the verifier idle timeout from `600 s` to `1200 s`:** Eliminates overnight timeouts during deep mutation harnesses and Chromium probes.
4. **Isolate A/B benchmarks with a local mirror and clean up background processes before host E2E:** Prevents both remote git-history leakage and orphaned preview-server port conflicts.
