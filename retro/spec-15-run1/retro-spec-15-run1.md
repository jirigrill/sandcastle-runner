# /retro — Spec #15 / PR #28 (`baseline/spec-15-run1`)

Provedeno podle `/Users/jirigrill/.agents/skills/retro/SKILL.md` nad celým vývojem PR #28 (`mountain-panorama@0a78a88`, `sandcastle-runner@54328ad`, 90 OpenCode sessions, 21 commitů, task logy a všech 7 bodů z `spec-15-retro-notes.md`).

> **Stav:** Jen analýza a návrhy — žádné úpravy repozitářů ani merge PR #28 nebyly provedeny.

---

## Nálezy seřazené podle závažnosti

### P0 — Kritické (největší ztráta času/tokenů nebo přímý produkční bug)

#### 1. Ticket #18 churn + destruktivní `git reset --hard` při resume (`sandcastle-runner` + spec kvalita)
- **Kategorie:** Information access / Pipeline resilience / Tool economy
- **Dopad v Run 1:** **31 zahozených sessions, 183 min agent-času, 37.84M tokenů** (70 % veškeré ztráty v celém Run 1).
- **Kořenové příčiny (3 vrstvy):**
  1. **Chybějící browser-media invarianty ve specifikaci #18:** Builder opakovaně narážel až přes zamítnutí Verifierů na specifika reálných prohlížečů (synchronní `audio.play()` v gesture handleru, crossfade spouštěný přes `timeupdate` před koncem místo `ended`, load timeout, race při preloadu v shuffle-bagu). Jakmile se do issue #18 doplnila sekce `## Implementation notes`, prošel #18 na 2 čistá kola.
  2. **Scope creep v fix kolech:** Při opravě R1 si Builder sám přidal složitou vlastní abstrakci (`NetworkStatus` + backoff + `online` recovery), kterou Verifieři v R2–R3 museli auditovat a našli v ní edge-case bugy. [implement-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/implement-prompt.md) neodlišuje R1 od fix-kol a explicitně nezakazuje přidávat nevyžádané abstrakce při opravách.
  3. **Ztráta rozdělané práce při přerušení ([ticket-pipeline.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/ticket-pipeline.ts#L66)):** `git reset --hard sha` bezpodmínečně smaže lokální větev `ticket/<id>` při každém novém spuštění [run-spec.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/run-spec.ts), i když na ní jsou 2–3 kola zkomitované práce.

#### 2. Live `/api/conditions` vrací `502 Bad Gateway` (slepé místo offline testů)
- **Kategorie:** Automated checks / Information access
- **Dopad v Run 1:** Produkční proxy `src/api/conditions.ts` při lokálním `wrangler dev` 8. 12. 2026 selhává 100 % requestů s `502`, přestože prošlo 93/93 unit testů a 3/3 E2E testů.
- **Kořenová příčina:**
  - `src/api/conditions.ts` stahuje pouze dnešní UTC datum (`YYYYMMDD`) bez fallbacku na včerejší soubor (ČHMÚ má zpoždění publikace i denní mezeru `00:00–01:05 UTC`).
  - Všechny testy používaly zmrazené datum `2026-12-07` (`vi.setSystemTime`), E2E běželo proti `vite preview` s `page.route()` mockem (bez Workeru), `#23` testovalo jen `wrangler deploy --dry-run` a 4xx routy.

#### 3. Playwright cache izolace v Seatbelt sandboxu ([sandbox.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/sandbox.ts))
- **Kategorie:** Tool economy / Information access
- **Dopad v Run 1:** `#22` Builder byl **nejpomalejší single-round Builder v celém běhu** (**24.9 min, 11.55M tokenů**), protože musel v dočasném Seatbelt `$HOME` stahovat a debugovat Chromium; host-side `pnpm test:e2e` na konci [run-spec.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/run-spec.ts) pak stejně selhal a final-review Verifieři v sandboxu nemohli E2E spustit.
- **Kořenová příčina ([sandbox.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/sandbox.ts#L32), [L93-L99](file:///Users/jirigrill/Developer/sandcastle-runner/src/sandbox.ts#L93-L99)):** [sandbox.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/sandbox.ts) sice mountuje `/Users/jirigrill/Library/Caches/ms-playwright` (pokud existuje), ale **nenastavuje `PLAYWRIGHT_BROWSERS_PATH` v env agenta**, přičemž Seatbelt přepisuje `$HOME` na `/private/var/folders/.../T/sandcastle-seatbelt-*`. Playwright tak hledá v prázdném sandbox `$HOME`.

---

### P1 — Vysoká (zbytečná kola, chybějící deterministické kontroly, spolehlivost modelů)

#### 4. Deterministické brány propustily mechanické porušení `AGENTS.md`
- **Kategorie:** Automated checks / Coding standards
- **Dopad v Run 1:**
  - **Zakázané úpravy configů:** `#22` upravil `tsconfig.json` a `eslint.config.js` (proti pravidlu v `AGENTS.md`), oba `#22` Verifieři to přehlédli a chyba se chytila až v **Final Branch Review**, což vynutilo celý `final-fix` (11.4 min, 6.90M tokenů).
  - **Silent catch úniky:** `eslint.config.js` má vlastní pravidlo `local/no-silent-catch`, ale to kontroluje jen prázdný `CatchClause` (`node.body.body.length === 0`). Úniky typu `.catch(() => {})`, `.catch(() => undefined)` nebo `catch { return; }` jím prošly a stály celá kola Verifierů na `#18`.
  - **Chybějící CI / pre-commit guardrail v `mountain-panorama`:** Repozitář nemá `.github/workflows/` ani `.husky/` — `pnpm verify` běží jen když ho pustí runner/člověk. (Dle `retro/SKILL.md` je repo bez CI/hooku samostatný nález.)

#### 5. Výběr Verifier modelů a timeouty (`sandcastle-runner`)
- **Kategorie:** Tool economy / Pipeline reliability
- **Dopad v Run 1:**
  - `glm-5.3-flash`: gumové razítko (3/3 chybná kola na `#18` schválil s 0 issues).
  - `mimo-v2.6-flash`: 2/2 `AgentIdleTimeoutError` (600 s v tichém reasoningu) → zabito `#19` (ztráta 15 m + 5.50M tokenů) a `#18`.
  - `qwen3.8-flash` + `hy4-flash`: výborný pár (nezávislí, chytali reálné bugy a korigovali se v debatě), ale při final-review nad celým 8-ticket diffem narazil `qwen3.8-flash` na 600 s idle timeout při čekání na `Standards`+`Spec` subagenty (vyřešeno zvýšením na `1200 s` v `54328ad`).

#### 6. Kvalita PR #28 a mezery v `pr/SKILL.md` + `pr-body-prompt.md`
- **Kategorie:** Coding standards / Skills
- **Dopad v Run 1:** PR #28 (~8.8k řádků, 8 sub-issues) postrádalo:
  1. **Úvodní kontext (2–3 věty):** co PR jako celek dodává a co nahrazuje (`pr/SKILL.md` plošně říká *"Skip all preambles"*).
  2. **Komentář k vizuálům:** file tree a Mermaid diagram neobsahovaly stručný popis toho, co se v komponentách děje (porušení `pr/SKILL.md:154` *"Place each visual next to the short text it supports"*).
  3. **Plnohodnotnou sekci `Evidence`:** pouhé počty testů (`93 passed`, `3 passed`) nedokládají splnění jednotlivých požadavků Spec #15 (`#16`–`#23`), chybí UI screenshoty a explicitní limity ověření (offline mocky vs live ČHMÚ/HLS).
  4. **Přesnější `Merge Danger`:** označení `Two-way` / `Moderate` zamlčelo **one-way dopad do git historie** (~12.6 MB binárních MP3 v `public/audio/` zůstane v historii i po `git revert`) a **repo-wide** rozsah přepisu.

---

### P2 — Střední (optimalizace a čistota A/B experimentu)

#### 7. `AGENTS.md` a `GLOSSARY.md` (pozitivní nález + drobné zlepšení)
- **Kategorie:** Global AGENTS.md / Navigation / No-ops
- `AGENTS.md` (37 řádků) a `GLOSSARY.md` (37 řádků) jsou příkladně stručné, bez no-op balastu. Jediné, co chybí, je explicitní pointer na to, že E2E testy patří pod `tests/e2e/` (aby `tsconfig.json` / `eslint.config.js` nemusely být měněny).

#### 8. A/B hygiena pro Run 2
- GitHub issue `#18` má aktuálně v těle přidanou sekci `## Implementation notes` z poloviny Run 1. Před Run 2 je třeba vědomě rozhodnout, zda:
  - **Varianta A (čistý A/B test nastavení/pipeline):** vrátit issue `#18` do původního znění (bez `## Implementation notes`), aby oba běhy měly 100 % identické zadání.
  - **Varianta B (test zlepšených specifikací + pipeline):** nechat `## Implementation notes` (nebo obdobně zpřesnit i `#19` o včerejší fallback) a v reportu to explicitně evidovat jako změněnou proměnnou.

---

## Konkrétní návrhy úprav pro Run 2 (k posouzení a sloučení s externími podklady)

| # | Cíl | Konkrétní změna | Očekávaný efekt |
|---|---|---|---|
| **A1** | [sandbox.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/sandbox.ts#L19-L32) + [run-spec.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/run-spec.ts) | V `createAgent()` přidat `PLAYWRIGHT_BROWSERS_PATH: PLAYWRIGHT_CACHE_DIR` (pokud existuje) a v [run-spec.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/run-spec.ts) před spuštěním ověřit/varovat, pokud Chromium na hostu chybí. | Úspora ~15–20 min a ~8M tokenů na `#22`; E2E funkční i uvnitř Verifier sandboxu. |
| **A2** | [ticket-pipeline.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/ticket-pipeline.ts#L16-L43) | Do `runDeterministicGates()` přidat **config-guardrail**: selhat okamžitě (před Verifiery), pokud diff mění `tsconfig.json`, `eslint.config.js`, `vitest.config.ts` nebo `package.json` `scripts` bez explicitní autorizace v textu ticketu. | Chytí chybu typu `#22` za 1 sekundu místo 11.4 min + 6.90M tokenů ve `final-fix`. |
| **A3** | [implement-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/implement-prompt.md) | Přidat instrukci pro fix-kola (`round >= 2`): **minimal diff, opravit výhradně hlášené defekty, nepřidávat nevyžádané nové abstrakce/subsystémy**. | Omezí scope creep a ping-pong v R2–R3 (hlavní příčina churnu na `#18`). |
| **A4** | [ticket-pipeline.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/ticket-pipeline.ts#L56-L68) | Přidat volitelný flag `--resume-ticket` (nebo checkpoint místo bezpodmínečného `git reset --hard sha`), aby přerušení v R2–R3 nezahodilo dosavadní práci. | Eliminuje ztrátu desítek minut při pádu runneru nebo timeoutu. |
| **A5** | [eslint.config.js](file:///Users/jirigrill/Developer/mountain-panorama/eslint.config.js#L4-L21) | Rozšířit `local/no-silent-catch` i na prázdné `.catch(() => {})` / `.catch(() => undefined)` a `catch` bloky obsahující jen prázdný `return;` bez logu/typu. | Odstraní mechanické zamítání Verifiery předem v `pnpm verify`. |
| **A6** | `mountain-panorama/.github/workflows/verify.yml` | Přidat minimální CI workflow spouštějící `pnpm verify` na PR/push (vč. poznámky pro volitelný live smoke skript `pnpm smoke:conditions` mimo offline CI). | Napraví chybějící repo guardrail; oddělí deterministické CI od volitelné live kontroly ČHMÚ. |
| **A7** | [conditions.ts](file:///Users/jirigrill/Developer/mountain-panorama/src/api/conditions.ts) / Spec `#19` | Doplnit fallback na včerejší UTC datum (`YYYYMMDD - 1 day`) při 404/prázdném dni z ČHMÚ + freshness check (včetně unit testu na UTC rollover 00:15 UTC). | Opraví produkční `502 Bad Gateway` při ČHMÚ lagu i kolem půlnoci UTC. |
| **A8** | [pr/SKILL.md](file:///Users/jirigrill/.agents/skills/pr/SKILL.md) + [pr-body-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/pr-body-prompt.md) | 1) Povolit 2–3větý úvodní kontext pro velké/spec-level PR (>500 řádků / multi-ticket). 2) Vynutit krátký doprovodný text ke každému vizuálu/diagramu. 3) V `Evidence` vyžadovat mapování požadavků spec → důkaz + explicitní limity ověření (+ screenshoty u UI). 4) V `Merge Danger` zmínit binární assety v git historii jako one-way aspekt. | Čitelné, auditovatelné PR popisy bez slepých míst. |
| **A9** | [cli.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/cli.ts#L22-L23) + [verifier.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/verifier.ts#L22-L110) + [run-spec.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/run-spec.ts#L233) | Ponechat `hy4-flash` + `qwen3.8-flash` jako výchozí Verifier pár (nikdy `glm-5.3-flash` ani `mimo-v2.6-flash`), zachovat `idleTimeoutSeconds: 1200` pro final-review a zvážit stejný heartbeat/1200s limit i při větších ticketech. | Stabilní běh bez 600s killů a bez gumového razítka. |

---

## Odkazy na všechny soubory `sandcastle-runner`

### `src/`
- [cli.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/cli.ts)
- [github.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/github.ts)
- [run-spec.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/run-spec.ts)
- [sandbox.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/sandbox.ts)
- [scheduler.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/scheduler.ts)
- [shell.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/shell.ts)
- [ticket-pipeline.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/ticket-pipeline.ts)
- [verifier.ts](file:///Users/jirigrill/Developer/sandcastle-runner/src/verifier.ts)

### `prompts/`
- [implement-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/implement-prompt.md)
- [review-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/review-prompt.md)
- [review-debate-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/review-debate-prompt.md)
- [review-consensus-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/review-consensus-prompt.md)
- [merge-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/merge-prompt.md)
- [final-review-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/final-review-prompt.md)
- [final-fix-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/final-fix-prompt.md)
- [pr-body-prompt.md](file:///Users/jirigrill/Developer/sandcastle-runner/prompts/pr-body-prompt.md)
