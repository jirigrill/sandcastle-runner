import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli.js";
import { expandHomePath } from "../src/config.js";
import { REQUIRED_SKILLS, formatMissingSkillsWarning } from "../src/run-spec.js";

const tempDirs: string[] = [];

const MALFORMED_MODEL_SPECS = [
  "deepseek-v4.1-flash",
  "/model",
  "provider/",
  "provider/#high",
  "provider//",
  "provider/model/",
  "provider//model",
  "provider///#high",
  "provider/model#",
  "#high",
  "#provider/model",
  "prov#er/model",
  "provider/model#high#extra",
  "provider/model #high",
  " provider/model",
  "provider/model\t",
  "provider/model ",
] as const;

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "sandcastle-runner-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("config & CLI parsing", () => {
  it("loads runner defaults with #high effort from sandcastle.config.json and built-in defaults", () => {
    const repo = makeTempRepo();
    const cfg = parseCliArgs(["--repo", repo, "--spec", "15"]);

    expect(cfg.baseBranch).toBe("main");
    expect(cfg.integrationBranch).toBe("integration/spec-15");
    expect(cfg.builderModel).toBe("opencode-go/deepseek-v4.1-flash#high");
    expect(cfg.verifierModels).toEqual([
      "opencode-go/hy4-flash#high",
      "opencode-go/qwen3.8-flash#xhigh",
    ]);
    expect(cfg.prModel).toBe("opencode-go/qwen3.8-flash#xhigh");
    expect(cfg.maxRounds).toBe(4);
    expect(cfg.builderMaxIterations).toBe(5);
    expect(cfg.concurrency).toBe(3);
    expect(cfg.verifierIdleTimeoutSeconds).toBe(1200);
    expect(cfg.builderShellOnly).toBe(true);
    expect(cfg.resumeTicket).toBe(true);
    expect(cfg.noPr).toBe(false);
    expect(cfg.skillsDir).toBe(path.join(homedir(), ".agents/skills"));
    expect(cfg.configPath?.endsWith("sandcastle.config.json")).toBe(true);

    const emptyCfgPath = path.join(repo, "empty.json");
    writeFileSync(emptyCfgPath, "{}");
    const builtIn = parseCliArgs(["--repo", repo, "--spec", "15", "--config", emptyCfgPath]);
    expect(builtIn.builderModel).toBe("opencode-go/deepseek-v4.1-flash#high");
    expect(builtIn.verifierModels).toEqual([
      "opencode-go/hy4-flash#high",
      "opencode-go/qwen3.8-flash#xhigh",
    ]);
    expect(builtIn.prModel).toBe("opencode-go/qwen3.8-flash#xhigh");
  });

  it("prefers target repo sandcastle.config.json and lets CLI flags override it", () => {
    const repo = makeTempRepo();
    const repoCfg = path.join(repo, "sandcastle.config.json");
    writeFileSync(
      repoCfg,
      JSON.stringify({
        baseBranch: "develop",
        builderModel: "opencode/repo-builder",
        verifierModels: ["opencode/repo-verifier"],
        prModel: "opencode/repo-pr",
        verifierIdleTimeoutSeconds: 900,
        builderShellOnly: false,
        noPr: true,
        concurrency: 2,
      }),
    );

    const fromRepo = parseCliArgs(["--repo", repo, "--spec", "15"]);
    expect(fromRepo.configPath).toBe(repoCfg);
    expect(fromRepo.baseBranch).toBe("develop");
    expect(fromRepo.builderModel).toBe("opencode/repo-builder");
    expect(fromRepo.verifierModels).toEqual(["opencode/repo-verifier"]);
    expect(fromRepo.prModel).toBe("opencode/repo-pr");
    expect(fromRepo.verifierIdleTimeoutSeconds).toBe(900);
    expect(fromRepo.builderShellOnly).toBe(false);
    expect(fromRepo.noPr).toBe(true);
    expect(fromRepo.concurrency).toBe(2);
    expect(fromRepo.resumeTicket).toBe(true);

    const overridden = parseCliArgs([
      "--repo",
      repo,
      "--spec",
      "15",
      "--base-branch",
      "release",
      "--builder",
      "opencode/cli-builder",
      "--verifiers",
      "opencode/v1,opencode/v2",
      "--pr-model",
      "opencode/cli-pr",
      "--verifier-timeout",
      "1800",
      "--fresh",
      "--builder-full-tools",
    ]);
    expect(overridden.baseBranch).toBe("release");
    expect(overridden.builderModel).toBe("opencode/cli-builder");
    expect(overridden.verifierModels).toEqual(["opencode/v1", "opencode/v2"]);
    expect(overridden.prModel).toBe("opencode/cli-pr");
    expect(overridden.verifierIdleTimeoutSeconds).toBe(1800);
    expect(overridden.resumeTicket).toBe(false);
    expect(overridden.builderShellOnly).toBe(false);
  });

  it("rejects unknown keys and invalid values in config files", () => {
    const repo = makeTempRepo();
    const badCfg = path.join(repo, "bad.json");
    writeFileSync(badCfg, JSON.stringify({ unknownField: true }));

    expect(() => parseCliArgs(["--repo", repo, "--spec", "15", "--config", badCfg])).toThrow(
      /Invalid config/,
    );
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--config", path.join(repo, "missing.json")]),
    ).toThrow(/Config file not found/);
  });

  it("accepts bare, #<effort>, and multi-segment ModelSpecs in config files and respects precedence", () => {
    const repo = makeTempRepo();
    const repoCfg = path.join(repo, "sandcastle.config.json");
    writeFileSync(
      repoCfg,
      JSON.stringify({
        builderModel: "openrouter/anthropic/claude-sonnet-4#max",
        verifierModels: ["opencode-go/hy4-flash", "openrouter/org/model#xhigh"],
      }),
    );

    const fromRepo = parseCliArgs(["--repo", repo, "--spec", "15"]);
    expect(fromRepo.builderModel).toBe("openrouter/anthropic/claude-sonnet-4#max");
    expect(fromRepo.verifierModels).toEqual([
      "opencode-go/hy4-flash",
      "openrouter/org/model#xhigh",
    ]);

    const cliOverridden = parseCliArgs([
      "--repo",
      repo,
      "--spec",
      "15",
      "--builder",
      "opencode-go/deepseek-v4.1-flash",
      "--verifiers",
      "opencode-go/hy4-flash#low,opencode-go/hy4-flash#high",
    ]);
    expect(cliOverridden.builderModel).toBe("opencode-go/deepseek-v4.1-flash");
    expect(cliOverridden.verifierModels).toEqual([
      "opencode-go/hy4-flash#low",
      "opencode-go/hy4-flash#high",
    ]);
  });

  it("rejects malformed ModelSpec values in config files", () => {
    const repo = makeTempRepo();

    for (const badSpec of MALFORMED_MODEL_SPECS) {
      const builderCfg = path.join(repo, "bad-builder.json");
      writeFileSync(builderCfg, JSON.stringify({ builderModel: badSpec }));
      expect(() =>
        parseCliArgs(["--repo", repo, "--spec", "15", "--config", builderCfg]),
      ).toThrow(/Invalid config[\s\S]*ModelSpec/i);

      const verifierCfg = path.join(repo, "bad-verifier.json");
      writeFileSync(verifierCfg, JSON.stringify({ verifierModels: [badSpec] }));
      expect(() =>
        parseCliArgs(["--repo", repo, "--spec", "15", "--config", verifierCfg]),
      ).toThrow(/Invalid config[\s\S]*ModelSpec/i);

      const prCfg = path.join(repo, "bad-pr.json");
      writeFileSync(prCfg, JSON.stringify({ prModel: badSpec }));
      expect(() =>
        parseCliArgs(["--repo", repo, "--spec", "15", "--config", prCfg]),
      ).toThrow(/Invalid config[\s\S]*ModelSpec/i);
    }
  });

  it("rejects malformed ModelSpec values on --builder and --verifiers CLI flags (including under --dry-run)", () => {
    const repo = makeTempRepo();

    for (const badSpec of MALFORMED_MODEL_SPECS) {
      expect(() =>
        parseCliArgs(["--repo", repo, "--spec", "15", "--dry-run", "--builder", badSpec]),
      ).toThrow(/--builder[\s\S]*ModelSpec/i);

      expect(() =>
        parseCliArgs(["--repo", repo, "--spec", "15", "--dry-run", "--verifiers", badSpec]),
      ).toThrow(/--verifiers[\s\S]*ModelSpec/i);

      expect(() =>
        parseCliArgs(["--repo", repo, "--spec", "15", "--dry-run", "--pr-model", badSpec]),
      ).toThrow(/--pr-model[\s\S]*ModelSpec/i);

      expect(() =>
        parseCliArgs([
          "--repo",
          repo,
          "--spec",
          "15",
          "--dry-run",
          "--verifiers",
          `opencode-go/hy4-flash#high,${badSpec}`,
        ]),
      ).toThrow(/--verifiers[\s\S]*ModelSpec/i);
    }
  });

  it("expands leading tilde paths", () => {
    expect(expandHomePath("~")).toBe(homedir());
    expect(expandHomePath("~/.agents/skills")).toBe(path.join(homedir(), ".agents/skills"));
  });

  it("warns when required skills are missing and stays silent when all are present", () => {
    const skillsDir = makeTempRepo();
    const allMissing = formatMissingSkillsWarning(skillsDir);
    expect(allMissing).toContain("tdd, codebase-design, code-review, pr");

    for (const skill of REQUIRED_SKILLS) {
      const dir = path.join(skillsDir, skill);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "SKILL.md"), `# ${skill}\n`);
    }
    expect(formatMissingSkillsWarning(skillsDir)).toBeNull();
  });

  it("PBT: accepts arbitrary valid ModelSpecs (bare, #<effort>, multi-segment) through parseCliArgs", () => {
    const repo = makeTempRepo();
    const cfgPath = path.join(repo, "pbt-valid.json");
    const segmentArb = fc
      .stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,15}$/)
      .filter((s) => !s.startsWith("--"));
    const validModelSpecArb = fc
      .tuple(
        segmentArb,
        fc.array(segmentArb, { minLength: 1, maxLength: 3 }),
        fc.option(segmentArb, { nil: undefined }),
      )
      .map(([provider, modelParts, effort]) =>
        effort !== undefined
          ? `${provider}/${modelParts.join("/")}#${effort}`
          : `${provider}/${modelParts.join("/")}`,
      );

    fc.assert(
      fc.property(validModelSpecArb, validModelSpecArb, (builderSpec, verifierSpec) => {
        writeFileSync(
          cfgPath,
          JSON.stringify({ builderModel: builderSpec, verifierModels: [verifierSpec] }),
        );
        const fromFile = parseCliArgs(["--repo", repo, "--spec", "15", "--config", cfgPath]);
        expect(fromFile.builderModel).toBe(builderSpec);
        expect(fromFile.verifierModels).toEqual([verifierSpec]);

        const fromCli = parseCliArgs([
          "--repo",
          repo,
          "--spec",
          "15",
          "--builder",
          builderSpec,
          "--verifiers",
          `${verifierSpec},${builderSpec}`,
        ]);
        expect(fromCli.builderModel).toBe(builderSpec);
        expect(fromCli.verifierModels).toEqual([verifierSpec, builderSpec]);
      }),
      { numRuns: 50 },
    );
  });

  it("PBT: rejects arbitrary malformed ModelSpecs through parseCliArgs (CLI and config)", () => {
    const repo = makeTempRepo();
    const cfgPath = path.join(repo, "pbt-invalid.json");
    const segmentArb = fc.stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,12}$/);
    const whitespaceArb = fc.constantFrom(" ", "\t", "\n");

    const malformedModelSpecArb = fc.oneof(
      // Missing provider/slash
      segmentArb,
      // Empty provider
      segmentArb.map((m) => `/${m}`),
      // Empty model
      fc
        .tuple(segmentArb, fc.option(segmentArb, { nil: undefined }))
        .map(([p, e]) => (e !== undefined ? `${p}/#${e}` : `${p}/`)),
      // Empty slash-delimited model segments (consecutive or trailing slashes)
      fc
        .tuple(
          segmentArb,
          segmentArb,
          fc.option(segmentArb, { nil: undefined }),
          fc.constantFrom("double", "trailing", "mid", "triple"),
        )
        .map(([p, m, e, kind]) => {
          const suffix = e !== undefined ? `#${e}` : "";
          if (kind === "double") return `${p}//${suffix}`;
          if (kind === "trailing") return `${p}/${m}/${suffix}`;
          if (kind === "mid") return `${p}//${m}${suffix}`;
          return `${p}///${suffix}`;
        }),
      // Trailing #
      fc.tuple(segmentArb, segmentArb).map(([p, m]) => `${p}/${m}#`),
      // Leading #
      fc.tuple(segmentArb, segmentArb).map(([p, m]) => `#${p}/${m}`),
      // # inside provider
      fc.tuple(segmentArb, segmentArb, segmentArb).map(([p1, p2, m]) => `${p1}#${p2}/${m}`),
      // Multiple #
      fc
        .tuple(segmentArb, segmentArb, segmentArb, segmentArb)
        .map(([p, m, e1, e2]) => `${p}/${m}#${e1}#${e2}`),
      // Whitespace (leading, internal, or trailing)
      fc
        .tuple(segmentArb, segmentArb, whitespaceArb, fc.constantFrom("lead", "mid", "trail"))
        .map(([p, m, ws, pos]) => {
          if (pos === "lead") return `${ws}${p}/${m}`;
          if (pos === "mid") return `${p}/${m}${ws}#high`;
          return `${p}/${m}${ws}`;
        }),
    );

    fc.assert(
      fc.property(malformedModelSpecArb, (badSpec) => {
        writeFileSync(cfgPath, JSON.stringify({ builderModel: badSpec }));
        expect(() =>
          parseCliArgs(["--repo", repo, "--spec", "15", "--config", cfgPath]),
        ).toThrow(/Invalid config/);

        expect(() =>
          parseCliArgs(["--repo", repo, "--spec", "15", "--builder", badSpec]),
        ).toThrow(/--builder/);

        expect(() =>
          parseCliArgs(["--repo", repo, "--spec", "15", "--verifiers", badSpec]),
        ).toThrow(/--verifiers/);
      }),
      { numRuns: 50 },
    );
  });
});
