# Spec #15 — Run 2 Experiment Manifest

- **Created:** 2026-12-10
- **Tag:** `experiment/spec-15-run2-start`
- **Baseline (Run 1):** `baseline/spec-15-run1` (`mountain-panorama@0a78a88`, `sandcastle-runner@54328ad`, PR #28)

## Frozen Starting State

| Component | Commit / Version | Notes |
|---|---|---|
| `mountain-panorama` (`main`) | `6ce5e63` | Includes Phase 2 (`M1` ESLint guardrails + trimmed `AGENTS.md`, `M2` CI `verify.yml`, `M3` `fast-check@4.11.0` + structure-aware `CODING_STANDARDS.md`). Offline `pnpm verify`: 4/4 pass in <2s. |
| `sandcastle-runner` (`main`) | `2ae8987` (+ this manifest) | Includes Phase 0 (`--builder-shell-only`), Phase 1 (`R1`–`R5`, `S1` prompt), Phase 3 plan record. `pnpm typecheck`: pass. |
| Global skills | `pr/SKILL.md` (176L), `retro/SKILL.md` (45L), `retro/CUSTOM_PLAYBOOK.md` (42L) | `S1` large-PR rules + `S2` custom retro playbook. |
| Playwright host cache | `~/Library/Caches/ms-playwright` | `chromium-1255`, `chromium_headless_shell-1255`, `ffmpeg-1013` present. |

## Issue Hygiene (`jirigrill/mountain-panorama`)

All Spec #15 issues remain `OPEN` and unmodified since `2026-12-08T10:35:17Z–19Z` (identical to the completed Run 1 spec):

| Issue | State | `updatedAt` | Body Length | A/B Note |
|---|---|---|---|---|
| `#15` | OPEN | `2026-12-08T10:35:18Z` | 21618 | Parent Spec |
| `#16` | OPEN | `2026-12-08T10:35:18Z` | 2327 | Bootstrap v1 Vite SPA, HLS seams, 14-Spot Catalog |
| `#17` | OPEN | `2026-12-08T10:35:18Z` | 2101 | Dual-slot HLS cycling, 900 ms crossfade, 20 s dwell |
| `#18` | OPEN | `2026-12-08T10:35:19Z` | 3960 | Unchanged from completed Run 1 wording |
| `#19` | OPEN | `2026-12-08T10:35:17Z` | 2005 | Unchanged — tests whether `R5` + `M3` catch ČHMÚ UTC-rollover 502 |
| `#20` | OPEN | `2026-12-08T10:35:18Z` | 2588 | StreamHealth timeouts, cooldowns, outage recovery |
| `#21` | OPEN | `2026-12-08T10:35:18Z` | 2191 | On-demand Conditions pre-fetch & Czech Overlay |
| `#22` | OPEN | `2026-12-08T10:35:19Z` | 1942 | Offline Chromium Playwright smoke suite (`pnpm test:e2e`) |
| `#23` | OPEN | `2026-12-08T10:35:19Z` | 1875 | Cloudflare Workers Static Assets deployment & README |

## Run 2 Configuration & Isolation Rules

- **Clone isolation (anti git-history leakage):** Run in a dedicated `--single-branch --branch main` clone (`/Users/jirigrill/Developer/mountain-panorama-run2`) with zero `integration/spec-15`, `baseline/spec-15-run1`, or `ticket/*` refs in `.git`.
- **Integration branch:** `integration/spec-15-run2` (keeps `integration/spec-15` and PR #28 untouched).
- **Builder:** `opencode-go/deepseek-v4.1-flash` with `--builder-shell-only` (enabled per Phase 0 verdict: `-31.1%` Builder total tokens).
- **Verifiers:** `opencode-go/hy4-flash,opencode-go/qwen3.8-flash` (full toolset including `websearch`/`webfetch`).
- **Run integrity:** Do not edit `sandcastle-runner` or prompts during Run 2; classify and count any failures/timeouts rather than discarding them.

## Planned Launch Command

```bash
pnpm --dir /Users/jirigrill/Developer/sandcastle-runner run:spec -- \
  --repo /Users/jirigrill/Developer/mountain-panorama-run2 \
  --spec 15 \
  --integration integration/spec-15-run2 \
  --builder-shell-only
```

## Execution Record & Deviations (2026-12-10 → 2026-12-11)

- **Final result:** `integration/spec-15-run2` (`mountain-panorama@a437c18`, PR #29 Ready for Review, 8/8 tickets merged, `pnpm verify` 102/102 in 3.33 s, `pnpm test:e2e` 4/4 in 14.9 s, live `wrangler dev` `/api/conditions` → HTTP 200 OK).
- **Deviation 1 — Attempt 1 aborted (Remote Git-History Leakage):** At +6 min, `#16` R1 `shell`-only Builder ran `git ls-remote --heads origin` and `git fetch origin integration/spec-15` from GitHub, copying Run 1 verbatim. Attempt 1 was aborted and archived under `aborted-attempt-1-remote-leakage/`. With user approval, `mountain-panorama-run2` was recreated from a clean local bare mirror (`/Users/jirigrill/Developer/mountain-panorama-run2-origin.git`, containing only `main`, `research/*`, `prototype/*`, `docs/v1-planning-foundation`; `pushurl` pointed to GitHub with `GH_REPO=jirigrill/mountain-panorama`). Zero leakage verified in Clean Run 2.
- **Deviation 2 — `R2` (`checkConfigGuardrail`) removed mid-run with user approval:** `#23` exhausted all 4 rounds in a deterministic Catch-22 (`R2` blocked `"deploy"` in `package.json#scripts` because the ticket text lacked the literal string `"package.json"`, while Verifiers rejected R3 when `"deploy"` was removed; `#22` `"test:e2e"` faced the same deadlock). After explicit user approval, `checkConfigGuardrail` was removed from `src/ticket-pipeline.ts` so `#22`, `#23`, `final-review`, and `pr-body` could complete. All 4 wasted `#23` rounds (34.2 m wall, 5.99M tokens) remain fully counted in `metrics-run2.json` / `metrics-run2.md`.
- **Resumes & timeouts:** 8× `AgentIdleTimeoutError (600 s)` across `#18`, `#19`, `#20`, `#22` + 1× orphaned port 4173 conflict before final `pnpm test:e2e`. Resumed with `R4` (`--resume-ticket`), cutting overall waste from 47.8 % (Run 1) to 22.8 % (Run 2).
