# Research: System 1 (Fast, Non-Reasoning) LLMs for Pre-Flight Routing & Post-Flight Diff Risk Triage

**Date:** 2026-12-20  
**Scope:** Primary-source evaluation of whether System 1 LLMs (e.g., Claude Haiku, GPT-4.1-mini/nano, Gemini Flash/Flash-Lite, non-thinking DeepSeek) are suitable for two gatekeeper roles in `sandcastle-runner` v2:
1. **Pre-flight task routing:** Classifying a standalone GitHub issue (title + body) into `direct` vs `subagents`.
2. **Post-flight diff risk triage (selective verification):** Inspecting `git diff --stat` + diff summary after deterministic tests pass to decide `ship` vs `escalate` (to an expensive System 2 cross-model code review).

---

## Executive Verdict

| Role in `sandcastle-runner` v2 | Suitable for System 1? | Primary Condition |
| :--- | :--- | :--- |
| **1. Pre-flight task routing** (`direct` vs `subagents`) | **Yes — Strong fit** | Pair with a strict structured schema, explicit boundary criteria, and deterministic overrides (e.g., multi-ticket spec → always `subagents`/`worktrees`). |
| **2. Post-flight diff risk triage** (`ship` vs `escalate`) | **Conditionally — Only as a high-recall risk-signal classifier, never as a correctness judge** | Must sit *behind* deterministic hard-escalation triggers (diff size, sensitive paths, test changes) and emit discrete risk-signal flags rather than a "looks correct" verdict. |

---

## 1. Pre-Flight Task Routing with System 1

### 1.1 Primary-Source Evidence

- **Anthropic — *"Building Effective Agents"*** ([anthropic.com/engineering/building-effective-agents](https://www.anthropic.com/engineering/building-effective-agents)) & **Claude Model Selection Docs**:
  - Identifies **Routing** as a foundational workflow pattern when an input falls into distinct categories that benefit from separate downstream pipelines.
  - Explicitly recommends routing easy/common classification and dispatch workloads to smaller, low-latency models (**Claude Haiku**) while reserving larger models (**Sonnet / Opus**) for complex execution and deep reasoning.
- **OpenAI — *"A Practical Guide to Building Agents"*** & **Reasoning Best Practices** ([platform.openai.com/docs/guides/reasoning-best-practices](https://platform.openai.com/docs/guides/reasoning-best-practices)):
  - Distinguishes **Planners** (reasoning / o-series models) from **Workhorses** (fast non-reasoning models like GPT-4o-mini / GPT-4.1-mini).
  - Recommends fast non-reasoning models for the **Triage / Router** layer (intent classification and handoff to specialist workflows), reserving reasoning models for high-ambiguity planning and execution.
  - Prescribes a concrete calibration workflow: *build and validate the router with a frontier model first to establish a ground-truth baseline, then downgrade the router to a System 1 model once it passes the eval suite.*
- **RouteLLM** — Ong et al., LMSYS / UC Berkeley ([arXiv:2406.18665](https://arxiv.org/abs/2406.18665)):
  - Demonstrates **>2× cost reduction** on MT-Bench and Chatbot Arena while maintaining strong-model response quality by dynamically routing queries using an adjustable threshold parameter ($\alpha$) that directly trades cost against quality.
  - Shows strong transfer across unseen model pairs, confirming that coarse task-complexity routing generalizes well.
- **Hybrid LLM** ([arXiv:2404.14618](https://arxiv.org/abs/2404.14618)) & **RouterBench** ([arXiv:2403.12031](https://arxiv.org/abs/2403.12031)):
  - Quality-aware routing (predicting the expected *capability gap* rather than a vague "easy/hard" label) reduces expensive-model calls by **up to 40%** with negligible quality loss, and supports test-time threshold tuning.
- **FrugalGPT** — Chen, Zaharia, Zou, Stanford ([arXiv:2305.05176](https://arxiv.org/abs/2305.05176)):
  - Shows that 70–90% of routine inputs do not require frontier-tier orchestration; cascading/routing cuts inference costs by up to **98%** at parity accuracy (or improves accuracy up to **+4%** at equal cost).

### 1.2 Failure Modes in Pre-Flight Routing

1. **Underspecified issues look "simple":** A 3-line GitHub issue (*"Fix race condition in session cache"*) has low textual complexity but high architectural complexity. A pure text classifier reading only title + body will under-route terse, high-risk issues to `direct`.
2. **Routing Plateau** (RouterBench follow-up literature): Classifiers relying solely on surface prompt text hit an accuracy ceiling when complexity depends on codebase structure rather than issue phrasing.
3. **Asymmetric misrouting cost:**
   - **False Positive (`direct` task routed to `subagents`):** Costs extra tokens/latency (mild, bounded).
   - **False Negative (`subagents` task routed to `direct`):** Risk of incomplete multi-subsystem implementation or thrashing in a single context window (higher, though partially mitigated if `direct` can escalate or fail fast).

### 1.3 Recommended Prompt & Schema Design

Do **not** ask System 1 *"Is this task simple or complex?"* Ask it to extract concrete **structural signals** and derive the route deterministically (or require explicit signal justification):

```json
{
  "signals": {
    "multiSubsystem": true,
    "greenfieldComponent": false,
    "externalApiOrAuth": false,
    "schemaOrMigration": false,
    "concurrencyOrStateMachine": false,
    "ambiguousAcceptanceCriteria": true
  },
  "estimatedFilesTouched": "1-3 | 4-10 | 10+",
  "route": "direct | subagents",
  "confidence": "high | medium | low",
  "rationale": "One-sentence justification referencing issue text."
}
```

- **Default bias:** Route to `subagents` whenever `confidence === "low"` or `>= 2` complexity signals are true (or any single high-blast-radius signal like `schemaOrMigration` or `externalApiOrAuth` is true).
- **Zero-LLM fast paths:** Multi-ticket specs, explicit CLI flags (`--mode`), or issues tagged with repo complexity labels bypass the System 1 router entirely.

---

## 2. Post-Flight Diff Risk Triage with System 1

### 2.1 Where System 1 Succeeds vs. Where It Fails

Empirical research on LLM-as-a-Judge and automated code review draws a sharp line between **surface/structural risk classification** and **semantic correctness verification**:

#### Where System 1 Succeeds
- **Localized, small diffs (<10–50 lines):** In *Bigger Isn't Always Better: A Comparative Evaluation of LLMs for Automated Code Review* — Kumar et al. ([arXiv:2606.15689](https://arxiv.org/abs/2606.15689)), **Claude Haiku 4.5** outperformed larger non-reasoning **Claude Sonnet 4.6** on overall F1 (**0.365 vs 0.343**) with **~18% higher recall** at a fraction of the cost—specifically when diffs were small and localized.
- **Concrete rubric / risk-signal detection:** Fast non-reasoning models reliably detect *explicit, observable risk features* in a diff summary (e.g., *"touches auth middleware"*, *"modifies SQL query"*, *"deletes or weakens a test assertion"*, *"adds a new dependency"*, *"changes public API signature"*).

#### Where System 1 Fails (Critical Risks for a Binary Escalation Gate)
1. **Catastrophic degradation on large diffs:** Kumar et al. ([arXiv:2606.15689](https://arxiv.org/abs/2606.15689)) found **diff size is the dominant predictor of review accuracy**: F1 collapses from **0.657** on diffs under 10 lines down to **0.043** on diffs over 150 lines. Real-world PRs also show >90% F1 degradation relative to synthetic bug-injection benchmarks. A System 1 model reading a large diff or compressed summary will miss cross-file bugs.
2. **Leniency bias & rubber-stamping:** Thakur et al., *Judging the Judges: Evaluating Alignment and Vulnerabilities in LLMs-as-Judges* ([arXiv:2406.12624](https://arxiv.org/abs/2406.12624)), proved that only frontier models achieve reasonable absolute alignment with human judgments. Smaller models exhibit poor absolute calibration, high prompt sensitivity, and a pronounced **leniency bias**—approving outputs as "correct" whenever criteria are slightly ambiguous.
3. **Susceptibility to superficial framing & sycophancy:** Moon et al. (Findings of EACL), *Don't Judge Code by Its Cover: Exploring Biases in LLM Judges for Code Evaluation* ([arXiv:2505.16222](https://arxiv.org/abs/2505.16222)), tested LLM code judges across 5 languages (C++, Python, Java, JS, Go) and found all models vulnerable to 6 superficial biases—including **self-declared correctness comments**, **authority framing**, **misleading docstrings**, and **illusory complexity**. Crucially, prompting the judge to reason step-by-step or generate test cases **failed** to eliminate these biases.
4. **High false-negative rates on subtle logic & security bugs:** Empirical vulnerability-detection studies comparing non-reasoning models against reasoning models (o1, DeepSeek-R1) show that non-reasoning models rely on surface syntax/keyword matching and suffer high **false-negative rates** on multi-step data-flow flaws, taint propagation, race conditions, and subtle business-logic regressions. Reasoning models (System 2) achieve significantly higher recall on deep semantic flaws because internal CoT traces control and data flow across statements.
5. **Overconfidence & uncalibrated probabilities:** Zheng et al. ([arXiv:2306.05685](https://arxiv.org/abs/2306.05685)) and subsequent calibration studies show LLM judges cluster stated confidence near 90–100% even when empirical accuracy drops sharply, making raw scalar confidence scores unreliable as standalone escalation thresholds.

### 2.2 The Key Design Distinction

> **Do not ask System 1: *"Is this diff bug-free?"*** (It will rubber-stamp plausible-looking bugs due to leniency bias and shallow semantic tracing.)  
> **Ask System 1: *"Does this diff exhibit any risk signals that warrant a System 2 review?"***

Reframing post-flight triage from **correctness verification** to **risk-signal classification** aligns the task with what System 1 models actually do well, while leaving semantic correctness verification to deterministic tests + System 2 cross-model review.

---

## 3. Concrete Guardrails & Calibration Rules for `sandcastle-runner`

Because the cost of a **false negative** (shipping a subtle security/logic bug) is much higher than a **false positive** (paying for one System 2 code review), post-flight triage must be engineered as a **fail-closed, recall-first cascade**:

### 3.1 Layer 1: Deterministic Hard-Escalation Triggers (Zero LLM, Always Escalate)
Run these checks in code *before* calling System 1. If **any** trigger fires, skip System 1 and immediately escalate to System 2 review:

| Trigger | Rationale (Primary Source) |
| :--- | :--- |
| **Diff size > 150 changed lines** (or > 5 files touched) | Review F1 collapses from 0.657 (<10 LOC) to 0.043 (>150 LOC) ([arXiv:2606.15689](https://arxiv.org/abs/2606.15689)). |
| **Sensitive path match** (`auth`, `security`, `crypto`, `billing`, `permissions`, `migrations`, `sandbox`, `.github/workflows`, `package.json`/lockfiles) | Non-reasoning models have high FN rates on security/privilege flaws; deterministic path rules have 100% recall. |
| **Test suite weakened** (deleted test files, added `.skip`/`.only`, decreased assertion count, or modified existing assertions without adding new tests) | Prevents an agent from gaming deterministic tests and passing a shallow System 1 check. |
| **Execution struggle** (agent required > 1 retry/resume after deterministic gate failure, or ran in `subagents`/`worktrees` mode) | Prior failures correlate strongly with brittle workarounds and hidden regressions. |
| **New external dependency or shell/network call introduced** | High blast radius; deterministic regex/AST check is trivial and exact. |

### 3.2 Layer 2: System 1 Risk-Signal Triage (Only for Small, Clean Diffs)
Only diffs that pass **all** Layer 1 deterministic checks reach System 1. System 1 receives the **full unified diff** (since it is guaranteed ≤ 150 lines—never a lossy summary) plus the original issue acceptance criteria.

- **Structured boolean checklist, not Likert scores or binary "ship/escalate":** Avoid 1–5 rubrics (vulnerable to score compression and rubric artifacts, [arXiv:2406.12624](https://arxiv.org/abs/2406.12624)). Require discrete boolean flags for observable risk categories:
  - `changesPublicContract`: modifies exported types, CLI flags, HTTP routes, or config schemas
  - `modifiesConcurrencyOrState`: touches locks, queues, caches, timers, or persistent state transitions
  - `changesErrorHandlingOrRetries`: alters catch blocks, fallbacks, timeouts, or exit codes
  - `scopeCreepOrUnrequestedRefactor`: touches code outside the issue's stated scope
  - `acceptanceCriteriaUncertain`: diff does not clearly satisfy every stated requirement in the issue
- **Code-enforced escalation rule:** Escalate to System 2 if **any** boolean flag is `true`, if schema parsing fails, or if the triage call times out (**fail-closed**).
- **Strip or ignore agent self-commentary:** Do not feed the builder agent's "I fixed everything and verified all edge cases!" summary into System 1—this directly triggers **self-declared correctness & authority bias** ([arXiv:2505.16222](https://arxiv.org/abs/2505.16222)). Feed only the issue text + raw `git diff`.

### 3.3 Layer 3: Calibration Protocol (OpenAI + RouteLLM Best Practice)
1. **Shadow-mode baseline first:** On the first 30–50 real `sandcastle-runner` tasks (or benchmark trials in `sandcastle-benchmarks`), run System 2 review unconditionally while logging System 1's triage decision in shadow mode.
2. **Measure false-negative rate directly:** Count how often System 1 predicted `ship` while System 2 caught a genuine bug. Target **FN rate < 5%** (accepting a 20–40% FP rate as the cheap cost of safety, analogous to RouteLLM's $\alpha$ threshold).
3. **Tighten deterministic rules before tuning prompts:** Whenever a false negative occurs, prefer adding a Layer 1 deterministic trigger (path, AST pattern, diff size cap) over lengthening the System 1 prompt.

---

## 4. Clear Recommendation for `sandcastle-runner` v2

1. **Adopt System 1 for Pre-Flight Routing (`direct` vs `subagents`) in v2:**
   - Use a fast, cheap model (e.g., Claude Haiku / GPT-4.1-mini / Gemini Flash-Lite) with a strict JSON signal-extraction schema and a bias toward `subagents` on uncertainty.
   - Keep deterministic overrides ahead of it (multi-ticket specs and explicit CLI flags skip the router).
   - Expected benefit: eliminates unnecessary multi-agent overhead on simple single-ticket fixes while keeping routing latency < 1–2s and cost negligible.
2. **Adopt Hybrid Deterministic + System 1 Post-Flight Triage in v2 (Never Pure System 1):**
   - **Never** use System 1 alone to gate System 2 code review, and **never** feed it only `git diff --stat` + an agent-written summary.
   - Use **Layer 1 deterministic hard-escalation triggers** (diff > 150 LOC, > 5 files, sensitive paths, test weakening, retry history, multi-agent mode) to auto-escalate high-risk changes directly to System 2.
   - Use **Layer 2 System 1 risk-signal triage** *only* on small, clean `direct`-mode diffs (≤ 150 LOC), feeding raw `git diff` + issue text (stripping builder commentary), outputting a boolean risk checklist with **fail-closed** escalation.
   - Run in **shadow mode** against `sandcastle-benchmarks` trials first to verify FN rate < 5% before enabling review-skipping by default.

---

## Primary Sources Cited

1. **Anthropic Engineering**, *"Building effective agents"* — [anthropic.com/engineering/building-effective-agents](https://www.anthropic.com/engineering/building-effective-agents) (Routing & Evaluator-Optimizer workflows; Haiku vs Sonnet model routing).
2. **OpenAI**, *"A practical guide to building agents"* & *"Reasoning best practices"* — [platform.openai.com/docs/guides/reasoning-best-practices](https://platform.openai.com/docs/guides/reasoning-best-practices) (Planner vs Workhorse split; start with frontier baseline then downgrade via evals).
3. **Ong et al. (LMSYS / UC Berkeley)**, *"RouteLLM: Learning to Route LLMs with Preference Data"* — [arXiv:2406.18665](https://arxiv.org/abs/2406.18665).
4. **Chen, Zaharia, Zou (Stanford)**, *"FrugalGPT: How to Use Large Language Models While Reducing Cost and Improving Performance"* — [arXiv:2305.05176](https://arxiv.org/abs/2305.05176).
5. **Ding et al.**, *"Hybrid LLM: Cost-Efficient and Quality-Aware Query Routing"* — [arXiv:2404.14618](https://arxiv.org/abs/2404.14618) & **Hu et al.**, *"RouterBench: A Benchmark for Multi-LLM Routing Systems"* — [arXiv:2403.12031](https://arxiv.org/abs/2403.12031).
6. **Zheng et al. (LMSYS)**, *"Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena"* — [arXiv:2306.05685](https://arxiv.org/abs/2306.05685).
7. **Thakur et al.**, *"Judging the Judges: Evaluating Alignment and Vulnerabilities in LLMs-as-Judges"* — [arXiv:2406.12624](https://arxiv.org/abs/2406.12624).
8. **Moon et al. (Findings of EACL)**, *"Don't Judge Code by Its Cover: Exploring Biases in LLM Judges for Code Evaluation"* — [arXiv:2505.16222](https://arxiv.org/abs/2505.16222).
9. **Kumar et al.**, *"Bigger Isn't Always Better: A Comparative Evaluation of LLMs for Automated Code Review"* — [arXiv:2606.15689](https://arxiv.org/abs/2606.15689).
