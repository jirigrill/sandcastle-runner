# Baseline Metrics — Spec #15 / PR #28 (Run 1)

- **Baseline tag:** `baseline/spec-15-run1`
- **mountain-panorama:** `0a78a88fdbbba7612c8af6b9185bad53ff835f8f` (PR #28, unmerged baseline)
- **sandcastle-runner:** `54328ad5ef1d5ae0b5ac91a822a26d2cde8f40ff`
- **Raw dataset:** `metrics-run1.json` (parsed from 90 exported OpenCode sessions in `~/.local/share/opencode/sandcastle-sessions/` + `.system_generated/tasks/task-*.log` + `git log main..baseline/spec-15-run1`; 1 manual 7.2 s diagnostic `websearch` test excluded).

> **Metodická poznámka k ceně a subagentům:**
> - Provider `opencode-go` v session exportech reportuje `cost: 0` (paušální / subscription účtování bez per-token USD ceny). Primární A/B metriky pro srovnání s Run 2 jsou tedy **wall-clock čas**, **agent-time**, **total tokens**, **uncached tokens** (`input + output + reasoning + cache_write`) a **output + reasoning tokens**.
> - `qwen3.8-flash` u `opencode-go` účtuje téměř celý vstup jako `cache_read` (nízký `input`) a reasoning vkládá do `output` (`reasoning: 0`).
> - Interní child subagenti (`Standards`/`Spec` uvnitř `code-review`) nejsou exportováni jako samostatné JSON soubory v `sandcastle-sessions/`, ale 3 zabité `AgentIdleTimeoutError` (600 s) běhy jsou zachyceny zvlášť z task logů (+30 min promarněného wall-clock času, bez exportovaného JSON).

---

## 1. Souhrn (Grand Totals)

| Rozsah | Sessions | Wall-clock | Agent-time | Total tokens | Input | Output | Reasoning | Cache read | Uncached (`in+out+reas+cw`) | Cost |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Celkem (všechny exportované)** | **90** | **283.3 min** (4 h 43 m) | **463.5 min** (7 h 44 m) | **130.76M** | 5.60M | 760.9k | 1.17M | 120.56M | 10.20M | $0 |
| **Čistý průchod (Merged-only)** | **53** | **193.3 min** (3 h 13 m) | **241.9 min** (4 h 02 m) | **76.81M** | 3.01M | 424.4k | 600.3k | 71.07M | 5.74M | $0 |
| **Ztráta (Aborted / Retried)** | **37** (41 %) | **181.7 min** | **221.5 min** (48 %) | **53.95M** (41 %) | 2.59M | 336.5k | 570.2k | 49.49M | 4.46M | $0 |
| **Neexportované timeouty (3× 600 s)** | 3 | +30.0 min | +30.0 min | N/A | N/A | N/A | N/A | N/A | N/A | $0 |

---

## 2. Rozpad po sub-issues a fázích (Merged-only — čistý baseline)

| Ticket / Fáze | Merge commit | Kola (B/V/D/C) | Sessions | Wall-clock | Agent-time | Total tokens | Uncached | Output | Reasoning | Cache read |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **#16** Bootstrap SPA + Catalog | `b1fdf60` | 1R (1B, 2V) | 3 | 7.3 m | 9.1 m | 4.65M | 367.5k | 19.0k | 37.6k | 4.29M |
| **#17** Dual-slot HLS + crossfade | `d2d4195` | 2R (2B, 4V, 2D, 1C) | 9 | 28.2 m | 34.5 m | 6.68M | 772.0k | 38.6k | 112.1k | 5.91M |
| **#20** StreamHealth + cooldowns | `a73d04b` | 1R (1B, 2V) | 3 | 16.9 m | 18.8 m | 4.07M | 374.7k | 22.4k | 69.6k | 3.69M |
| **#19** ČHMÚ `/api/conditions` | `1bcb031` | 1R+D (1B, 2V, 2D, 1C) | 6 | 19.2 m | 22.1 m | 9.59M | 626.5k | 52.9k | 69.7k | 8.96M |
| **#21** Conditions prefetch + Overlay | `85d2ffd` | 2R+D (2B, 4V, 2D, 1C) | 9 | 28.1 m | 34.1 m | 17.24M | 1,084.5k | 80.2k | 95.5k | 16.15M |
| **#18** Soundtrack (po přidání notes) | `f17644e` | 2R+D (2B, 4V, 2D, 1C) | 9 | 37.7 m | 44.2 m | 7.83M | 987.7k | 81.2k | 92.6k | 6.84M |
| **#23** Cloudflare Workers + README | `aad22d1` | 1R (1B, 2V) | 3 | 8.9 m | 11.9 m | 4.46M | 322.5k | 27.7k | 22.6k | 4.14M |
| **#22** Playwright E2E smoke | `43005a4` | 1R+MF (1B, 2V, 1MF) | 4 | 32.6 m | 37.8 m | 11.55M | 428.1k | 39.2k | 40.4k | 11.13M |
| **PR body** (draft PR) | — | 1 session | 1 | 0.7 m | 0.7 m | 0.04M | 16.0k | 0.8k | 0.4k | 0.03M |
| **Final branch review** | — | 2V + 2D + 1C | 5 | 11.3 m | 17.2 m | 3.79M | 584.9k | 49.2k | 27.2k | 3.21M |
| **Final fix** (`spec-15-final-fix`) | `0a78a88` | 1 fix session | 1 | 11.4 m | 11.4 m | 6.90M | 174.3k | 13.1k | 32.6k | 6.73M |
| **CELKEM (Merged-only)** | **21 commitů** | **11B, 24V, 10D, 5C, 1MF, 1PR, 1FF** | **53** | **193.3 m** | **241.9 m** | **76.81M** | **5.74M** | **424.4k** | **600.3k** | **71.07M** |

---

## 3. Ztráty na abortovaných / opakovaných pokusech (Waste Breakdown)

| Ticket | Příčina restartu / ztráty | Sessions | Wall-clock | Agent-time | Total tokens | Uncached |
|---|---|---:|---:|---:|---:|---:|
| **#16** | 2 rané pokusy při ladění runneru/verifieru (`glm-5.3-flash`) | 4 | 23.5 m | 23.5 m | 10.61M | 616.7k |
| **#19** | 1 pokus zabitý `mimo-v2.6-flash` 600 s idle timeoutem (`task-790`) | 2 (+1 timeout) | 15.0 m (+10 m) | 15.0 m (+10 m) | 5.50M | 304.9k |
| **#18** | 3 kola churnu (Run A + `mimo-v2.6-flash` timeout + reset větve `ticket/18`) | 31 (+1 timeout) | 158.2 m (+10 m) | 183.0 m (+10 m) | 37.84M | 3,538.0k |
| **Final review** | 1 pokus zabitý `qwen3.8-flash` 600 s idle timeoutem (`task-1220`) | 0 (+1 timeout) | (+10 m) | (+10 m) | N/A | N/A |
| **CELKEM ZTRÁTA** | | **37 (+3 timeouty)** | **181.7 m (+30 m)** | **221.5 m (+30 m)** | **53.95M** | **4.46M** |

---

## 4. Rozpad podle role a modelu

### Podle role (Merged-only vs All)

| Role | Sessions (Merged / All) | Agent-time (Merged / All) | Total tokens (Merged / All) | Uncached (Merged / All) |
|---|---:|---:|---:|---:|
| `builder` | 11 / 22 | 126.3 m / 260.0 m | 48.17M / 88.15M | 1.77M / 3.59M |
| `verifier` | 24 / 38 | 76.7 m / 138.7 m | 16.87M / 28.42M | 2.64M / 4.59M |
| `debate` | 10 / 18 | 21.5 m / 44.9 m | 3.97M / 6.29M | 0.96M / 1.56M |
| `final-fix` | 1 / 1 | 11.4 m / 11.4 m | 6.90M / 6.90M | 0.17M / 0.17M |
| `consensus` | 5 / 9 | 3.3 m / 5.8 m | 0.35M / 0.46M | 0.15M / 0.25M |
| `merge-fix` | 1 / 1 | 2.0 m / 2.0 m | 0.50M / 0.50M | 0.03M / 0.03M |
| `pr-body` | 1 / 1 | 0.7 m / 0.7 m | 0.04M / 0.04M | 0.02M / 0.02M |

### Podle modelu (All 90 sessions)

| Model | Sessions | Agent-time | Total tokens | Input | Output | Reasoning | Cache read |
|---|---:|---:|---:|---:|---:|---:|---:|
| `deepseek-v4.1-flash` | 24 | 273.4 m | 95.55M | 2.57M | 358.8k | 673.5k | 91.76M |
| `hy4-flash` | 34 | 81.1 m | 21.05M | 2.37M | 100.1k | 415.9k | 17.74M |
| `qwen3.8-flash` | 17 | 62.8 m | 10.39M | 1.4k | 268.8k | 0 | 8.25M |
| `glm-5.3-flash` | 15 | 46.2 m | 3.77M | 655.8k | 33.2k | 81.1k | 2.80M |
