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
