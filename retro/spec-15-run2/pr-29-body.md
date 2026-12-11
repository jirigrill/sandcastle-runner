## Summary

Mountain Panorama v1 turns a browser tab on a monitor or TV into a passive, ČT Sport *Panorama*-style broadcast: it cycles a curated `Catalog` of 14 verified Czech HLS `Spot`s across Krkonoše, Krušné hory, Jeseníky, and Beskydy behind a Czech lower-third `Overlay` with live ČHMÚ `Conditions`, while a self-hosted `Soundtrack` plays continuously. This PR replaces the legacy JPEG frame skeleton with the complete v1 Vanilla TypeScript + Vite SPA, stateless Cloudflare Worker `/api/conditions` proxy, offline Chromium Playwright smoke suite, and Workers with Static Assets deployment config.

```mermaid
flowchart LR
    Catalog["14-Spot Catalog\n(src/catalog.ts)"] --> Viewer["ViewerController\n20 s dwell · 7 s preload\n900 ms crossfade"]
    Viewer --> Video["Dual hls.js VideoSlots\nmuted · 8 s start / 5 s stall\n5→15→30 min cooldown"]
    Viewer --> CondClient["Conditions Pre-fetch\n(src/viewer/conditions.ts)"]
    CondClient -->|GET /api/conditions| Worker["Cloudflare Worker\n(src/worker.ts → src/api/)"]
    Worker -->|10m & 1h JSON\nPrague-date + prev-day 404| CHMI["ČHMÚ Open Data"]
    Viewer --> Overlay["Czech Variant A Overlay\nin-place updates · honest omission"]

    Soundtrack["SoundtrackController\n(independent loop)"] --> Bag["Lossless ShuffleBag\nno back-to-back repeats"]
    Soundtrack --> Audio["HtmlAudioPlayer\n2.5 s crossfade · gesture unlock"]
    Audio --> MP3["3× CC BY 4.0 MP3\n(public/audio/, 1.01 MB)"]
```

Every domain module talks exclusively through injected seams in `src/contracts.ts` (`FetchFn`, `Rng`, `VideoSlotFactory`, `SoundtrackPlayer`), so all timing, failover, parsing, and shuffle logic is verified in Pure Node with zero network. Keeping `SoundtrackController` completely outside the `ViewerController` failure path ensures camera switches and total camera outages never interrupt the ambient music.

---

## Live Preview (Run 2 via `wrangler dev`)

Captured against live Czech mountain HLS feeds and the live `/api/conditions` Cloudflare Worker in Chromium (`--autoplay-policy=user-gesture-required`):

![Live Spot transition from Lysá hora to Dvoračky Panorama](https://raw.githubusercontent.com/jirigrill/mountain-panorama/assets/pr-29/live-transition.gif)

*Clicking anywhere dismisses the Czech autoplay hint pill (`Kliknutím povolíte hudbu na pozadí`), unlocks the ambient soundtrack, and the viewer smoothly crossfades from Lysá hora (Rokytnice n. J.) to Dvoračky Panorama with the 2 px dwell hairline and staggered Variant A lower-third.*

| Initial boot (live HLS + Czech Overlay + autoplay pill) | Next Spot after crossfade (Dvoračky Panorama) |
|---|---|
| ![Initial live boot on Lysá hora](https://raw.githubusercontent.com/jirigrill/mountain-panorama/assets/pr-29/live-boot.png) | ![Next Spot Dvoračky Panorama](https://raw.githubusercontent.com/jirigrill/mountain-panorama/assets/pr-29/live-next-spot.png) |

---

## Evidence

### Why the delivered features work

- **Live HLS cycling, crossfades & 24/7 fault tolerance:** The viewer preloads the next `Spot` 7 s before the 20 s dwell ends, commits the 900 ms crossfade only after standby `onLive`, and tears down outgoing `hls.js` instances cleanly with zero timer/DOM leaks. Dead streams are skipped invisibly after an 8 s startup timeout, stalled playback (including Chromium MSE `waiting` stalls) triggers early switch after 5 s, failing `Spot`s back off along bounded `5 → 15 → 30 min` cooldowns, and total outage displays `Připojování ke kamerám z hor…` with `15 → 30 → 60 s` backoff plus immediate browser `online` recovery.
- **Stateless ČHMÚ `/api/conditions` proxy & Czech Variant A Overlay:** `handleApiRequest` validates `Spot`/station pairs against the shared `Catalog`, fetches 10-minute (`T`, `F`/`Fprum`, `SCEa`) and hourly (`ww`) ČHMÚ Open Data files using Prague local dates with an automatic previous-day fallback on 404 (fixing the UTC-midnight rollover window), enforces per-kind freshness and a shared 8 s abort budget across both headers and body reads, and degrades gracefully to empty `Conditions` on upstream faults. In the browser, late `Conditions` and minute clock ticks update the lower-third in place without replaying entrance animations, and missing/stale metrics or `0 cm` snow are omitted honestly with no placeholders.
- **Continuous self-hosted Soundtrack:** Three curated CC BY 4.0 tracks (`public/audio/*.mp3`, ~1.01 MB total, attributed in `CREDITS.md`) cycle endlessly through a deterministic `Rng`-injected shuffle bag that guarantees no back-to-back repeats even across reshuffles or transient preload failures, with a 2.5 s audible crossfade and synchronous gesture-unlock handling when browser autoplay is blocked.
- **Single-project Cloudflare Workers deployment & documentation:** `wrangler.jsonc` serves both the Vite static SPA (`dist/` including audio assets) and `/api/*` Worker routes (`run_worker_first`) with zero secrets; `README.md` documents local development, verification, Cloudflare Git deployment, and manual `pnpm run deploy` fallback.

### Automated & live verification

```text
$ pnpm verify        # tsc --noEmit && eslint . --max-warnings 0 && vitest run
Test Files  11 passed (11)
     Tests  102 passed (102)   # includes 8 seeded fast-check property tests
  Duration  3.33s total (Vitest 505ms, 100% offline Pure Node)

$ pnpm test:e2e      # Chromium Playwright against vite preview (100% page.route() offline)
  4 passed (14.9s)   # boot + Czech Overlay, in-place Conditions, Spot switch teardown, outage + autoplay pill

$ wrangler dev       # Live smoke check against real ČHMÚ Open Data
  GET /                                         → HTTP 200 (639 B)
  GET /api/conditions?spot=lysa-hora-rokytnice  → HTTP 200 {"temperatureC":-8.1,"wind":"6,5 m/s","snowDepthCm":38,...}
  GET /api/conditions?spot=invalid              → HTTP 400 {"error":"unknown_spot"}
```

**Verification limits:** Automated CI (`pnpm verify` and `pnpm test:e2e`) is 100% zero-network and deterministic — recorded ČHMÚ fixtures, fake `VideoSlot`/`SoundtrackPlayer` doubles, seeded `Rng`, Vitest fake timers, and Playwright `page.route()` mocks stand in for external services. Actual Cloudflare production deploy, long-running 24/7 soak stability, and third-party HLS stream licensing/uptime remain manual checks.

---

## Merge Danger

**Door:** One-way. The broad scope of this PR — a 0 → 100 % rewrite replacing the legacy JPEG scaffold with a full Vite HLS SPA, Cloudflare Worker `/api/conditions` proxy, continuous soundtrack, and deployment pipeline — makes it a foundational architectural shift rather than an isolated, low-risk toggle.

**Blast Radius:** Global. Replaces the entire application surface across the repository; any regression affects every `Spot` in the passive broadcast.

**Binary assets:** Adds three replaceable CC BY 4.0 MP3 `Track`s in `public/audio/` (`hrebenova-pohoda.mp3` 289 KB, `lanovka-bossa.mp3` 337 KB, `snezna-kava.mp3` 385 KB — ~1.01 MB total, attributed in `CREDITS.md`), plus small offline E2E fixtures (`silent.mp3` 20 KB, 6× `.m2ts` ~36 KB). Preview screenshots and GIF above live on a separate orphan branch (`assets/pr-29`) so they do not bloat `main`.

Closes #15
Closes #16
Closes #17
Closes #18
Closes #19
Closes #20
Closes #21
Closes #22
Closes #23
