import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { RUNNER_ROOT } from "./config.js";

export const PROMPTS_DIR = path.join(RUNNER_ROOT, "prompts");

export type VerifyLens = "single" | "correctness" | "quality";

export interface VerifyRoundContext {
  readonly preFixSha: string;
  readonly issues: readonly string[];
}

const CORRECTNESS_FOCUS = [
  "### Lens A — Spec Fidelity & Runtime Correctness",
  "1. **Spec & acceptance completeness:** Verify every ticket acceptance criterion and parent Spec requirement is implemented end-to-end (no missing branches, silent stubs, or partial implementations).",
  "2. **State-machine & lifecycle symmetry:** Trace cold-start vs. steady-state paths, error/retry/recovery symmetry, async/concurrency races, and deterministic resource teardown (timers, listeners, abort controllers, handles, temp files).",
  "3. **External boundaries & authenticity:** Trace I/O, network, time/caching, and error boundaries (timeouts, malformed/partial payloads, non-2xx handling); reject fabricated fixtures or placeholder assets masquerading as real integrations.",
].join("\n");

const QUALITY_FOCUS = [
  "### Lens B — Repo Standards, Architecture & Test Rigor",
  "1. **Target-repo invariants:** Enforce every rule documented in the target repository's `AGENTS.md`, `CODING_STANDARDS.md`, `GLOSSARY.md`, and ADRs.",
  "2. **Architecture & minimality:** Challenge dead code, duplicated logic, leaky abstractions, and unnecessary boilerplate; enforce the smallest clean diff.",
  "3. **Test rigor:** Verify tests exercise real external behavior without vacuous/broken mocks or live networks; for stateful controllers or protocols, verify tests cover interleaved event, failure, timeout, and recovery sequences (e.g., state-machine property tests where mandated by the target repository) rather than only static input snapshots.",
].join("\n");

export function getVerifyReviewFocus(lens: VerifyLens): string {
  switch (lens) {
    case "correctness":
      return CORRECTNESS_FOCUS;
    case "quality":
      return QUALITY_FOCUS;
    case "single":
      return `${CORRECTNESS_FOCUS}\n\n${QUALITY_FOCUS}`;
  }
}

export function formatVerifyRoundScope(
  round: number,
  maxVerifyRounds: number,
  baseBranch: string,
  prior: VerifyRoundContext | null,
): string {
  if (prior === null || round <= 1) {
    return `Inspect the full diff on demand (\`git diff ${baseBranch}..HEAD\`) and surrounding callers for blocking defects.`;
  }
  const issuesList = prior.issues.map((issue, idx) => `${idx + 1}. ${issue}`).join("\n");
  return [
    `**Re-review Round ${round} of ${maxVerifyRounds} (Scoped Verification):**`,
    `1. Inspect the fix diff (\`git diff ${prior.preFixSha}..HEAD\`) and confirm every prior blocking issue below is cleanly fixed with appropriate tests.`,
    "2. Check the fix diff and its callers for newly introduced regressions (including broken or vacuous mocks/test overrides).",
    "3. Only raise a new blocking issue outside the fix diff if it is a severe/critical runtime or spec-fidelity defect — do NOT reject on minor edge cases or nitpicks in untouched code.",
    "",
    "### Prior Round Blocking Issues to Verify",
    issuesList,
  ].join("\n");
}

const PLACEHOLDER_RE = /\{\{([A-Za-z0-9_]+)\}\}/g;

export function renderTemplate(
  template: string,
  vars: Readonly<Record<string, string>>,
): string {
  const missing = new Set<string>();
  const rendered = template.replace(PLACEHOLDER_RE, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      return vars[key]!;
    }
    missing.add(key);
    return match;
  });

  if (missing.size > 0) {
    const listed = [...missing]
      .sort()
      .map((k) => `{{${k}}}`)
      .join(", ");
    throw new Error(`Unresolved prompt placeholder(s): ${listed}`);
  }
  return rendered;
}

export function loadPrompt(
  name: string,
  vars: Readonly<Record<string, string>>,
  promptsDir: string = PROMPTS_DIR,
): string {
  const filename = name.endsWith(".md") ? name : `${name}.md`;
  const fullPath = path.join(promptsDir, filename);
  if (!existsSync(fullPath)) {
    throw new Error(`Prompt template not found: ${fullPath}`);
  }
  return renderTemplate(readFileSync(fullPath, "utf8"), vars);
}
