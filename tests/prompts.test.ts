import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { loadPrompt, renderTemplate } from "../src/prompts.js";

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
