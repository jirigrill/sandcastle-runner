## Summary

Mountain Panorama v1 turns a browser tab on a monitor or TV into a passive, ČT Sport *Panorama*-style broadcast: it cycles a curated `Catalog` of 14 verified Czech HLS `Spot`s across Krkonoše, Krušné hory, Jeseníky and Beskydy, showing each `Spot`'s live `VideoFeed` behind a Czech lower-third `Overlay` with on-demand `Conditions` while a self-hosted `Soundtrack` plays continuously. This single integration PR delivers all eight Spec #15 tickets across both milestones: the pure, offline-testable domain rewrite (dual-slot HLS playback, `StreamHealth` timeouts/cooldowns, full `Overlay`, shuffle-bag `Soundtrack`), a stateless ČHMÚ `/api/conditions` Worker proxy, an offline Chromium smoke suite, and Cloudflare Workers with Static Assets deployment plus docs. The legacy JPEG frame pipeline and its fixtures are removed in favour of HLS-only `VideoFeed`s.

The file tree maps each ticket to its owning module; domain logic talks only through the injected seams in `contracts.ts`, so the DOM layer in `main.ts` merely renders `ViewerState` snapshots:

```text
src/
├── catalog.ts               # static, region-ordered Catalog of 14 HLS Spots          (#16)
├── contracts.ts             # domain types + seams (FetchFn, Rng, VideoSlot, SoundtrackPlayer)
├── viewer/viewer.ts         # dual-slot cycling, StreamHealth timeouts/cooldowns     (#17, #20)
├── viewer/conditions.ts     # on-demand Conditions pre-fetch before each switch     (#21)
├── ui/overlay.ts            # Czech Variant A Overlay, graceful metric omission     (#16, #21)
├── video/hls-video-slot.ts  # HLS-only VideoSlot (hls.js), ~900 ms crossfade         (#17)
├── api/chmi.ts              # pure ČHMÚ Open Data parser
├── api/conditions.ts        # handleApiRequest: stateless /api/conditions handler    (#19)
├── worker.ts                # thin Cloudflare Worker entry point                    (#19, #23)
├── audio/                   # Soundtrack: shuffle bag, preload, crossfade, unlock   (#18)
├── format.ts                # Czech formatting (elevation, tabular metrics)
└── main.ts                  # thin DOM renderer over ViewerState snapshots
```

This boundary matters because every requirement — tour order, dwell, stalls, cooldowns, weather parsing, shuffle — is verifiable in Pure Node without a browser or network.

The two runtime loops are independent by design, so camera switches and camera outages never restart the music:

```text
Viewer (20 s dwell loop)
  standby VideoSlot.load(next Spot) at T-6–8 s
    onLive           → prefetch Conditions → ~900 ms crossfade → Overlay re-render
    onStall / 8 s    → StreamHealth = unavailable → cooldown 5→15→30 min → skip
  all unavailable/offline → totalOutage → backoff 15→30→60 s / online retry
Soundtrack (independent loop, muted VideoFeeds)
  shuffle bag → preload/verify Track → ~2–3 s crossfade → skip failed Track
  autoplay blocked → Czech hint pill → unlock on first gesture
```

Keeping `Soundtrack` outside the viewer failure path is what satisfies the "calm during total outage" requirement.

## Evidence

- **#16 — Bootstrap Vite SPA, HLS seams, 14-Spot `Catalog`**
  **Before:** legacy JPEG-era webcam `catalog`/`data/webcams.json`, `jpeg-js` decoder, no HLS model.
  **After:** static typed `Catalog` of 14 `Spot`s in fixed region order; `tests/catalog.test.ts` 2/2 passed; `tsc --noEmit` + `eslint . --max-warnings 0` clean.
- **#17 — Dual-slot HLS cycling, 900 ms crossfade, 20 s dwell**
  **Before:** single-slot `webcam/cycler.ts`, no preload/crossfade/dwell state.
  **After:** `tests/viewer.test.ts` 11/11 + `tests/hls-video-slot.test.ts` 4/4 passed (ordering, dwell, standby preload, crossfade/commit, teardown).
- **#18 — Continuous self-hosted `Soundtrack`**
  **Before:** no `Soundtrack`, no `Track` shuffling, no autoplay handling.
  **After:** `tests/shuffle-bag.test.ts` 8/8 + `tests/soundtrack.test.ts` 14/14 + `tests/soundtrack-manifest.test.ts` 2/2 passed (bag exhaustion/reshuffle without back-to-back repeats, preload/skip, crossfade, blocked→unlock).
- **#19 — Stateless ČHMÚ `/api/conditions` proxy**
  **Before:** no `/api/conditions`, no recorded ČHMÚ fixtures, no edge caching contract.
  **After:** `tests/api-conditions.test.ts` 24/24 passed against recorded 10 m/1 h ČHMÚ JSON (temperature, wind, `SCEa` snow depth, condition, freshness, cache headers, invalid/partial/upstream-404 handling) via pure `handleApiRequest(request, deps)`.
- **#20 — `StreamHealth` timeouts, cooldowns, outage recovery**
  **Before:** no startup/stall timeouts, no cooldown or outage state.
  **After:** `tests/viewer-health.test.ts` 13/13 passed (8 s standby startup skip, 5 s stall early switch including MSE waiting stalls, 5→15→30 min cooldown/recovery, 15→30→60 s outage backoff + `online` retry, bounded maps).
- **#21 — On-demand `Conditions` pre-fetch + full Czech Variant A `Overlay`**
  **Before:** minimal three-field `Overlay`; no Czech telemetry, no omission rules.
  **After:** `tests/viewer-conditions.test.ts` 11/11 + `tests/overlay.test.ts` 9/9 passed (`1 312 m n. m.` formatting, tabular metrics, `LIVE` badge, strict omission of missing metrics and `null`/`0` cm snow; identity keeps playing when weather fails).
- **#22 — Offline Chromium Playwright smoke suite**
  **Before:** no `pnpm test:e2e`, no browser coverage.
  **After:** `pnpm test:e2e` → `4 passed (14.9s)`: boot with zero errors + Czech `Overlay`, late `Conditions` in place without replaying entrance, outgoing `<video>` removed and all videos muted on switch, Czech outage screen + gesture-dismissed autoplay hint.
- **#23 — Cloudflare Workers Static Assets deploy + docs**
  **Before:** no `wrangler.jsonc`, no deploy script, no `CREDITS.md`.
  **After:** `tests/deployment.test.ts` 4/4 passed; `wrangler.jsonc` (zero secrets, pinned `*.workers.dev` target), `pnpm deploy`, `README.md` + `CREDITS.md` with CC BY 4.0 `Track` attributions.

Consolidated offline verification (`pnpm verify` = typecheck + lint + test):

```text
Test Files  11 passed (11)
     Tests  102 passed (102)
  Duration  450ms   # < 5 s budget
$ pnpm typecheck && pnpm lint && pnpm test   → all clean
$ pnpm test:e2e                               → 4 passed (14.9s)
```

**Verification limits:** all verification is 100% zero-network and deterministic. Live Czech HLS hosts and the live ČHMÚ Open Data endpoint are never contacted in CI — recorded ČHMÚ JSON fixtures, fake `VideoSlot`/`SoundtrackPlayer` doubles, deterministic `Rng`, Vitest fake timers, and Playwright `page.route()` interception (dummy HLS, silent MP3, mocked `/api/conditions`) stand in for them. Real autoplay-policy behaviour, actual `wrangler deploy`, manual deploy fallback, stream licensing/availability, visual legibility across the room, and 24/7 soak are not exercised in CI and remain manual checks.

## Merge Danger

**Door:** One-way. Code, config and docs are cheap to revert, but the PR commits three self-hosted MP3 `Track`s to git history; a plain `git revert` leaves those blobs in history permanently, and truly removing them requires a history rewrite and force-push.

**Blast Radius:** Global. This replaces the entire JPEG-era viewer with HLS-only playback, adds a new `/api/conditions` Worker and deploy config, so any regression affects every `Spot` in the passive broadcast; the upside is that rollback of everything except the committed binaries is low-cost.

**Binary assets:** Yes. Added to git: `public/audio/hrebenova-pohoda.mp3` (288,643 B), `public/audio/lanovka-bossa.mp3` (336,500 B), `public/audio/snezna-kava.mp3` (384,565 B) — ~1.01 MB total, CC BY 4.0 originals documented in `CREDITS.md`/`README.md`. Also added as offline test fixtures: `tests/e2e/fixtures/audio/silent.mp3` (20,393 B) and six `.m2ts` HLS segments (~35.7 KB). The legacy `fixtures/{bright,corrupt,dark}.jpg` binaries are deleted from the tree but remain in prior history. These blobs bloat the repository irreversibly through normal reverts; licensing is clean (self-created, attributed), but size/reversibility is the one-way aspect.

Closes #15
Closes #16
Closes #17
Closes #18
Closes #19
Closes #20
Closes #21
Closes #22
Closes #23
