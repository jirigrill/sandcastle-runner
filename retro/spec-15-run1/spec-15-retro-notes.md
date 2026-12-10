# Spec #15 Retro Notes (for `/retro` after completion)

## Focus item requested by user
Examine **issue #18** (Soundtrack) in detail and evaluate improvements to the `sandcastle-runner` implementation pipeline based on why #18 required 3+ rounds across two runs while #19, #20, and #21 completed in 1–2 rounds.

## Observations to analyze in `/retro`
1. **Why #18 churned for 3+ rounds:**
   - **Round 1 → 2:** Fundamental real-browser media pitfalls (`ended` vs `timeupdate` crossfade overlap, synchronous `audio.play()` inside gesture handler, load timeout, shuffle-bag race on in-flight preload).
   - **Round 2 → 3:** Residual standards & scope-creep defects (silent `catch` blocks violating `AGENTS.md`, `waitForCanPlay` leak on `destroy()`, and an internally inconsistent self-added network backoff/online-recovery contract that broke on all-preload-failure).
   - **Round 3 → 4:** Fixing Round 2 introduced/left synchronous gesture-unlock regression + `online` recovery skipped while a Track was still playing + dead exports/duplication.
2. **Pipeline questions to investigate:**
   - **Spec / ticket clarity:** Did #18 lack concrete browser-media constraints (like synchronous gesture unlock & near-end crossfade trigger), causing Builder to discover them iteratively via Verifier rejections?
   - **Scope creep in fix rounds:** When Builder adds extra resilience machinery (backoff + `NetworkStatus`), Verifiers then audit that machinery's edge cases, multiplying rounds. Should the Builder prompt discourage unrequested abstractions in fix rounds?
   - **Deterministic gate / lint gap:** Silent `catch` blocks (`AGENTS.md` rule) repeatedly caused full verifier round-trips. Could an ESLint rule (`no-empty` / custom check) or deterministic gate catch them before Verifiers even run?
   - **Resume / worktree preservation:** Stopping mid-ticket (#18 at Round 3) currently resets `ticket/18` back to `integration/spec-15` on next resume (`ticket-pipeline.ts:66`), losing 3 rounds of work. Should `sandcastle-runner` optionally support resuming an in-progress ticket branch or checkpointing?
   - **Verifier model lessons:**
     - `glm-5.3-flash`: rubber-stamped 3/3 failing rounds with 0 issues.
     - `mimo-v2.6-flash`: hung for >10 min in silent reasoning (reproduced directly in `opencode`), causing 2/2 `idleTimeoutSeconds` failures.
     - `hy4-flash` + `qwen3.8-flash`: fast, independent, both caught real bugs and fact-checked each other effectively in debate (e.g., WMO 4677 on #19, mid-dwell overlay rebuild on #21, preload exhaustion on #18).

5. **Live `/api/conditions` 502 Bad Gateway due to ČHMÚ daily file lag / UTC rollover (not caught by offline tests):**
   - `src/api/conditions.ts` only fetches today's UTC date (`10m-<station>-YYYYMMDD.json` / `1h-...`) with no fallback to yesterday's file.
   - On `2026-12-08`, `opendata.chmi.cz` returned `404` for `20261208` (latest published file was `20261207`, `last-modified: Mon, 07 Dec 2026 15:03:05 GMT`) — the same failure also occurs every day around `00:00–01:05 UTC` before the first hourly batch is published.
   - Why tests missed it: `pnpm verify` uses static `20261207` fixtures with `vi.setSystemTime("2026-12-07")`; `pnpm test:e2e` intercepts `/api/conditions` via `page.route()` against `vite preview` (no Worker); `#19` was built on `2026-12-07` when `20261207` files existed live; `#23` only tested `wrangler deploy --dry-run` and 4xx routes, not a live `wrangler dev` happy-path probe.
   - Retro takeaway: consider adding a yesterday-date fallback + freshness check for date-partitioned upstreams, and an optional non-CI live smoke check for external API proxies.

6. **Final branch review & Playwright sandbox friction (resume run):**
   - **Final review 600 s idle timeout:** Both final verifiers spawned parallel `Standards` + `Spec` subagents on the full 8-ticket diff; `qwen3.8-flash` hit `AgentIdleTimeoutError` (600 s) while waiting on subagents. Raising `idleTimeoutSeconds: 1200` for final review (`sandcastle-runner` commit `54328ad`) resolved it cleanly and the debate caught 4 real issues (unauthorized `tsconfig.json`/`eslint.config.js` edits, Soundtrack silent-gap, frozen dwell hairline, duplicated conditions helpers).
   - **Playwright browser cache isolation:** `#22` Builder installed Chromium inside its ephemeral Seatbelt sandbox `$HOME`, so host-side `pnpm test:e2e` at the end of `run-spec.ts` failed until `pnpm exec playwright install chromium` was run on the host (and final-review verifiers inside Seatbelt also couldn't see `~/Library/Caches/ms-playwright`).
   - **#18 `## Implementation notes` worked:** Appending verifier findings directly to issue #18's body cut #18 down to 2 clean rounds on resume.

7. **PR #28 body quality & `pr/SKILL.md` gaps (large spec-level integration PRs):**
   - **Missing goal/context intro:** `pr/SKILL.md` ("Skip all preambles") fits small single-purpose PRs, but for an ~8.8k-line, 8-ticket integration PR, omitting a brief 2–3 sentence overview of what the PR achieves and replaces leaves reviewers without context.
   - **Visuals without companion prose:** `pr/SKILL.md` explicitly states *"Place each visual next to the short text it supports"*, which was missed — the file tree and Mermaid diagram had no short explanation of what happens in each component.
   - **Evidence too shallow:** Reporting only aggregate counts (`93 passed`, `3 passed`) does not prove that every requirement in Spec #15 and sub-issues `#16`–`#23` was implemented and verified; spec-level PRs should map requirements → concrete proof (including screenshots for UI changes) and explicitly call out verification limits (e.g., offline-only mocks vs live ČHMÚ/HLS).
   - **Oversimplified Merge Danger:** Calling it purely `Two-way` / `Moderate` understated both the **one-way git-history cost** (~12.6 MB of binary MP3s in `public/audio/` remain in git history even after `git revert`) and the **repo-wide** architectural replacement (100% of app code replaced, even if operational risk is low pre-launch).
