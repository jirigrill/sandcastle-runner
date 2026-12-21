import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatVerifyRoundScope, getVerifyReviewFocus, loadPrompt, renderTemplate, type VerifyLens,
} from "../src/prompts.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sandcastle-prompts-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("renderTemplate", () => {
  it("interpolates placeholders including repeated keys and SOURCE_BRANCH/TARGET_BRANCH", () => {
    const out = renderTemplate(
      "From {{SOURCE_BRANCH}} to {{TARGET_BRANCH}} via {{VERIFY_COMMAND}} ({{VERIFY_COMMAND}})",
      {
        SOURCE_BRANCH: "ticket/31",
        TARGET_BRANCH: "main",
        VERIFY_COMMAND: "pnpm verify",
      },
    );
    expect(out).toBe("From ticket/31 to main via pnpm verify (pnpm verify)");
  });

  it("does not re-scan or fail on placeholder-like syntax inside substituted values", () => {
    const out = renderTemplate("Ticket:\n{{TICKET_BODY}}\nDone.", {
      TICKET_BODY: "Use ${{ github.sha }} and {{UNRELATED_PLACEHOLDER}} literally.",
    });
    expect(out).toBe(
      "Ticket:\nUse ${{ github.sha }} and {{UNRELATED_PLACEHOLDER}} literally.\nDone.",
    );
  });

  it("throws listing every unresolved placeholder", () => {
    expect(() => renderTemplate("Hi {{A}} and {{B}} and {{A}}", { A: "ok" })).toThrow(
      /Unresolved prompt placeholder.*\{\{B\}\}/,
    );
    expect(() => renderTemplate("{{X}} {{Y}}", {})).toThrow(/\{\{X\}\}.*\{\{Y\}\}/);
  });

  it("substitutes arbitrary key/value maps in a single pass and rejects omitted keys (PBT)", () => {
    const keyArb = fc.stringMatching(/^[A-Z][A-Z0-9_]{1,12}$/);
    const valArb = fc.oneof(
      fc.string({ maxLength: 40 }),
      keyArb.map((k) => `literal {{${k}}} value`),
    );

    fc.assert(
      fc.property(
        fc.uniqueArray(keyArb, { minLength: 1, maxLength: 6 }).chain((keys) =>
          fc.tuple(
            fc.constant(keys),
            fc.array(valArb, { minLength: keys.length, maxLength: keys.length }),
          ),
        ),
        ([keys, vals]) => {
          const template = keys.map((k) => `[${k}={{${k}}}]`).join("|");
          const vars: Record<string, string> = {};
          for (let i = 0; i < keys.length; i++) {
            vars[keys[i]!] = vals[i]!;
          }

          const expected = keys.map((k, i) => `[${k}=${vals[i]!}]`).join("|");
          expect(renderTemplate(template, vars)).toBe(expected);

          const partial = { ...vars };
          const omitted = keys[0]!;
          delete partial[omitted];
          expect(() => renderTemplate(template, partial)).toThrow(
            new RegExp(`\\{\\{${omitted}\\}\\}`),
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("loadPrompt", () => {
  it("loads markdown templates with or without .md suffix and renders vars", () => {
    const dir = makeTempDir();
    writeFileSync(path.join(dir, "build.md"), "Run {{VERIFY_COMMAND}} on #{{SPEC_NUMBER}}.");

    expect(loadPrompt("build", { VERIFY_COMMAND: "pnpm verify", SPEC_NUMBER: "30" }, dir)).toBe(
      "Run pnpm verify on #30.",
    );
    expect(loadPrompt("build.md", { VERIFY_COMMAND: "npm test", SPEC_NUMBER: "7" }, dir)).toBe(
      "Run npm test on #7.",
    );
  });

  it("throws a clear error when the template file does not exist", () => {
    const dir = makeTempDir();
    expect(() => loadPrompt("nonexistent", {}, dir)).toThrow(/Prompt template not found/);
  });
});

describe("verify-integration template and getVerifyReviewFocus", () => {
  const baseVars = {
    SPEC_NUMBER: "30",
    SPEC_TITLE: "Adaptive Parallel Verifiers",
    SPEC_BODY: "Run focused parallel verifiers on multi-ticket specs.",
    TICKETS_SUMMARY: "### Ticket #1: Add config\nAdd verifierMode.",
    INTEGRATION_BRANCH: "integration/spec-30",
    BASE_BRANCH: "main",
    COMMITS: "abc1234 feat: add verifierMode",
    DIFF_STAT: "src/config.ts | 10 +++++++---",
    SKILLS_DIR: "/tmp/skills",
    ROUND_SCOPE: formatVerifyRoundScope(1, 3, "main", null),
  };

  const lenses: readonly VerifyLens[] = ["single", "correctness", "quality"];

  it("renders verify-integration cleanly for all three lenses with zero unresolved placeholders", () => {
    for (const lens of lenses) {
      const rendered = loadPrompt("verify-integration", {
        ...baseVars,
        REVIEW_FOCUS: getVerifyReviewFocus(lens),
      });

      expect(rendered).not.toMatch(/\{\{[A-Za-z0-9_]+\}\}/);
      expect(rendered).toContain("git diff main..HEAD");
      expect(rendered).toContain("integration/spec-30");
      expect(rendered).toContain("abc1234 feat: add verifierMode");
      expect(rendered).toContain("src/config.ts | 10 +++++++---");
      expect(rendered).toContain("Run focused parallel verifiers on multi-ticket specs.");
      expect(rendered).toContain("### Ticket #1: Add config");
      expect(rendered).toContain("/tmp/skills/code-review/SKILL.md");
      expect(rendered).toContain("<review>");
      expect(rendered).toMatch(/self-falsification/i);
      expect(rendered).toMatch(/minimality/i);
      expect(rendered).toMatch(/trigger\s*->\s*failure/i);
      expect(rendered).toContain("file:line");
    }
  });

  it("produces distinct focus blocks per lens and combines both lenses in single mode", () => {
    const correctness = getVerifyReviewFocus("correctness");
    const quality = getVerifyReviewFocus("quality");
    const single = getVerifyReviewFocus("single");

    expect(correctness).not.toBe(quality);
    expect(single).not.toBe(correctness);
    expect(single).not.toBe(quality);

    expect(correctness).toMatch(/Spec Fidelity & Runtime Correctness/i);
    expect(quality).toMatch(/Repo Standards, Architecture & Test Rigor/i);
    expect(single).toContain(correctness);
    expect(single).toContain(quality);
  });

  it("contains no project-specific hardcoded references in template or focus blocks", () => {
    const forbidden = [
      /audio\/media/i,
      /near-silent/i,
      /fast-check/i,
      /UTC\s+rollover/i,
      /midnight\s+UTC/i,
      /5xx\s+negative-caching/i,
    ];

    for (const lens of lenses) {
      const rendered = loadPrompt("verify-integration", {
        ...baseVars,
        REVIEW_FOCUS: getVerifyReviewFocus(lens),
      });
      for (const pattern of forbidden) {
        expect(rendered).not.toMatch(pattern);
      }
    }
  });

  it("requires REVIEW_FOCUS placeholder to be provided", () => {
    expect(() => loadPrompt("verify-integration", baseVars)).toThrow(
      /Unresolved prompt placeholder.*\{\{REVIEW_FOCUS\}\}/,
    );
  });

  it("scopes Round 1 to full diff and Round 2+ to fix diff plus prior blocking issues", () => {
    const r1 = formatVerifyRoundScope(1, 3, "main", null);
    expect(r1).toContain("git diff main..HEAD");
    expect(r1).not.toContain("Prior Round Blocking Issues");

    const r2 = formatVerifyRoundScope(2, 3, "main", {
      preFixSha: "deadbeef",
      issues: ["[correctness] missing timeout on boot", "[quality] vacuous mock"],
    });
    expect(r2).toContain("Re-review Round 2 of 3");
    expect(r2).toContain("git diff deadbeef..HEAD");
    expect(r2).toContain("1. [correctness] missing timeout on boot");
    expect(r2).toContain("2. [quality] vacuous mock");
  });
});
