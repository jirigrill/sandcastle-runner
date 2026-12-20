import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildBuilderAgentMarkdown,
  buildSubagentDefinitions,
  buildVerifierAgentMarkdown,
  materializeSubagentDefinitions,
} from "../src/subagent-definitions.js";

describe("subagent definitions", () => {
  it("generates builder.md frontmatter with model, subagent mode, TDD pointer, and shellOnly + allowWeb permissions", () => {
    const shellOnlyWeb = buildBuilderAgentMarkdown({
      builderModel: "opencode-go/builder-model#high",
      builderShellOnly: true,
      allowWeb: true,
      skillsDir: "/skills",
    });

    expect(shellOnlyWeb).toMatch(/^---\n/);
    expect(shellOnlyWeb).toContain("mode: subagent");
    expect(shellOnlyWeb).toContain("model: opencode-go/builder-model#high");
    expect(shellOnlyWeb).toContain("  \"*\": deny");
    expect(shellOnlyWeb).toContain("  shell: allow");
    expect(shellOnlyWeb).toContain("  websearch: allow");
    expect(shellOnlyWeb).toContain("  webfetch: allow");
    expect(shellOnlyWeb).toContain("/skills/tdd/SKILL.md");

    const shellOnlyNoWeb = buildBuilderAgentMarkdown({
      builderModel: "opencode-go/builder-model",
      builderShellOnly: true,
      allowWeb: false,
      skillsDir: "/skills",
    });
    expect(shellOnlyNoWeb).toContain("  \"*\": deny");
    expect(shellOnlyNoWeb).toContain("  shell: allow");
    expect(shellOnlyNoWeb).not.toContain("websearch: allow");
    expect(shellOnlyNoWeb).not.toContain("webfetch: allow");

    const fullTools = buildBuilderAgentMarkdown({
      builderModel: "opencode-go/builder-model",
      builderShellOnly: false,
      allowWeb: true,
      skillsDir: "/skills",
    });
    expect(fullTools).not.toContain("\"*\": deny");
    expect(fullTools).toContain("websearch: allow");
  });

  it("generates verifier-N.md as read-only cross-model reviewers with the 4-point anti-shortcut checklist", () => {
    const markdown = buildVerifierAgentMarkdown({
      verifierModel: "opencode-go/verifier-one#xhigh",
      index: 1,
      allowWeb: true,
      skillsDir: "/skills",
    });

    expect(markdown).toMatch(/^---\n/);
    expect(markdown).toContain("mode: subagent");
    expect(markdown).toContain("model: opencode-go/verifier-one#xhigh");
    expect(markdown).toContain("  edit: deny");
    expect(markdown).toContain("  task: deny");
    expect(markdown).toContain("  shell: allow");
    expect(markdown).toContain("  websearch: allow");
    expect(markdown).toContain("  webfetch: allow");
    expect(markdown).toContain("/skills/code-review/SKILL.md");
    expect(markdown).toContain("ANTI-SHORTCUT VERIFICATION CHECKLIST");
    expect(markdown).toContain("Fixture & media asset authenticity");
    expect(markdown).toContain("CODING_STANDARDS.md");
    expect(markdown).toContain("property-test coverage");
    expect(markdown).toContain("Boot/initial-state symmetry");
    expect(markdown).toContain("UTC rollover");
    expect(markdown).toContain("staleness");
    expect(markdown).toContain("negative-caching of 5xx errors");

    const noWeb = buildVerifierAgentMarkdown({
      verifierModel: "opencode-go/verifier-one",
      index: 2,
      allowWeb: false,
      skillsDir: "/skills",
    });
    expect(noWeb).toContain("  websearch: deny");
    expect(noWeb).toContain("  webfetch: deny");
    expect(noWeb).toContain("edit: deny");
  });

  it("builds builder.md plus verifier-1..N.md definitions for all configured verifier models", () => {
    const defs = buildSubagentDefinitions({
      builderModel: "opencode/builder",
      builderShellOnly: true,
      allowWeb: true,
      verifierModels: ["opencode/v1#high", "opencode/v2#xhigh"],
      skillsDir: "/skills",
    });

    expect(defs.map((def) => def.filename)).toEqual([
      "builder.md",
      "verifier-1.md",
      "verifier-2.md",
    ]);
    expect(defs[0]?.content).toContain("model: opencode/builder");
    expect(defs[1]?.content).toContain("model: opencode/v1#high");
    expect(defs[2]?.content).toContain("model: opencode/v2#xhigh");
  });

  it("materializes definitions into an ephemeral 0700 temp directory and cleans it up on demand", () => {
    const defs = buildSubagentDefinitions({
      builderModel: "opencode/builder",
      builderShellOnly: true,
      allowWeb: true,
      verifierModels: ["opencode/v1#high"],
      skillsDir: "/skills",
    });
    const materialized = materializeSubagentDefinitions(defs);

    expect(statSync(materialized.dir).mode & 0o777).toBe(0o700);
    expect(materialized.files).toEqual([
      path.join(materialized.dir, "builder.md"),
      path.join(materialized.dir, "verifier-1.md"),
    ]);
    expect(readFileSync(materialized.files[0]!, "utf8")).toContain("mode: subagent");
    expect(statSync(materialized.files[0]!).mode & 0o777).toBe(0o600);
    expect(materialized.dir).not.toContain(path.join(".opencode", "agents"));
    expect(materialized.dir).not.toContain(".opencode");

    materialized.cleanup();
    expect(existsSync(materialized.dir)).toBe(false);
    materialized.cleanup();
  });

  it("removes the ephemeral temp dir when writing a definition fails", () => {
    const subagentDirs = (): string[] =>
      readdirSync(tmpdir()).filter((entry) =>
        entry.startsWith("sandcastle-subagent-defs-"),
      );
    const before = subagentDirs();
    expect(() =>
      materializeSubagentDefinitions([
        { name: "bad", filename: "missing-dir/bad.md", content: "content" },
      ]),
    ).toThrow();
    expect(subagentDirs()).toEqual(before);
  });

  it("registers cleanup handlers for exit and termination signals", () => {
    const materialized = materializeSubagentDefinitions([
      { name: "custom", filename: "custom.md", content: "hello" },
    ]);
    try {
      expect(process.listenerCount("SIGINT")).toBeGreaterThan(0);
      expect(process.listenerCount("SIGTERM")).toBeGreaterThan(0);
    } finally {
      materialized.cleanup();
    }
  });

  it("accepts explicit filenames/content when materializing prebuilt definitions", () => {
    const materialized = materializeSubagentDefinitions([
      { name: "custom", filename: "custom.md", content: "hello" },
    ]);
    try {
      expect(readFileSync(path.join(materialized.dir, "custom.md"), "utf8")).toBe("hello");
    } finally {
      materialized.cleanup();
    }
  });
});
