Closes #15, #16, #17, #18, #19, #20, #21, #22, #23.

## Summary

```text
src/
├── catalog.ts                 # Static typed Catalog of 14 Czech mountain HLS Spots
├── contracts.ts               # Domain types + injectable seams (FetchFn, Rng, VideoSlotFactory, SoundtrackPlayer)
├── viewer/viewer.ts           # Dual-slot HLS cycling (20 s dwell, 7 s preload, 900 ms crossfade), StreamHealth, outage recovery
├── video/hls-video-slot.ts    # Muted hls.js <video> slot adapter with deterministic teardown
├── api/conditions.ts          # Stateless ČHMÚ Open Data /api/conditions Worker proxy (s-maxage=600, stale-while-revalidate=120)
├── conditions/                # On-demand Conditions pre-fetch client, shared parsing, freshness rules
├── soundtrack/                # Lossless ShuffleBag, SoundtrackController, curated CC BY 4.0 Tracks (public/audio/*.mp3)
├── audio/html-soundtrack-player.ts # 3-deck HTMLAudioElement crossfade (~2.5 s) + synchronous gesture unlock
├── ui/                        # Czech Variant A Overlay (omits unavailable metrics), outage screen, autoplay hint pill
└── worker.ts                  # Cloudflare Workers with Static Assets entry (/api/conditions -> proxy, else SPA assets)
```

```mermaid
flowchart LR
    Catalog["14-Spot Catalog"] --> Viewer["ViewerController (20 s dwell / 7 s preload / 900 ms crossfade)"]
    Viewer --> Video["Dual hls.js VideoSlots (muted)"]
    Viewer --> Health["StreamHealth (8 s start / 5 s stall / 5-15-30 m cooldown / outage)"]
    Viewer --> Cond["ConditionsClient -> /api/conditions (ČHMÚ)"]
    Cond --> Overlay["Czech Variant A Overlay"]
    Soundtrack["SoundtrackController (ShuffleBag + 3-deck crossfade)"] --> Audio["public/audio/*.mp3 (CC BY 4.0)"]
```

## Evidence

- **Before (`main`):** Static JPEG webcam skeleton (`data/webcams.json`, `src/webcam/`, `src/image/`, `src/player/`) with no Vite SPA, no HLS video playback, no ČHMÚ Conditions proxy, no self-hosted Soundtrack, no Playwright E2E suite, and no Cloudflare Workers deployment config.
- **After (`integration/spec-15`):**
  - `pnpm verify` (`tsc --noEmit && eslint . && vitest run`) — zero-network, pure Node:
    ```text
    Test Files  12 passed (12)
         Tests  93 passed (93)
      Duration  410ms
    ```
  - `pnpm test:e2e` (`playwright test --config tests/e2e/playwright.config.ts`) — offline Chromium against freshly built `vite preview`:
    ```text
    ✓ 1 [chromium] › shows the Czech total-outage screen and hides the autoplay hint on the first gesture (968ms)
    ✓ 2 [chromium] › switches Spots, tears down the outgoing video, and keeps video muted (21.6s)
    ✓ 3 [chromium] › boots without errors and renders the Czech Overlay with honest metric omission (1.5s)
    3 passed (25.6s)
    ```
  - `wrangler deploy --dry-run` verified bundling `src/worker.ts` with Static Assets (`dist/` + `public/audio/*.mp3`, zero secrets).

## Merge Danger

**Door:** Two-way

Standard feature branch merge into `main`; no database migrations, no persisted state, and no secrets. Rolling back is a single `git revert`.

**Blast Radius:** Moderate

Replaces the legacy JPEG scaffold (`data/webcams.json`, `src/image/`, `src/webcam/`, `src/player/`) with the v1 Vite SPA + Cloudflare Worker architecture and adds ~12.6 MB of self-hosted CC BY 4.0 MP3 assets in `public/audio/` (attributed in `CREDITS.md`).
