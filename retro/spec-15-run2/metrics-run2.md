# Run 2 Metrics & A/B Comparison — Spec #15 / PR #29 vs. Run 1 / PR #28

- **Run 2 branch / PR:** `integration/spec-15-run2` (`mountain-panorama@a437c18`, PR #29, Ready for Review)
- **Baseline (Run 1):** `baseline/spec-15-run1` (`mountain-panorama@0a78a88`, `sandcastle-runner@54328ad`, PR #28)
- **Raw dataset:** `metrics-run2.json` (parsed from 112 exported OpenCode sessions in `~/.local/share/opencode/sandcastle-sessions/` for Clean Run 2 + 4 sessions from aborted Attempt 1 remote leakage + `run2-stdout.log` + `git log main..integration/spec-15-run2`).

> **Metodická poznámka a odchylky běhu (A/B hygiena):**
> 1. **Pokus 1 (6.3 min, 4 sessions, 4.40M tok — zrušen):** Přes `--single-branch` lokální klon si `shell`-only Builder na `#16` R1 spustil `git ls-remote --heads origin` a `git fetch origin integration/spec-15` z GitHubu a zkopíroval Run 1 řešení 1:1. Pokus 1 byl okamžitě zastaven, archivován do `aborted-attempt-1-remote-leakage/` a nahrazen čistým lokálním bare mirrorem bez `integration/spec-15` (ověřená 0 leakage v čistém Run 2).
> 2. **Hotfix `R2` (`checkConfigGuardrail`) uprostřed běhu se souhlasem uživatele:** Deterministický config-guardrail způsobil **Catch-22 deadlock** na `#23` (vyčerpal 4/4 kola: R1, R2, R4 zablokovány kvůli `"deploy"` skriptu bez doslovného řetězce `"package.json"` v textu ticketu; R3 bez skriptu zamítnuto Verifiery za nesplnění AC #2) a hrozil stejným deadlockem na `#22` (`"test:e2e"`). Po schválení uživatelem byl `checkConfigGuardrail` odebrán z `src/ticket-pipeline.ts` a zbývající `#22` + `#23` + `final-review` + `pr-body` doběhly čistě. Všechna 4 ztracená kola `#23` (34.2 min wall, 5.99M tok) zůstávají **plně započítána** v metrikách Run 2.
> 3. **Timeouty a `R4` (`--resume-ticket`):** Celkem 8× `AgentIdleTimeoutError (600 s)` (z toho 3× současně při krátké spánkové/síťové pauze 22:38–22:58) + 1× konflikt portu 4173 před finálním `pnpm test:e2e`. Díky `R4` (`--resume-ticket`) nebyly po timeoutu zahazovány hotové Builder commity na `#18`, `#19`, `#22` a `#23`, což snížilo podíl ztrát (waste %) na polovinu oproti Run 1.

---

## 1. Hlavní A/B srovnání — Run 2 vs. Run 1

| Metrika | Run 1 (`baseline/spec-15-run1`) | Run 2 (`integration/spec-15-run2`) | Delta |
|---|---:|---:|---:|
| **Celkem — Sessions (exportované)** | 90 | 112 | +24.4 % |
| **Celkem — Wall-clock (union intervalů)** | 283.3 m (4 h 43 m) | **285.9 m** (4 h 46 m) | +0.9 % |
| **Celkem — Agent-time** | 463.5 m (7 h 44 m) | **426.9 m** (7 h 07 m) | **-7.9 %** |
| **Celkem — Total tokens** | 130.76M | **108.60M** | **-16.9 %** |
| **Celkem — Uncached tokens (`in+out+reas+cw`)** | 10.20M | 12.66M | +24.1 % |
| **Celkem — Output / Reasoning** | 760.9k / 1,170.5k | 1,132.6k / 1,007.5k | +48.8 % / -13.9 % |
| **Celkem — Cache read** | 120.56M | **95.94M** | **-20.4 %** |
| **Merged-only — Wall-clock / Agent-time** | 193.3 m / 241.9 m | 251.3 m / 329.6 m | +30.0 % / +36.3 % |
| **Merged-only — Total / Uncached tokens** | 76.81M / 5.74M | 84.85M / 10.36M | +10.5 % / +80.5 % |
| **Waste % (Retries/Aborted — Agent-time)** | 47.8 % (221.5 m) | **22.8 %** (97.3 m) | **-25.0 p.b. (>2× méně)** |
| **Waste % (Retries/Aborted — Total tokens)** | 41.3 % (53.95M) | **21.9 %** (23.75M) | **-19.4 p.b. (~2× méně)** |
| **Builder (`deepseek-v4.1-flash`, All) — Agent-time** | 273.4 m (24 ses) | **159.3 m** (31 ses) | **-41.7 %** |
| **Builder (`deepseek-v4.1-flash`, All) — Total tokens** | 95.55M | **40.50M** | **-57.6 %** |
| **Builder tool calls (`--builder-shell-only`)** | plná sada nástrojů | **100 % `shell` (`1,041× shell`, 0 ostatních)** | path check PASS |
| **Verifieři + Debate + Consensus (All) — Total tok** | 35.17M (189.4 m) | 68.02M (267.0 m) | +93.4 % (+41.0 %) *(efekt `R5` + `qwen3.8-flash`)* |
| **Final-review false positives** | několik style/nitpick nálezů | **0 false positives** (6 reálných integračních bugů ve 2 průchodech) | výrazně vyšší signál |
| **Live `wrangler dev` `/api/conditions` (`#19`)** | **502 Bad Gateway** (UTC-rollover bug) | **200 OK** (reálná data ČHMÚ: `-8.1 °C`, `6,5 m/s`, `38 cm`) | **OPRAVENO (`R5` + `M3`)** |
| **`pnpm verify` (offline Pure Node)** | 93 testů, 0 PBT, ~410 ms | **102 testů, 8× seeded `fast-check` PBT**, 3.33 s total (Vitest 505 ms) | **+8 PBT**, <5 s budget |
| **`pnpm test:e2e` (offline Chromium)** | 3 passed (25.6 s) | **4 passed (14.9 s)** (vč. in-place Conditions bez replaye animace) | rychlejší + vyšší pokrytí |
| **Velikost diffu & binární MP3 assety** | 80 souborů, `+8861/-789`, 12.6 MB MP3 | **77 souborů, `+8744/-438`, 1.01 MB MP3** | kompaktnější, 12× menší MP3 |
| **PR body kvalita (`S1`)** | PR #28 (56 L, bez limitů ověření, „Two-way door“) | **PR #29** (95 L, úvodní kontext, popisky diagramů, Spec→důkaz + limity, **One-way door** pro 1.01 MB binárek) | 100 % shoda s `S1` |

---

## 2. Rozpad Run 2 po ticketech a fázích (Merged-only)

| Ticket / Fáze | Merge commit | Kola / Sessions (Merged) | Wall-clock | Agent-time | Total tokens | Uncached | Output | Reasoning | Cache read |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **#16** Bootstrap SPA + Catalog | `c4157c9` | 3R (3B, 4V, 2D, 1C) / 10 | 15.5 m | 19.6 m | 6.99M | 802.8k | 52.2k | 55.0k | 6.19M |
| **#17** Dual-slot HLS + crossfade | `8cad77d` | 1R (1B, 2V) / 3 | 10.2 m | 12.7 m | 3.73M | 346.3k | 31.6k | 54.3k | 3.39M |
| **#19** ČHMÚ `/api/conditions` | `8b56a3a` | 4R (4B, 8V, 6D, 3C) / 22 | 71.6 m | 85.3 m | 16.84M | 2,391.1k | 259.9k | 151.8k | 14.45M |
| **#21** Conditions prefetch + Overlay | `a7e80c3` | 2R (2B, 4V, 2D, 1C) / 9 | 20.6 m | 28.9 m | 8.35M | 924.3k | 78.3k | 81.0k | 7.42M |
| **#20** StreamHealth + cooldowns | `1f328bd` | 2R (2B, 4V, 2D, 1C) / 9 | 24.2 m | 31.6 m | 6.66M | 955.7k | 106.2k | 88.8k | 5.71M |
| **#18** Soundtrack + autoplay unlock | `5342a84` | 4R (4B, 8V, 6D, 3C) / 21 | 43.4 m | 62.5 m | 12.60M | 2,265.7k | 174.5k | 187.4k | 10.33M |
| **#23** Cloudflare Workers + README | `1606087` | 2R (2B, 2V) / 4 | 13.5 m | 15.7 m | 5.02M | 373.2k | 24.1k | 33.2k | 4.65M |
| **#22** Playwright E2E smoke | `7f87225` | 1R+MF (1B, 2V, 1MF) / 4 | 9.8 m | 14.1 m | 3.89M | 424.4k | 32.1k | 29.5k | 3.46M |
| **Final branch review** (2 průchody) | — | 4V + 4D + 2C / 10 | 30.6 m | 47.2 m | 17.44M | 1,647.9k | 157.7k | 69.8k | 15.80M |
| **Final fix** (2 průchody) | `a437c18` | 2 fix sessions / 2 | 11.2 m | 11.2 m | 3.24M | 189.6k | 15.5k | 25.8k | 3.05M |
| **PR body** (PR #29) | — | 1 session / 1 | 0.8 m | 0.8 m | 0.08M | 34.1k | 2.4k | 4.1k | 0.05M |
| **CELKEM (Merged-only)** | **36 commitů** | **95 sessions** | **251.3 m** | **329.6 m** | **84.85M** | **10.36M** | **934.5k** | **780.6k** | **74.49M** |

---

## 3. Ztráty na opakovaných / selhaných pokusech (Waste Breakdown)

| Ticket / Příčina | Klasifikace | Sessions | Wall-clock | Agent-time | Total tokens | Uncached |
|---|---|---:|---:|---:|---:|---:|
| **#19** (1. pokus 22:29–22:58) | Host-sleep / `AgentIdleTimeoutError` (600 s) | 1 | 9.1 m | 9.1 m | 3.54M | 182.4k |
| **#18** (před finálním resume 01:03) | 3× `AgentIdleTimeoutError` (600 s) v Builder/Debate | 5 | 32.0 m | 42.4 m | 11.88M | 1,224.3k |
| **#23** (4/4 kola před odebráním `R2`) | **Deterministický `R2` Catch-22 deadlock** (`package.json#scripts`) | 9 | 34.2 m | 37.1 m | 5.99M | 698.0k |
| **#22** (před finálním resume 09:13) | 2× `AgentIdleTimeoutError` (600 s) v R1 Builder / V2 po `</review>` | 2 | 8.7 m | 8.7 m | 2.34M | 198.4k |
| **CELKEM ZTRÁTA (Clean Run 2)** | **8× timeout + 1× `R2` deadlock** | **17** | **75.3 m** | **97.3 m** | **23.75M** | **2.30M** |
| *(Mimo Clean Run 2: Pokus 1)* | *Remote git-history leakage (`origin/integration/spec-15`)* | *4* | *6.3 m* | *8.3 m* | *4.40M* | *0.42M* |

---

## 4. Klíčová kvalitativní zjištění (co zafungovalo a co ne)

1. **`--builder-shell-only` (`R7`) — jasný vítěz:** Napříč všemi 31 Builder sessions (100 % `shell`, `1,041` volání, 0 jiných nástrojů) klesla spotřeba tokenů Builderu o **-57.6 %** (`95.55M` → `40.50M`) a čas Builderu o **-41.7 %** (`273.4 m` → `159.3 m`).
2. **`R5` (Adversarial Staff+ review) + `M3` (structure-aware `fast-check`) — skok v kvalitě kódu:**
   - Na `#19` Verifieři empiricky odhalili vakuózní PBT generátor (0/20 000 obálek), chybějící pokrytí rolloveru, nedotažený abort timeout přes `response.json()`, stale timestamps a neuzavřené non-ok bodies. Výsledek: **live `wrangler dev` `/api/conditions` vrátil `200 OK` s reálnými daty ČHMÚ** (Run 1: `502`).
   - Na `#18`, `#20`, `#21` a `final-review` chytili reálné liveness/concurrency bugy (standby stall freeze, shuffle-bag deadlock, `<audio>` element leak, zamrzající Overlay clock, replay vstupní animace, chybějící `waiting` listener pro Chromium MSE stall) při **0 false positives** ve `final-review`.
   - *Trade-off:* Hlubší Verifier review + mutační sondy zdvojnásobily tokeny Verifierů (`35.17M` → `68.02M`), ale díky obrovské úspoře na `shell`-only Builderu a polovičním ztrátám (waste) byl **celý Run 2 stále o -16.9 % levnější v celkových tokenech** a o **-7.9 % rychlejší v agent-time**!
3. **`R1` (Playwright cache) + `R4` (`--resume-ticket`) — vysoká praktická hodnota:** `#22` E2E prošlo uvnitř Seatbelt sandboxu napoprvé (4/4 za 14.9 s); `--resume-ticket` zachránil hotové commity po timeoutu a srazil waste ze 48 % na 23 %.
4. **`R2` (`checkConfigGuardrail`) — negativní empirický nález (odebráno):** Hloupý filename/string-match gate způsobil false-positive Catch-22 deadlock na `#23` (`"deploy"` skript) a donutil `#16` smazat `dev`/`build`/`preview` skripty. Sémantické posouzení config diffu patří buď Verifierům, nebo rychlému System 1 klasifikátoru (např. Jev / `typesafe.ai`), nikoli křehkému regexu.
5. **A/B hygiena (Remote Git-History Leakage):** Ani `--single-branch` lokální klon nestačí, pokud `origin` ukazuje na GitHub s předchozím PR — `shell`-only Builder si `origin/integration/spec-15` sám dofetchoval. Pro čisté A/B benchmarky je nutný izolovaný lokální bare mirror jako fetch `origin`.
