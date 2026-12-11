# Plán vylepšení před Run 2 (Spec #15 A/B experiment)

- **Baseline (Run 1):** tag `baseline/spec-15-run1` (`mountain-panorama@0a78a88`, `sandcastle-runner@54328ad`), PR #28 (ponecháno nemergnuté jako baseline)
- **Podklady Run 1:** [baseline-metrics-run1.md](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-run1/baseline-metrics-run1.md) · [retro-spec-15-run1.md](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-run1/retro-spec-15-run1.md)
- **Cíl Run 2:** Aplikovat všechny níže schválené změny **prostředí, pipeline, guardrails a skillů**, spustit Spec #15 z čistého `main` a tvrdě porovnat Run 2 vs. Run 1 (wall-clock, agent-time, tokeny, ztráty na retries, počet kol, kvalita kódu, live `wrangler dev` smoke check, kvalita PR).
- **Průběžný sběr podkladů pro blog post / case study (Fáze 5):** U každé fáze ukládat tvrdá čísla (session JSONy, `compute_metrics.py`), 1–2 konkrétní before/after ukázky (např. `shell`-only 35 vs. 62 tool calls, `R5` nález na `#19`, `R2` gate block, PR #28 vs. Run 2 PR) a zdroje inspirace (`@thekitze`, `@copyconstruct`, `@leostera`, Ephyra/PBT), aby šlo ve Fázi 5 napsat článek bez zpětného dolování logů.

---

## Fáze 0 — Mikro-benchmark `shell`-only Builderu (`R7`)

*Cíl: během ~15–20 min empiricky zjistit, jestli omezení Builderu na čistý `shell` (bez `read`/`edit`/`write`/`glob`/`grep`/`websearch`, přičemž Verifierům `websearch`+`webfetch` zůstává) zlepší nebo zhorší čas, tokeny a kvalitu kódu.*

- [x] **0.1** Přidat přepínač `--builder-shell-only` do [cli.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/cli.ts) a podporu v [sandbox.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/sandbox.ts) (`OPENCODE_CONFIG_CONTENT` s `"*": "deny"` + `"shell": "allow"` pro Builder; 10s **path check** smoke testem ověřit v session JSONu, že OpenCode v2.5.1 skutečně volá jen `shell` a zbytek je zablokovaný). *(Přidáno v `cli.ts`, `sandbox.ts`, `ticket-pipeline.ts`, `run-spec.ts` vč. `--no-pr`; path check ověřen: Builder volal výhradně `shell` — 35× `shell`, 0 ostatních nástrojů; Verifieři měli plné nástroje.)*
- [x] **0.2** Spustit izolovaný benchmark na **1 ticketu (#20 — StreamHealth)** ze stejného výchozího commitu jako v Run 1 (`d2d4195`, baseline: 1 kolo, `16.9 min` wall, `18.8 min` agent, `4.07M` total / `374.7k` uncached tokens). *(Spuštěno na dočasné větvi `bench/shell-only-t20` z `d2d4195` s `--builder-shell-only --no-pr`, 1 kolo `1B + 2V`, oba Verifieři `approved=true`, `pnpm verify` 29/29 pass za 168 ms.)*
- [x] **0.3** Vyhodnotit přes [compute_metrics.py](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-run1/compute_metrics.py) proti **předem danému rozhodovacímu prahu**: `--builder-shell-only` zapneme pro Run 2 jen pokud dosáhne alespoň **≥10 % zlepšení** v čase nebo tokenech (total/uncached) při stejném nebo nižším počtu kol a bez zhoršení kvality diffu; v pásmu šumu (±10 %) necháme výchozí plné nástroje.

#### Výsledek mikro-benchmarku Fáze 0 (ticket #20, `d2d4195` → `bench/shell-only-t20`)

| Rozsah / Metrika | Run 1 baseline (`#20`) | `shell`-only bench (`#20`) | Delta |
|---|---:|---:|---:|
| **Kola / Sessions** | 1R (1B, 2V) / 3 | 1R (1B, 2V) / 3 | 0 |
| **Builder (`deepseek-v4.1-flash`) — čas** | 12.93 m (776.0 s) | 12.62 m (757.1 s) | **-2.4 %** |
| **Builder — Total tokens** | 3.35M | **2.31M** | **-31.1 %** |
| **Builder — Uncached tokens** | 185.6k | 179.4k | **-3.3 %** |
| **Builder — Output / Reasoning** | 20.8k / 45.2k | 19.1k / 45.0k | **-8.1 % / -0.6 %** |
| **Builder — Cache read** | 3.17M | 2.13M | **-32.7 %** |
| **Builder — Tool calls** | 62 (`edit:24, read:20, shell:14, write:4`) | 35 (`shell:35`) | **-43.5 %** |
| **Celý ticket (B+2V) — Wall-clock** | 16.89 m | 18.97 m | +12.3 % *(confounder: `qwen3.8-flash` vs `glm-5.3-flash`)* |
| **Celý ticket (B+2V) — Agent-time** | 18.85 m | 21.19 m | +12.4 % *(viz výše)* |
| **Celý ticket (B+2V) — Total / Uncached** | 4.07M / 374.7k | 4.10M / 406.4k | +0.8 % / +8.5 % *(viz výše)* |
| **Diff (`d2d4195..HEAD`)** | 10 souborů, `+1079 / -142` | 7 souborů, `+789 / -41` | čistší, kompaktnější |

- **Poznámka k confounderům:** V Run 1 na `#20` běžel pár Verifierů `glm-5.3-flash` (3.96 m, 0.29M tok) + `hy4-flash` (1.96 m, 0.43M tok), zatímco v benchmarku běžel cílový Run 2 pár `hy4-flash` (2.22 m, 0.29M tok) + `qwen3.8-flash` (6.35 m, 1.50M tok, napsal a spustil vlastní adversarial stress harness). Rozdíl v celkovém wall-clock (+2.08 m) a celkových tokenech je čistě na straně důkladnějšího Verifieru `qwen3.8-flash`.
- **Verdikt Fáze 0:** **ZAPNOUT `--builder-shell-only` pro Run 2.** Při přímém srovnání Builderu (`deepseek-v4.1-flash` vs. `deepseek-v4.1-flash`) splnil práh **≥10 % zlepšení** v total tokenech (**-31.1 %**, úspora 1.04M tokenů díky o 43.5 % menšímu počtu tool-call tahů a menšímu system promptu), při mírném zlepšení času (-2.4 %) i uncached tokenů (-3.3 %), stejném počtu kol (1R) a kompaktnějším diffu bez regresí.

---

## Fáze 1 — Změny v `sandcastle-runner` (`R1`–`R5`, `S1` prompt)

- [x] **1.1 (`R1`) Playwright cache v sandboxu + pre-flight check**
  - V [sandbox.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/sandbox.ts) v `createAgent()` předat `PLAYWRIGHT_BROWSERS_PATH: PLAYWRIGHT_CACHE_DIR` (pokud cache na hostu existuje).
  - V [run-spec.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/run-spec.ts) před startem zkontrolovat existenci Playwright cache na hostu a vypsat jasné varování/návod, pokud chybí.
- [x] **1.2 (`R2`) Deterministický config-guardrail v `runDeterministicGates()`**
  - V [ticket-pipeline.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/ticket-pipeline.ts) kontrolovat `git diff --name-only baseSha..HEAD`: pokud diff sahá na `tsconfig.json`, `eslint.config.js`, `vitest.config.ts` nebo sekci `scripts` v `package.json` a text ticketu daný soubor explicitně nepovoluje, okamžitě vrátit gate failure před spuštěním Verifierů.
- [x] **1.3 (`R3`) Minimal-diff pravidlo pro fix-kola (`round >= 2`)**
  - V [implement-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/implement-prompt.md) (a injekci `FEEDBACK_BLOCK` v [ticket-pipeline.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/ticket-pipeline.ts)) jasně oddělit fix-kolo: *„Oprav výhradně hlášené defekty s nejmenším možným diffem. Nepřidávej nevyžádané nové abstrakce ani subsystémy.“*
- [x] **1.4 (`R4`) Volitelný `--resume-ticket` (zachování rozdělané práce)**
  - V [cli.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/cli.ts) a [ticket-pipeline.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/ticket-pipeline.ts#L66) přidat flag `--resume-ticket`, který při existující větvi `ticket/<id>` ahead of `integrationBranch` neudělá destruktivní `git reset --hard sha`, ale naváže na existující commity (výchozí chování pro čistý běh zůstane čistý reset).
- [x] **1.5 (`R5`) Adversarial Staff+ review pravidla (z `@thekitze` tweetu)**
  - Do [review-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/review-prompt.md) a [final-review-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/final-review-prompt.md) doplnit stručné a striktní pravidla:
    - **No filler / lint** (nehlásit styl, naming, generické *„add more tests“*, nedosažitelné hypotézy).
    - **Verify before claiming (self-falsification)** (ověřit volající, typy a config, než se bug nahlásí — snižuje false positives).
    - **Trace across boundaries** (vč. external I/O chyb, parciálních odpovědí, 404 a UTC/date rolloveru).
    - **Concrete Failure Trace** (každý nález musí mít `file:line`, konkrétní sekvenci spuštění a minimální bezpečnou opravu).
- [x] **1.6 (`S1` část 1) Aktualizace `pr-body-prompt.md`**
  - Upravit [pr-body-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/pr-body-prompt.md), aby odpovídal novému `pr/SKILL.md` (úvodní kontext pro velká PR, doprovodný text ke všem vizuálům/diagramům, mapování požadavků Spec → důkaz + limity ověření v `Evidence`, binární assety v git historii v `Merge Danger`).
- [x] **1.7 Individuální validace každé změny Fáze 1 (před celkovým balíkem Run 2)**
  - **`R1` (Playwright cache):** 10s smoke check v Seatbelt sandboxu, že `PLAYWRIGHT_BROWSERS_PATH` je nastavený a Chromium je dostupné z cache bez stahování + ověření pre-flight warningu při chybějící cache.
  - **`R2` (Config-guardrail):** deterministický test (dočasný diff v testovacím worktree nebo unit test): zakázaný zásah do `tsconfig.json` / `package.json#scripts` → okamžitý gate fail před Verifiery; povolený zásah zmíněný v ticketu → projde.
  - **`R3` (Minimal-diff `round >= 2`):** ověření, že pro `round === 1` se minimal-diff blok nevkládá a pro `round >= 2` se do `FEEDBACK_BLOCK` vloží.
  - **`R4` (`--resume-ticket`):** deterministický check na testovací větvi: s `--resume-ticket` zůstane existující commit ahead of `integrationBranch` zachován; bez flagu se větev resetuje na `baseSha`.
  - **`R5` (Adversarial Staff+ review — izolovaný Verifier-only mikro-test bez Builderu):**
    - *Citlivost (`#19`):* spustit pár Verifierů (`hy4-flash` + `qwen3.8-flash`) s novým `R5` promptem proti Run 1 commitu `#19` (`1bcb031`, base `a73d04b`) a ověřit, zda odhalí live ČHMÚ UTC-rollover 502 bug, který Run 1 přehlédl.
    - *False positives & náklady (`#20`):* spustit stejný pár proti čistému commitu `#20` (`a73d04b`, base `d2d4195`) a ověřit 0 false positives + srovnat čas/tokeny Verifierů s Run 1.
  - **`S1` (`pr-body-prompt.md`):** kontrola pokrytí všech nových sekcí z `pr/SKILL.md` (úvodní kontext, popisky vizuálů, Spec→důkaz + limity, binární assety v `Merge Danger`).
- [x] **1.8 Ověření `sandcastle-runner`, zápis výsledků a commit**
  - Spustit `pnpm typecheck` v `sandcastle-runner`, zapsat výsledky individuálních validací pod Fázi 1 a commitnout změny (včetně Fáze 0 a složky `retro/`).

#### Výsledky individuálních validací Fáze 1 (bod 1.7)

| Změna | Typ validace | Výsledek | Klíčové pozorování |
|---|---|---|---|
| **`R1`** Playwright cache + pre-flight | Seatbelt sandbox smoke + unit check | **PASS** | Uvnitř Seatbelt sandboxu `PLAYWRIGHT_BROWSERS_PATH=/Users/jirigrill/Library/Caches/ms-playwright`, `chrome-headless-shell` čitelný bez stahování; při chybějící cache vrací `formatPlaywrightCacheWarning()` návod `npx playwright install chromium`. |
| **`R2`** Config-guardrail | Deterministický test (dočasné git repo) | **PASS** | Neoprávněná změna `tsconfig.json` i `package.json#scripts` okamžitě blokována před Verifiery; změna povolená v textu ticketu i samotné `dependencies` v `package.json` projdou. |
| **`R3`** Minimal-diff (`round >= 2`) | Deterministický check + prompt audit | **PASS** | `buildFeedbackBlock(1, ...)` vrací prázdný string; pro `round >= 2` vkládá `Fix Round Rules (Minimal Diff Mode)` + zpětnou vazbu; `implement-prompt.md` pravidlo reflektuje. |
| **`R4`** `--resume-ticket` | Deterministický test (dočasné git repo + CLI) | **PASS** | S `--resume-ticket` zůstává commit ahead of `baseSha` zachován (`resumed: true`); bez flagu se větev resetuje na `baseSha` (`resumed: false`). |
| **`S1`** `pr-body-prompt.md` | Audit pokrytí sekcí `pr/SKILL.md` | **PASS** | Pokryty všechny nové prvky: 2–3větý úvodní kontext pro velká PR, povinný doprovodný text ke všem vizuálům, mapování Spec→důkaz + limity ověření v `Evidence`, binární assety v git historii v `Merge Danger` (vč. předání `SPEC_BODY` z `run-spec.ts`). |
| **`R5`** Adversarial Staff+ review | Izolovaný Verifier-only mikro-test (`hy4-flash` + `qwen3.8-flash`, detached worktrees) | **PASS** | Na `#19` (`1bcb031`) `qwen3.8-flash` výslovně identifikoval **UTC-midnight 502 okno** (Run 1 ho zcela přehlédl) bez zbytečné debaty; na `#20` (`a73d04b`) **0 false positives** a navíc odhalena **skutečná UI regrese** z Run 1 (`emitHealth` v `src/viewer/viewer.ts:690-700` přebudovává `Overlay` objekt a rozbíjí reference-equality dedupe z `#17`), potvrzená oběma Verifiery v debatě s přesným `file:line` a minimální opravou. |

##### Výsledek mikro-testu `R5` — ticket `#19` (`a73d04b..1bcb031`, citlivost)

| Rozsah / Metrika | Run 1 baseline (`#19`, Verifieři) | `R5` mikro-test (`#19`, Verifieři) | Delta |
|---|---:|---:|---:|
| **Kola / Sessions** | 1R+D (2V, 2D, 1C) / 5 | 1R (2V) / 2 | **-3 sessions** |
| **Verifieři — Wall-clock** | 6.48 m (389.0 s) | 8.03 m (481.9 s) | +23.9 % |
| **Verifieři — Agent-time** | 9.35 m (560.8 s) | 14.90 m (893.8 s) | +59.4 % |
| **Verifieři — Total tokens** | 1.51M | 1.80M | +19.2 % |
| **Verifieři — Uncached tokens** | 398.7k | **208.6k** | **-47.7 %** |
| **Verifieři — Output / Reasoning** | 31.7k / 26.8k | **25.1k / 18.6k** | **-20.9 % / -30.6 %** |
| **Verifieři — Cache read** | 1.11M | 1.59M | +43.2 % |
| **Verifieři — Tool calls** | 75 | **56** (`shell:27, read:25, subagent:2, grep:1, websearch:1`) | **-25.3 %** |
| **Verdikt & kvalita** | `approved=true` (UTC-midnight 502 nezachycen) | `approved=true` (`qwen` zachytil UTC-midnight 502 okno, 0 debat) | vyšší citlivost, bez zbytečné debaty |

##### Výsledek mikro-testu `R5` — ticket `#20` (`d2d4195..a73d04b`, false positives & náklady)

| Rozsah / Metrika | Run 1 baseline (`#20`, Verifieři) | `R5` mikro-test (`#20`, Verifieři) | Delta |
|---|---:|---:|---:|
| **Kola / Sessions** | 1R (2V) / 2 | 1R+D (2V, 2D, 1C) / 5 | +3 sessions *(debata kvůli 1 reálné regresi)* |
| **Verifieři — Wall-clock** | 3.96 m (237.4 s) | 11.98 m (719.0 s) | +202.9 % *(confounder: `qwen3.8-flash` vs `glm-5.3-flash` + debata)* |
| **Verifieři — Agent-time** | 5.91 m (354.8 s) | 19.03 m (1141.8 s) | +221.8 % *(viz výše)* |
| **Verifieři — Total tokens** | 0.72M | 1.87M | +161.1 % *(viz výše)* |
| **Verifieři — Uncached tokens** | 189.2k | 450.0k | +137.9 % *(viz výše)* |
| **Verifieři — Output / Reasoning** | 1.5k / 24.3k | 33.3k / 22.6k | +2103 % / -7.0 % *(viz výše; `qwen` ukládá reasoning do `output`)* |
| **Verifieři — Cache read** | 0.53M | 1.42M | +168.7 % *(viz výše)* |
| **Verifieři — Tool calls** | 26 | 65 (`read:35, shell:21, grep:8, execute:1`) | +150.0 % *(hlubší self-falsification & trace)* |
| **Verdikt & kvalita** | `approved=true` (přehlédl `emitHealth` regresi) | **`approved=false` (1 true positive, 0 false positives)** | zachycena reálná UI regrese `#17` |

##### Kontrolní 1:1 srovnání `R5` promptu bez modelového confounderů — `#20` (`qwen3.8-flash` vs. `qwen3.8-flash`)

| Rozsah / Metrika | Run 1 prompt (`54328ad`, `qwen3.8-flash`) | `R5` prompt (`qwen3.8-flash`, 1. kolo) | Delta |
|---|---:|---:|---:|
| **Kola / Sessions** | 1V / 1 | 1V / 1 | 0 |
| **Verifier (`qwen3.8-flash`) — čas** | 3.63 m (217.9 s) | 8.87 m (531.9 s) | +144.1 % |
| **Verifier — Total tokens** | 0.40M | 0.82M | +104.4 % |
| **Verifier — Uncached tokens** | 152.2k | 248.4k | +63.2 % |
| **Verifier — Output / Reasoning** | 15.4k / 0.0k | 23.6k / 0.0k | +53.5 % / — |
| **Verifier — Cache read** | 0.25M | 0.58M | +129.4 % |
| **Verifier — Tool calls** | 15 (`read:10, shell:5`) | 21 (`read:12, shell:8, grep:1`) | +40.0 % |
| **Verdikt & kvalita** | `approved=true` (přehlédl `emitHealth` regresi) | **`approved=false` (1 true positive, 0 false positives)** | **efekt čistě `R5` promptu** |

- **Poznámka k confounderům:** Na `#19` běžel v Run 1 i v `R5` mikro-testu shodný pár `hy4-flash` + `qwen3.8-flash`. Na `#20` měl původní Run 1 pár `glm-5.3-flash` + `hy4-flash` modelový confounder, proto byl doplněn kontrolní 1:1 běh `qwen3.8-flash` se starým Run 1 promptem (`54328ad`) nad stejným commitem `a73d04b` — ten `emitHealth` regresi **přehlédl** (`approved=true`), čímž je potvrzeno, že rozdíl udělal skutečně **`R5` prompt** (za cenu +40 % tool calls / +63 % uncached tokenů na hlubší cross-boundary trace).
- **Verdikt Fáze 1:** **PONECHAT všechny změny `R1`–`R5` a `S1` pro Run 2.** Deterministické guardrails (`R1`–`R4`) i `S1` prošly bez výhrad; `R5` v kontrolovaném 1:1 srovnání prokazatelně zvýšil schopnost odhalovat cross-boundary defekty (zachytil jak UTC-midnight 502 okno na `#19`, tak reálnou `Overlay` identity regresi na `#20`, kterou stejný model se starým promptem minul) při **0 false positives**.

---

## Fáze 2 — Změny v `mountain-panorama` na `main` (`M1`–`M3`)

*Pozn.: Provést čistě na `main` před založením větve pro Run 2, aby Run 2 startoval s novými guardrails.*

- [x] **2.1 (`M1`) Audit `AGENTS.md` → mechanická pravidla do ESLintu**
  - V [eslint.config.js](file:///Users/jirigrill/Developer/mountain-panorama/eslint.config.js):
    - Přidat `no-restricted-globals` (`fetch`) a `no-restricted-properties` (`Math.random`) pro `src/viewer/**/*.ts` a `src/api/**/*.ts`.
    - Rozšířit `local/no-silent-catch` i na prázdné `.catch(() => {})`, `.catch(() => undefined)` a `catch` bloky obsahující pouze prázdný `return;`.
    - Zablokovat `eslint-disable` komentáře deterministicky (custom lint rule / gate).
  - Zkrátit [AGENTS.md](file:///Users/jirigrill/Developer/mountain-panorama/AGENTS.md): smazat pravidla, která teď vynucuje ESLint / `ticket-pipeline.ts`, i duplicitní seznam testů/skriptů; ponechat jen neredukovatelný kontext a pointery (vč. `tests/e2e/` a `CODING_STANDARDS.md`).
- [x] **2.2 (`M2`) Minimální CI guardrail**
  - Přidat `.github/workflows/verify.yml` spouštějící `pnpm verify` na push/PR.
- [x] **2.3 (`M3`) Property-Based Testing (`fast-check`) + `CODING_STANDARDS.md`**
  - Přidat `fast-check` do `devDependencies` v [package.json](file:///Users/jirigrill/Developer/mountain-panorama/package.json).
  - Vytvořit stručný `CODING_STANDARDS.md` (čtou ho primárně Verifieři, neplní kontext Builderu) s judgement-call pravidly + požadavkem na **seeded `fast-check` property testy pro stavové automaty a parsery** (`Soundtrack`, `Viewer`/`StreamHealth`, ČHMÚ parser/datum) při zachování 100 % determinismu a offline běhu `pnpm verify`.
- [x] **2.4 Ověření `mountain-panorama`**
  - Spustit `pnpm verify` na `main` a ověřit, že vše prochází čistě.

#### Výsledky validací Fáze 2 (`mountain-panorama@4db4bdb` na `main`)

| Změna | Typ validace | Výsledek | Klíčové pozorování |
|---|---|---|---|
| **`M1`** `no-restricted-globals` / `no-restricted-properties` | Negativní ESLint smoke test (`src/viewer/`, `src/api/`) | **PASS** | `fetch` blokován pravidlem `no-restricted-globals`, `Math.random` (i `globalThis.fetch`/`window.fetch`) pravidlem `no-restricted-properties` v obou adresářích. |
| **`M1`** `local/no-silent-catch` | Negativní ESLint smoke test (3 varianty) | **PASS** | `.catch(() => {})`, `.catch(() => undefined)` i `catch { return; }` všechny selhaly s `local/no-silent-catch`. |
| **`M1`** `local/no-eslint-disable` + `noInlineConfig` | Negativní ESLint smoke test (3 varianty) | **PASS** | `// eslint-disable-next-line`, `/* eslint-disable */` i `// eslint-disable-line` selhaly s `local/no-eslint-disable` a díky `noInlineConfig: true` nedokázaly potlačit `@typescript-eslint/no-explicit-any`. |
| **`M1`** Zkrácení `AGENTS.md` | Audit diffu | **PASS** | Odstraněna mechanická pravidla i duplicitní seznam skriptů/testů (32 → 21 řádků); ponechán neredukovatelný kontext a pointery vč. `CODING_STANDARDS.md` a `tests/e2e/`. |
| **`M2`** `.github/workflows/verify.yml` | Kontrola workflow definice | **PASS** | Spouští `pnpm install --frozen-lockfile` a `pnpm verify` na `push` a `pull_request` (Node 22, pnpm 10). |
| **`M3`** `fast-check` + `CODING_STANDARDS.md` | Instalace + audit dokumentu | **PASS** | Přidán `fast-check@4.11.0` do `devDependencies` (aktualizován `pnpm-lock.yaml`); vytvořen stručný `CODING_STANDARDS.md` s judgement-call pravidly a požadavkem na seeded `fast-check` property testy. |
| **`2.4`** Celkové ověření `main` | `pnpm verify` (offline) | **PASS** | `tsc --noEmit`, `eslint . --max-warnings 0` a `vitest run` (4/4 testů za 169 ms) prošly za **1.96 s** total, 0 síťových volání; `integration/spec-15` a `baseline/spec-15-run1` nedotčeny. |

##### Mikro-benchmark Fáze 2 (`M1` retrospektivní replay + `M3` PBT & Mutation Testing na `#19`)

| Rozsah / Metrika | Výsledek | Klíčové pozorování |
|---|---|---|
| **`M1` Retrospektivní ESLint replay (`0a78a88`)** | **0 chyb / 0 varování** | Nový `eslint.config.js` má **0 false positives** napříč celým Run 1 kódem (vč. `src/main.ts:48` `rng: Math.random` a neprázdných `.catch()` v `Soundtrack`). |
| **`M3` Spontánní PBT adopce (`#19`, `e743de5`)** | **PASS (2 properties, `seed: 42`, `numRuns: 100`)** | Builder (`deepseek-v4.1-flash`, `shell`-only) bez změny ticketu `#19` spontánně vytvořil `tests/api-conditions.property.test.ts` jen na základě `AGENTS.md` → `CODING_STANDARDS.md` + `fast-check`. |
| **`M3` Verify latency budget** | **40 ms** PBT / **228 ms** Vitest / **4.51 s** `pnpm verify` | 200 property běhů přidalo jen 40 ms; offline `<5s` budget zachován. |
| **`M3` Mutation Kill Rate (8 cílených mutantů na `src/api/conditions.ts`)** | Unit: **4/8 (50 %)** · PBT: **3/8 (38 %)** · Kombinace: **4/8 (50 %)** | Zabity `M1` (non-object JSON), `M5` (date +1d), `M8` (extra key) + unit `M7` (stale metric). **Přežily `M2` (`NaN`/`Infinity`), `M3` (non-array `values`), `M4` (non-array row), `M6` (code >99)** — slepý `fc.jsonValue()` téměř nikdy nevygeneruje vnořenou ČHMÚ obálku `{ data: { data: { values: [...] } } }`. |
| **Kritický nález A/B hygieny (Git-History Leakage)** | **KONTAMINACE ODHALENA** | Builder v `shell`-only režimu spustil `git log --all` a `git show bf24482:...` a zkopíroval Run 1 řešení z `origin/integration/spec-15` (čas 4.1 min není platný pro srovnání rychlosti; mutation test zůstává 100 % platný, protože izoluje čistý přínos `property.test.ts` nad shodným `src/api/conditions.ts`). **Nutný fix před Run 2 (bod 4.1):** spouštět Run 2 v čistém `--single-branch` klonu `main` bez `integration/spec-15`, `baseline/spec-15-run1` a `ticket/*` refs v `.git`. *(Verifier kolo narazilo na 600 s `AgentIdleTimeoutError`.)* |

- **Verdikt mikro-benchmarku Fáze 2:** `M1` má **0 false positives** na celém Run 1; `M3` má **100 % spontánní adopci** a minimální latenci (**40 ms**), ale mutation testing odhalil, že samotné `fc.jsonValue()` nestačí — pravidlo o **structure-aware `fast-check` generátorech** bylo proto rovnou doplněno do `CODING_STANDARDS.md`. Největší praktický přínos benchmarku: včasné odhalení **git-history leakage** před spuštěním Run 2 (ošetřeno v bodu 4.1).

---

## Fáze 3 — Upgrade globálních skillů (`S1`, `S2`)

- [x] **3.1 (`S1` část 2) Upgrade `/Users/jirigrill/.agents/skills/pr/SKILL.md`**
  - Doplnit pravidla pro velké / spec-level PR (>500 řádků nebo multi-ticket): 2–3větý úvodní kontext, povinný doprovodný text ke každému vizuálu/diagramu, mapování požadavků → důkaz + limity ověření v `Evidence`, zohlednění binárních assetů v git historii v `Merge Danger`.
- [x] **3.2 (`S2`) Vlastní živý playbook v `retro` skillu**
  - Vytvořit `/Users/jirigrill/.agents/skills/retro/CUSTOM_PLAYBOOK.md` — dynamický katalog ověřených metod a nálezů z praxe i z internetu (pro opakované využití v budoucích `/retro` sessions):
    1. *Prose → Executable Guardrail Audit* (inventura `.md` souborů, přesun mechanických pravidel do lintu/typů/gatu, mazání duplicitního textu).
    2. *Adversarial Staff+ Review* (self-falsification, no filler/lint, cross-boundary & external I/O / UTC rollover trace, concrete failure trace).
    3. *Targeted Property-Based Testing* (seeded `fast-check` / Ephyra princip pro state machines a parsery).
    4. *Empirical Tool-Surface & Model Hygiene* (audit skutečného využití nástrojů v logách, mikro-benchmark před změnou tool-setu, evidence selhávajících/rubber-stamp modelů).
    5. *Sandbox & Pipeline Resilience* (cache env vars při izolovaném `$HOME`, minimal-diff fix kola, checkpoint/resume místo destruktivního resetu).
    6. *Experimental Hygiene & Isolated Change Validation pro A/B běhy* (z `@copyconstruct` gistu + praxe Run 2): **každou změnu z retra nejprve validovat izolovaně cíleným testem** (unit/smoke test pro deterministické změny, levný izolovaný mikro-test proti reálnému repro commitu pro promptové/modelové změny), a teprve potom testovat celý balík end-to-end; vždy mít předem stanovený minimální efekt/práh, path check z logů před měřením, neměnit harness uprostřed běhu a nezahazovat selhání způsobená testovaným systémem.
    7. *Watchlist externích nástrojů pro větší / ne-TS repa* (z `@leostera`): `semguard` (`semguard.leostera.dev` — deterministické `.md` guardrails v polyglot repozitářích bez vlastního AST linteru) a `git-twig` (`twig.leostera.dev` — APFS CoW worktrees pro velká monorepa).
  - Přidat 1 čistý odkaz z `/Users/jirigrill/.agents/skills/retro/SKILL.md` na `CUSTOM_PLAYBOOK.md` (snadno udržitelný i při upstream aktualizaci `retro` skillu).

#### Výsledky validací Fáze 3 (`S1`, `S2`)

| Změna | Typ validace | Výsledek | Klíčové pozorování |
|---|---|---|---|
| **`S1`** `/Users/jirigrill/.agents/skills/pr/SKILL.md` | Audit 4 prvků + shoda s `pr-body-prompt.md` + dry-check proti Run 1 PR #28 (`main..baseline/spec-15-run1`) | **PASS** | Všechny 4 prvky (2–3větý úvodní kontext, doprovodný text ke všem vizuálům, Spec→důkaz + limity ověření v `Evidence`, binární assety v git historii v `Merge Danger`) jsou pokryté a 100 % konzistentní s `pr-body-prompt.md` (`+6` řádků, celkem 176 řádků / 683 slov). Dry-check nad PR #28 (`80 files, +8861/-789`, 9 binárních assetů vč. 4× `public/audio/*.mp3`) přímo spouští pravidla pro velká PR i binární assety. |
| **`S2`** `retro/CUSTOM_PLAYBOOK.md` + odkaz v `retro/SKILL.md` | Audit struktury, odkazu, pokrytí 7 metod a délky | **PASS** | `retro/SKILL.md` má 1 čistý řádkový odkaz (`+1` řádek, celkem 45 řádků); `CUSTOM_PLAYBOOK.md` je kompaktní (**42 řádků / 639 slov**, bez bloatu) a pokrývá všech 7 metod včetně empirických nálezů z Fází 0–2 (`shell`-only `-31.1 %` tok, `R5` 1:1 kontrola `qwen3.8-flash`, mutation testing & structure-aware `fast-check`, izolace proti git-history leakage přes `--single-branch` klon). |
| **Chezmoi / git stav** | `chezmoi status` & `chezmoi managed` | **INFO** | `/Users/jirigrill/.agents/skills` není samostatné git repo, ale je spravováno přes `chezmoi` (`~/.local/share/chezmoi/dot_agents/skills/`). `pr/SKILL.md` a `retro/SKILL.md` jsou sledované (aktuálně `MM`), nový `retro/CUSTOM_PLAYBOOK.md` není v `ADOPT_ROOTS` — pro synchronizaci je potřeba `chezmoi add ~/.agents/skills/retro/CUSTOM_PLAYBOOK.md`. |

---

## Fáze 4 — Zmrazení výchozího bodu, Run 2 a A/B vyhodnocení

- [x] **4.1 A/B hygiena zadání & tagy**
  - Zaznamenat stav zadání do manifestu Run 2: `#18` zůstává v aktuálním znění (shodné s dokončenou částí Run 1), `#19` zůstává beze změny (testujeme, zda `R5` + `M3` samy odhalí live ČHMÚ UTC-rollover 502 bug). *(Zapsáno v [manifest.md](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-run2/manifest.md); všech 9 issues `#15`–`#23` má 0 komentářů a je beze změny od `2026-12-08T10:35:17Z–19Z`.)*
  - V obou repozitářích commitnout všechny změny z Fází 1–2 a vytvořit tag `experiment/spec-15-run2-start`. *(Pushnuto na `origin` v `mountain-panorama@6ce5e63` i `sandcastle-runner`.)*
  - **Izolace proti git-history leakage (nález z Fáze 2):** Run 2 spustit v samostatném čistém `--single-branch` klonu `main` (bez `integration/spec-15`, `origin/integration/spec-15`, `baseline/spec-15-run1` a `ticket/*` refs v `.git`), aby `shell`-only Builder nemohl číst Run 1 řešení přes `git log --all` / `git show`. *(Připraven klon `/Users/jirigrill/Developer/mountain-panorama-run2` přes `--single-branch --branch main --no-tags`; `git for-each-ref` má pouze `refs/heads/main` a `refs/remotes/origin/main`; `pnpm verify` 4/4 pass; `sandcastle-runner --dry-run` ověřen.)*
- [x] **4.2 Spuštění Run 2**
  - Spustit `sandcastle-runner` nad Spec #15 z `main` na nové integrační větvi (`integration/spec-15-run2`, aby PR #28 / `integration/spec-15` zůstalo nedotčené). *(Dokončeno: všech 8/8 ticketů `#16`–`#23` + `final-review` + `final-fix` + `pr-body` mergnuto na `integration/spec-15-run2@a437c18`, PR #29 Ready for Review. Pozn.: Pokus 1 po 6 min zastaven kvůli remote git-history leakage `git fetch origin integration/spec-15` a restartován nad čistým lokálním bare mirrorem; během běhu po souhlasu uživatele odebrán `R2` `checkConfigGuardrail` kvůli deterministickému Catch-22 deadlocku na `#23`, přičemž všechna ztracená kola i 8× 600 s timeoutů jsou plně započítána v metrikách.)*
- [x] **4.3 Sběr metrik a A/B srovnání**
  - Archivovat logy do `sandcastle-runner/retro/spec-15-run2/` ([metrics-run2.md](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-run2/metrics-run2.md), [metrics-run2.json](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-run2/metrics-run2.json), [compute_metrics.py](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-run2/compute_metrics.py), [pr-29-body.md](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-run2/pr-29-body.md)).
  - Kompletní A/B srovnání **Run 2 (`integration/spec-15-run2`, PR #29) vs. Run 1 (`baseline/spec-15-run1`, PR #28)**:

#### Výsledek A/B experimentu — Run 2 vs. Run 1 (Fáze 4.3)

| Metrika | Run 1 (`baseline/spec-15-run1`) | Run 2 (`integration/spec-15-run2`) | Delta |
|---|---:|---:|---:|
| **Celkem — Sessions (exportované)** | 90 | 112 | +24.4 % |
| **Celkem — Wall-clock / Agent-time** | 283.3 m / 463.5 m | **285.9 m / 426.9 m** | +0.9 % / **-7.9 %** |
| **Celkem — Total / Uncached tokens** | 130.76M / 10.20M | **108.60M** / 12.66M | **-16.9 %** / +24.1 % |
| **Celkem — Output / Reasoning / Cache read** | 760.9k / 1.17M / 120.56M | 1.13M / 1.01M / **95.94M** | +48.8 % / -13.9 % / **-20.4 %** |
| **Merged-only — Wall-clock / Agent-time** | 193.3 m / 241.9 m | 251.3 m / 329.6 m | +30.0 % / +36.3 % |
| **Waste % (Agent-time / Total tokens)** | 47.8 % / 41.3 % | **22.8 % / 21.9 %** | **-25.0 p.b. / -19.4 p.b.** |
| **Builder (`deepseek`, All) — Time / Total tok** | 273.4 m / 95.55M | **159.3 m / 40.50M** (`1,041× shell`, 0 ostatních) | **-41.7 % / -57.6 %** |
| **Verifieři + Debate + Consensus (All)** | 189.4 m / 35.17M | 267.0 m / 68.02M *(efekt `R5` + `qwen3.8-flash`)* | +41.0 % / +93.4 % |
| **Final-review false positives** | více style/nitpicků | **0 false positives** (6 reálných integračních bugů) | čistý signál |
| **Live `wrangler dev` `/api/conditions` (`#19`)** | **502 Bad Gateway** (UTC-rollover bug) | **200 OK** (reálná data ČHMÚ: `-8.1 °C`, `6,5 m/s`, `38 cm`) | **PASS** |
| **`pnpm verify` / `pnpm test:e2e`** | 93 testů (0 PBT) / 3 E2E (25.6 s) | **102 testů (8× `fast-check` PBT, 3.33 s) / 4 E2E (14.9 s)** | +8 PBT, rychlejší E2E |
| **PR body (`S1`) & binární assety** | PR #28 (56 L, „Two-way“, 12.6 MB MP3) | **PR #29** (95 L, Spec→důkaz + limity, **One-way**, 1.01 MB MP3) | **PASS** |

---

## Fáze 5 — Case Study / Blog Post („Lessons Learned & A/B Benchmark“)

*Cíl: sepsat ucelený, daty podložený článek z celého cyklu: Baseline Run 1 → Retro & externí zdroje → Izolované mikro-benchmarky (`R7` `shell`-only, `R5` adversarial review, `R1`–`R4`) → Kompletní A/B Run 2 vs. Run 1.*

- [x] **5.1 Konsolidace dat a příběhu (`sandcastle-runner/retro/spec-15-case-study.md`)**
  - Posbírat finální srovnávací tabulky z Fází 0, 1.7 a 4.3 (Run 1 baseline vs. izolované mikro-testy vs. Run 2 celý balík). *(Hotovo v [spec-15-case-study.md](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-case-study.md) a [spec-15-case-study-charts.json](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-case-study-charts.json).)*
- [x] **5.2 Draft blog postu**
  - Připravit čitelnou verzi pro publikaci (jasná narativní linka, tabulky/grafy, konkrétní lessons learned přenositelné do jiných agentních pipeline). *(Hotovo: anglický engineering case-study draft v [spec-15-case-study.md](file:///Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-case-study.md) se 6 `[CHART: <id>]` placeholdery připravenými pro převod na TypeScript stránku s interaktivními grafy.)*
