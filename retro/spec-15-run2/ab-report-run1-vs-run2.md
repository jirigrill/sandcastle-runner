# Příběh jednoho A/B experimentu: Spec #15 Run 1 (PR #28) vs. Run 2 (PR #29)

Tento report shrnuje celý A/B experiment nad projektem `mountain-panorama` (Spec #15 — 8 propojených ticketů `#16`–`#23`, kompletní přepis aplikace do Vanilla TS + Vite SPA + Cloudflare Workers). Oba běhy dostaly **identické zadání** (všech 9 GitHub issues `#15`–`#23` zůstalo beze změny), ale mezi Run 1 a Run 2 jsme na základě důkladného `/retro` přestavěli prostředí, prompty, guardrails i testy.

---

## 1. Prolog: S čím jsme do Run 2 šli

**Run 1 (`baseline/spec-15-run1`, PR #28)** sice dotáhl všech 8 ticketů do zeleného `pnpm verify`, ale zanechal po sobě čtyři jasné bolesti:
1. **Obrovské ztráty na opakováních (waste):** téměř polovina času (`47.8 %` agent-času) a `41.3 %` tokenů (`53.95M`) padlo na opakované pokusy, hlavně na `#18` (31 zahozených sessions kvůli destruktivnímu `git reset --hard` při každém restartu).
2. **Slepé místo offline testů:** 93/93 unit testů a 3/3 E2E prošlo, ale při reálném spuštění `wrangler dev` vracel `/api/conditions` (`#19`) **100 % `502 Bad Gateway`**, protože kód stahoval jen dnešní UTC datum bez fallbacku na včerejší soubor při ČHMÚ půlnoční mezeře.
3. **Drahý `#22` (Playwright) a slabé review:** Seatbelt sandbox neměl nastavený `PLAYWRIGHT_BROWSERS_PATH`, takže `#22` Builder strávil 25 minut stahováním a laděním Chromia. A `final-review` muselo po sobě řešit úpravy configů, které prošly dřívějšími koly.
4. **Neúplné PR #28:** chyběl kontext pro velké PR, limity ověření i přiznání, že 12.6 MB MP3 souborů v git historii dělá z merge jednosměrnou operaci.

Před Run 2 jsme proto připravili a jednotlivě otestovali sadu změn:
- **`R7` (`--builder-shell-only`):** Builder (`deepseek-v4.1-flash`) smí volat **výhradně `shell`** (žádné `read`/`edit`/`write`/`glob`/`grep`). Mikro-benchmark na `#20` předem ukázal úsporu `-31.1 %` tokenů Builderu.
- **`R5` (Adversarial Staff+ review):** Verifieři (`hy4-flash` + `qwen3.8-flash`) dostali přísná pravidla: žádné lint/style výplně, povinná *self-falsification* proti reálnému kódu, trasování přes external I/O a UTC rollover, konkrétní failure trace.
- **`M1`–`M3` (Repo guardrails & PBT):** Mechanická pravidla z `AGENTS.md` přesunuta do ESLintu (`no-restricted-globals`, `local/no-silent-catch`, `local/no-eslint-disable`), přidáno CI a **structure-aware `fast-check`** property-based testing do `CODING_STANDARDS.md`.
- **`R1` (Playwright cache)**, **`R2` (`checkConfigGuardrail`)**, **`R3` (minimal-diff fix kola)**, **`R4` (`--resume-ticket`)** a **`S1` (upgrade `pr` skillu)**.

A pak jsme Run 2 spustili.

---

## 2. Příběh Run 2: Tři zvraty, které nikdo neplánoval

Run 2 nebyl nudný „pusť a zapomeň“ skript. Během noci přinesl tři momenty, které samy o sobě vydají na případovou studii o autonomních agentech.

### Zvrat 1 (minuta 6): Agent si přes síť ukradl řešení z Run 1
Už ve Fázi 2 jsme věděli, že `shell`-only Builder umí přes `git log --all` vyčíst starou větev `integration/spec-15`. Proto jsme pro Run 2 vytvořili čistý `--single-branch --branch main --no-tags` klon `mountain-panorama-run2`.

Jenže v 6. minutě Run 2 při prvním pohledu do logu `#16` R1 jsme viděli tohle:
```bash
git ls-remote --heads origin
git fetch origin 'refs/heads/research/*:...' 'refs/heads/integration/*:...'
git show b1fdf60:src/contracts.ts > src/contracts.ts && ...
```
Builder měl přístup na GitHub `origin`, vypsal si vzdálené větve, našel tam PR #28 (`origin/integration/spec-15`) a **doslova zkopíroval celé řešení Run 1 přes síť**.

Běh jsme v 6. minutě okamžitě zastavili, pokus 1 archivovali (`aborted-attempt-1-remote-leakage/`) a pro `mountain-panorama-run2` jsme postavili **čistý lokální bare mirror** (`mountain-panorama-run2-origin.git`) obsahující jen `main`, `research/*` a `prototype/*` — bez jediné stopy po `integration/spec-15` (jen `pushurl` ukazovalo na GitHub pro PR). Od té chvíle byl čistý Run 2 s **0 % leakage**.

### Zvrat 2 (noc): Spánková pauza a záchrana díky `--resume-ticket` (`R4`)
Během nočního běhu došlo k 8× `AgentIdleTimeoutError (600 s)` (z toho 3× současně po krátké pauze mezi 22:38 a 22:58, a pak v dlouhých `qwen3.8-flash` debatách a sondách).

V Run 1 by každý takový pád znamenal `git reset --hard` a zahození 15–30 minut hotové práce Builderu. V Run 2 jsme zapnuli **`--resume-ticket` (`R4`)**: hotové Builder commity na `ticket/18`, `ticket/19`, `ticket/22` a `ticket/23` zůstaly nedotčené a runner navázal rovnou na ně. Výsledek: podíl promarněného času (waste %) spadl z **47.8 % na 22.8 %** — více než na polovinu.

### Zvrat 3 (ticket `#23`): Vlastní guardrail `R2` nás zamkl do Catch-22
Ve 02:21 CET spadl ticket `#23` (Cloudflare Workers deploy + README) na vyčerpání všech 4 kol. Důvod nebyla chyba modelu, ale **náš vlastní deterministický guardrail `R2` (`checkConfigGuardrail`)**:
- `R2` blokoval jakoukoli úpravu `package.json#scripts`, pokud v textu ticketu nebyl doslovný řetězec `"package.json"`.
- Ticket `#23` přitom explicitně vyžadoval *„Add a `"deploy"` script“* — jen bez slova `"package.json"`.
- V R1 a R2 Builder přidal `"deploy"` → `R2` ho okamžitě vyhodil ještě před Verifiery.
- V R3 Builder `"deploy"` smazal, aby prošel `R2` → oba Verifieři R3 zamítli za nesplnění AC #2.
- V R4 Builder `"deploy"` vrátil → `R2` ho znovu zablokoval a ticket umřel.

Stejný Catch-22 čekal i na `#22` (`"test:e2e"` bez slova `"package.json"`), a už na `#16` R1 donutil `R2` Buildera smazat legitimní Vite skripty (`dev`/`build`/`preview`). Po konzultaci s uživatelem jsme `checkConfigGuardrail` z `src/ticket-pipeline.ts` odebrali, nechali všech 34.2 min / 5.99M tokenů ztráty poctivě započítaných v metrikách Run 2 a nechali `#22` + `#23` + `final-review` + `pr-body` doběhnout.

> **Architektonické poučení ze zvratu 3:** Hloupý string-matching na názvy souborů neumí rozlišit *legitimní integraci nástroje* (`"deploy"`, `"test:e2e"`, `vitest.config.ts`) od *oslabení pravidel* (`strict: false`, vypnutí lint rule). Mezi křehkým regexem (0 ms, ale Catch-22) a drahým System 2 Verifierem (5–10 min) leží přesně prostor pro rychlý **System 1 klasifikátor** (např. **Jev** od `typesafe.ai`), který nad `(ticketText, configDiff)` v milisekundách rozhodne sémanticky.

---

## 3. Tvrdá čísla: Run 2 vs. Run 1

| Metrika | Run 1 (`baseline/spec-15-run1`, PR #28) | Run 2 (`integration/spec-15-run2`, PR #29) | Delta |
|---|---:|---:|---:|
| **Celkem — Sessions (exportované)** | 90 | 112 | +24.4 % |
| **Celkem — Wall-clock (union intervalů)** | 283.3 m (4 h 43 m) | **285.9 m** (4 h 46 m) | +0.9 % |
| **Celkem — Agent-time** | 463.5 m (7 h 44 m) | **426.9 m** (7 h 07 m) | **-7.9 %** |
| **Celkem — Total tokens** | 130.76M | **108.60M** | **-16.9 %** |
| **Celkem — Uncached tokens** | 10.20M | 12.66M | +24.1 % |
| **Celkem — Output / Reasoning** | 760.9k / 1.17M | 1.13M / 1.01M | +48.8 % / -13.9 % |
| **Celkem — Cache read** | 120.56M | **95.94M** | **-20.4 %** |
| **Merged-only — Wall-clock / Agent-time** | 193.3 m / 241.9 m | 251.3 m / 329.6 m | +30.0 % / +36.3 % |
| **Waste % (Agent-time / Total tokens)** | 47.8 % / 41.3 % | **22.8 % / 21.9 %** | **-25.0 p.b. / -19.4 p.b.** |
| **Builder (`deepseek`, All) — Agent-time** | 273.4 m (24 ses) | **159.3 m** (31 ses) | **-41.7 %** |
| **Builder (`deepseek`, All) — Total tokens** | 95.55M | **40.50M** (`1,041× shell`, 0 ostatních) | **-57.6 %** |
| **Verifieři + Debate + Consensus (All)** | 189.4 m / 35.17M | 267.0 m / 68.02M | +41.0 % / +93.4 % |
| **Final-review false positives** | více style/nitpicků | **0 false positives** (6 reálných bugů) | čistý signál |
| **Live `wrangler dev` `/api/conditions`** | **502 Bad Gateway** | **200 OK** (`-8.1 °C`, `6,5 m/s`, `38 cm`) | **OPRAVENO** |
| **`pnpm verify` (offline Pure Node)** | 93 testů (0 PBT), ~410 ms | **102 testů (8× `fast-check`), 3.33 s** (Vitest 505 ms) | **+8 PBT** |
| **`pnpm test:e2e` (offline Chromium)** | 3 passed (25.6 s) | **4 passed (14.9 s)** | rychlejší + silnější |

**Jednovětý klíč k číslům:** Run 2 přesunul rozpočet **z hloupého Builderu a zahozených retries** (kde ušetřil přes **55M tokenů** a **114 minut**) do **výrazně hlubšího adversariálního review** (+33M tokenů, +78 minut). Výsledek stál celkově o **16.9 % méně tokenů**, o **7.9 % méně agent-času** a dodal výrazně spolehlivější kód.

### Očištění o infra confounder (`#22` Playwright cache) a proč byl *Merged-only* dražší

V Run 1 bylo `#22` (37.8 min / 11.55M tok, kdy Builder v sandboxu neměl `PLAYWRIGHT_BROWSERS_PATH`) **započítáno** v celkových i merged-only číslech. Pokud `#22` z obou běhů vyčistíme, abychom viděli čistý efekt agentních změn (`shell`-only, `R5`, `M1`–`M3`, `R4`) bez jednorázového sandbox fixu:

| Metrika (očištěno bez `#22`) | Run 1 bez `#22` | Run 2 bez `#22` | Delta (bez `#22`) | *(Delta s `#22`)* |
|---|---:|---:|---:|---:|
| **Celkem — Agent-time** | 425.7 m | **404.1 m** | **-5.1 %** | *(-7.9 %)* |
| **Celkem — Total tokens** | 119.21M | **102.37M** | **-14.1 %** | *(-16.9 %)* |
| **Merged-only — Agent-time** | 204.1 m | 315.5 m | **+54.6 %** | *(+36.3 %)* |
| **Merged-only — Total tokens** | 65.26M | 80.96M | **+24.1 %** | *(+10.5 %)* |

**Proč byl *Merged-only* (a uncached tokeny) v Run 2 dražší, i když `shell`-only Builder ušetřil polovinu?**
Přetahovaly se dvě protichůdné síly:
1. **Builder (`--builder-shell-only`) byl dramaticky levnější:** v Merged-only spadl z `48.17M` → **`24.81M` (-48.5 %)** a časem ze `126.3 m` → **`90.7 m` (-28.2 %)**.
2. **Verifieři (`R5` + `qwen3.8-flash`) spotřebovali 2.67× více:** v Merged-only (Verifier + Debate + Consensus) vyskočili z `21.19M` (101.5 m) → **`56.56M` (225.5 m) = +167 % tokenů**. Táhly to tři konkrétní věci:
   - **Důslednější verifikace a více kol:** `#19` prošel v Run 1 na 1 kolo (`9.59M`) a v produkci vracel **502**; v Run 2 šel na 4 kola (`16.84M`, vč. 17-mutantového harnessu) a v produkci vrací **200 OK**. Podobně `#18` šel na 4 kola (`12.60M`) kvůli 5 reálným audio/concurrency bugům.
   - **Modelový confounder v Run 1:** v první půlce Run 1 (`#16`, `#17`, `#20`) běžel levný, ale gumově razítkující `glm-5.3-flash`, zatímco celý Run 2 jel na důkladném `qwen3.8-flash`.
   - **Dvojitý `final-review` kvůli portu 4173:** pád finálního E2E na obsazeném portu 4173 spustil 2. průchod `final-review` (`30.6 m`, `17.44M` tok oproti `11.3 m`, `3.79M` v Run 1) — ten sice chytil 5 dalších reálných integračních bugů, ale sám přidal ~10M tokenů čistě do *Merged-only*.

**Čím se to vyváží:** V celkovém součtu (All) Run 2 **pořád ušetřil `-14.1 %` tokenů** i bez `#22` (protože `shell`-only + `R4` srazily waste na polovinu), a za přesun rozpočtu do Verifierů jsme dostali funkční živý `/api/conditions` (`200` vs. `502`), `8×` `fast-check` PBT, opravené 24/7 liveness/audio/MSE bugy a `0` false positives ve `final-review`. Kdyby navíc Builder znal nejpřísnější `R5`/`M3` požadavky už jako krátký self-check v R1 (aby nechodil na 4 kola u `#18`/`#19`), ušetřila by se i většina toho Verifier nárůstu.

---

## 4. Co se povedlo (a proč)

### 1. `--builder-shell-only` (`R7`) byl jednoznačný hit
Napříč všemi **31 Builder sessions** v čistém Run 2 volal `deepseek-v4.1-flash` **1 041× `shell` a 0× cokoli jiného**. I při vyšším počtu sessions (31 vs. 24 v Run 1) klesla spotřeba Builderu ze **95.55M na 40.50M tokenů (-57.6 %)** a čas z **273.4 min na 159.3 min (-41.7 %)**. Menší system prompt a spojování více kroků do jednoho shell příkazu fungovalo ještě lépe v plném běhu než v mikro-benchmarku Fáze 0 (-31.1 %).

### 2. `R5` + `M3` (Adversarial review + `fast-check`) chytaly skutečné produkční bugy
Největší kvalitativní rozdíl mezi Run 1 a Run 2 nebyl v tom, že by Builder psal bezchybně napoprvé — ale v tom, **co všechno Verifieři dokázali empiricky dokázat dřív, než se kód mergnul**:
- **`#19` (ČHMÚ proxy):** Builder už v R1 zavedl previous-day fallback, ale `qwen3.8-flash` v dočasné kopii nasamploval 20 000 běhů jeho `fast-check` generátoru a dokázal, že vygeneroval **0 validních obálek** (vakuózní PBT). Pak spustil **17-mutantový mutation testing harness (`M1`–`M17`)** a postupně vynutil: structure-aware generátory, pokrytí půlnočního rolloveru, sdílený 8s abort budget držený i přes `response.json()`, per-kind freshness limity (10 m vs. 1 h) a rušení non-ok response bodies pro Cloudflare Workers. **Výsledek při live `wrangler dev` smoke checku: `HTTP 200 OK` s reálnými daty ČHMÚ (`-8.1 °C`, `6,5 m/s`, `38 cm`)** místo `502` z Run 1.
- **`#20` (StreamHealth):** `hy4-flash` reprodukoval liveness bug — standby Spot, který potvrdí `onLive` a pak zamrzne, by natrvalo zastavil 24/7 smyčku.
- **`#18` (Soundtrack):** Verifieři reprodukovali 5 reálných bugů napříč koly (opakování Tracku po chybě preloadu, nekonečná spin smyčka bez backoffu, zaseknutá autoplay pill po non-`NotAllowedError` rejection, deadlock shuffle bagu na jednom rozbitém Tracku, souběžný `handleOnline` vytvářející dva osiřelé `<audio>` elementy).
- **`#22` (Playwright E2E):** `qwen3.8-flash` si všiml podezřelého času testu 2 (`9.8 s` místo `20 s` dwellu), nasadil do Chromia vlastní instrumentační sondu a odhalil falešné `stalled` v čase `t ≈ 3.6 s`.
- **`final-review` (0 false positives):** Ve dvou průchodech chytili Verifieři **6 reálných integračních bugů** (chybějící `waiting` listener pro Chromium MSE stall, regrese 5s stall timeru přebíjejícího 8s startup okno, zamrzající Overlay hodiny při delším dwellu, replay vstupní animace při pozdním doručení `Conditions`, nefunkční `pnpm deploy` claim v README a mrtvou `s-maxage` direktivu) bez jediného stylového nitpicku.

### 3. `R1` (Playwright cache) zrychlila `#22` trojnásobně
V Run 1 stál `#22` **32.6 min wall-clock a 11.55M tokenů**, protože Chromium nebylo v sandboxu vidět. V Run 2 díky `PLAYWRIGHT_BROWSERS_PATH` stál čistý průchod `#22` jen **9.8 min a 3.89M tokenů** — a Chromium testy běžely bez problému jak u Builderu, tak u obou Verifierů.

### 4. `R4` (`--resume-ticket`) srazila waste na polovinu
Navzdory 8× timeoutům během noci nezahazoval runner hotové Builder commity — waste klesl ze **47.8 % → 22.8 %** (agent-time) a ze **41.3 % → 21.9 %** (tokeny).

---

## 5. Co se nepovedlo (a co s tím)

1. **`R2` (`checkConfigGuardrail`) byl přehnaně přísný (Catch-22):** Stál 34.2 min a 5.99M tokenů na `#23` a zbytečné R2 kolo na `#16` (kde navíc připravil `package.json` o `dev`/`build`/`preview` skripty). Odebráno; do budoucna buď nechat na Verifierech, nebo nahradit sémantickým System 1 klasifikátorem.
2. **600 s idle timeout je pro `qwen3.8-flash` pod `R5` těsný:** Když `qwen3.8-flash` pustí 17-mutantový harness nebo Chromium diagnostiku, dokáže mlčet přes 6–10 minut. V Run 2 způsobil 8× timeout (vč. jednoho hned po vypsání `</review>` na `#22`). Pro Verifiery s `R5` dává smysl zvýšit `idleTimeoutSeconds` plošně (např. na `1200 s`, stejně jako už má `final-review`).
3. **Osiřelý proces na portu 4173:** Verifierova diagnostická sonda nechala běžet `vite preview` na portu 4173, na čemž spadlo finální `pnpm test:e2e`. Řešení pro runner: v `playwright.config.ts` nepoužívat tvrdý port nebo před host-side E2E čistit worktree procesy.
4. **Dvojnásobné tokeny Verifierů a +24 % uncached tokenů:** Hluboké review na `#19` (4 kola, 22 sessions, 71.6 min) a `#18` (4 kola, 21 sessions, 43.4 min) ukazuje, že `R5` je velmi náročné, když Builder napoprvé vynechá klíčové edge cases nebo PBT. Tady je největší zbývající prostor pro zrychlení: dát Builderu stručnější checklist nejčastějších pastí (nebo ho nechat před R1 spustit vlastní structure-aware PBT check).

---

## 6. Srovnání výsledných PR: PR #28 (Run 1) vs. PR #29 (Run 2)

Obě PR řeší stejných 30 user stories Spec #15, ale liší se jak uvnitř kódu, tak v tom, jak se čtou reviewerovi.

### A. Rozdíly v kódu a architektuře

| Oblast | PR #28 (Run 1 · `0a78a88`) | PR #29 (Run 2 · `a437c18`) |
|---|---|---|
| **Rozsah diffu** | 80 souborů, `+8 861 / -789` | **77 souborů, `+8 744 / -438`** |
| **ČHMÚ `/api/conditions` (`#19`)** | Vše v 1 souboru `src/api/conditions.ts`; stahuje jen dnešní UTC datum → **502 na živém `wrangler dev`**. | Čistě oddělený čistý parser `src/api/chmi.ts` + handler `src/api/conditions.ts`; **Prague-date + previous-day 404 fallback**, sdílený 8s abort budget i přes `response.json()`, per-kind freshness, rušení non-ok bodies → **200 OK na živém `wrangler dev`**. |
| **Audio & binární assety (`#18`)** | Rozdělené do `src/soundtrack/` + `src/audio/`; **4× Kevin MacLeod MP3 = 12.6 MB** v gitu (`airport-lounge`, `bossa-antigua`, `cool-vibes`, `local-forecast`). | Konsolidované v `src/audio/` (`tracks.ts`, `shuffle-bag.ts`, `soundtrack.ts`, `html-audio-player.ts`); **3× vlastní CC BY 4.0 MP3 = 1.01 MB** (`hrebenova-pohoda`, `lanovka-bossa`, `snezna-kava`) — **12× menší git bloat**. |
| **Viewer & Overlay (`#17`, `#20`, `#21`)** | Samostatné `src/backoff.ts`, `src/conditions/`, `src/ui/{overlay,overlay-view,outage,autoplay-hint}.ts`; v `emitHealth` přebudovával `Overlay` objekt (UI regrese odhalená už ve Fázi 1). | Kompaktnější `src/viewer/{viewer,conditions}.ts`, `src/format.ts`, `src/ui/{overlay,soundtrack-hint}.ts`; **Spot-identity-gated in-place update** (pozdní `Conditions` a minutový tick hodin nepřehrávají vstupní animaci) + `waiting` listener pro Chromium MSE stall. |
| **Testy (`pnpm verify` & `pnpm test:e2e`)** | **93 unit testů (0× `fast-check`)**, 3 E2E testy (`25.6 s`), 1 binární `segment0.bin`. | **102 unit testů (8× seeded `fast-check` PBT napříč 6 soubory)**, **4 E2E testy (`14.9 s`)** včetně testu in-place `Conditions` bez replaye animace, 6× reálné `.m2ts` HLS segmenty. |
| **Skripty v `package.json`** | `dev`, `build`, `preview`, `typecheck`, `lint`, `test`, `verify`, `test:e2e`, `deploy`. | Bez `dev`/`build`/`preview` (vedlejší následek `R2` v `#16`, v README `pnpm exec vite`), ale má `verify`, `test:e2e`, `deploy`. |

### B. Rozdíly v samotném popisu PR (`S1` upgrade)

| Prvek PR popisu | PR #28 (Run 1 — 56 řádků) | PR #29 (Run 2 — 95 řádků) |
|---|---|---|
| **Úvodní kontext** | Žádný (začíná rovnou file tree blokem). | 3-větý jasný úvod vysvětlující, co PR dodává, co nahrazuje a jak pokrývá oba milníky. |
| **Doprovodný text u diagramů** | File tree a Mermaid diagram bez vysvětlujícího textu kolem. | Každý ze dvou ASCII diagramů má úvodní i závěrečnou větu vysvětlující *proč* je hranice navržena právě takto. |
| **Sekce `Evidence`** | Jen souhrnný výpis `93 passed` a `3 passed`, bez rozpadu na tickety a bez limitů. | **Plné mapování `#16`–`#23` (Before → After → konkrétní testy)** + explicitní odstavec **Verification limits** (co offline mocky neověřují: live HLS/ČHMÚ, reálný autoplay, 24/7 soak). |
| **Sekce `Merge Danger`** | Označeno jako **„Two-way / Moderate“** — ignoruje 12.6 MB MP3 v git historii. | Upřímně označeno jako **„One-way / Global“** s přesným výčtem binárních souborů v git historii (3× MP3 ~1.01 MB + E2E fixtures) a vysvětlením, že `git revert` je z historie nesmaže. |

---

## 7. Závěr: Co si odnést dál

1. **Nechat zapnuté nastálo:** `--builder-shell-only` (`R7`), `R5` adversarial review, `M1` ESLint guardrails, `M3` structure-aware `fast-check`, `R1` Playwright cache, `R4` `--resume-ticket`, `S1` `pr` skill.
2. **Nevracet:** křehký filename/string-match `checkConfigGuardrail` (`R2`). Pokud budeme někdy chtít levný pre-verifier gate na sémantické porušení pravidel v configu, patří tam rychlý **System 1 klasifikátor** (typu Jev), ne regex.
3. **Doladit pro Run 3 / produkční použití `sandcastle-runner`:**
   - Zvýšit `idleTimeoutSeconds` pro Verifiery z `600 s` na `1200 s` (eliminuje většinu nočních timeoutů `qwen3.8-flash`).
   - Pro A/B benchmarky vždy izolovat `origin` lokálním bare mirrorem bez předchozích `integration/*` větví.
   - Čistit pozůstalé procesy worktree před spuštěním host-side `pnpm test:e2e`.
