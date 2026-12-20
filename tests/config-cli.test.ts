import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli.js";
import {
  CONFIG_FILENAME,
  ModelSpecSchema,
  RUNNER_ROOT,
  expandHomePath,
} from "../src/config.js";
import { resolveExecutionMode } from "../src/mode-router.js";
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

function writeOfflineSpec(repo: string, overrides: Record<string, unknown> = {}): string {
  const specPath = path.join(repo, "offline-spec.json");
  writeFileSync(
    specPath,
    JSON.stringify({
      specNumber: 42,
      specTitle: "Offline Spec",
      specBody: "Offline body",
      tickets: [
        { number: 100, title: "First", body: "first" },
        { number: 101, title: "Second", body: "second", blockedBy: [100] },
      ],
      ...overrides,
    }),
  );
  return specPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("config & CLI parsing", () => {
  it("resolves runner sandcastle.config.json and built-in fallback into valid config", () => {
    const assertValidFallbackConfig = (cfg: ReturnType<typeof parseCliArgs>) => {
      expect(cfg.baseBranch.length).toBeGreaterThan(0);
      expect(cfg.integrationBranch).toBe("integration/spec-15");
      expect(ModelSpecSchema.safeParse(cfg.builderModel).success).toBe(true);
      expect(cfg.verifierModels.length).toBeGreaterThan(0);
      for (const verifier of cfg.verifierModels) {
        expect(ModelSpecSchema.safeParse(verifier).success).toBe(true);
      }
      expect(ModelSpecSchema.safeParse(cfg.prModel).success).toBe(true);
      expect(cfg.maxRounds).toBeGreaterThan(0);
      expect(cfg.builderMaxIterations).toBeGreaterThan(0);
      expect(cfg.concurrency).toBeGreaterThan(0);
      expect(cfg.verifierIdleTimeoutSeconds).toBeGreaterThan(0);
      expect(path.isAbsolute(cfg.skillsDir)).toBe(true);
    };

    const repo = makeTempRepo();
    const cfg = parseCliArgs(["--repo", repo, "--spec", "15"]);
    expect(cfg.configPath).toBe(path.join(RUNNER_ROOT, CONFIG_FILENAME));
    assertValidFallbackConfig(cfg);

    const emptyCfgPath = path.join(repo, "empty.json");
    writeFileSync(emptyCfgPath, "{}");
    const builtIn = parseCliArgs(["--repo", repo, "--spec", "15", "--config", emptyCfgPath]);
    expect(builtIn.configPath).toBe(emptyCfgPath);
    assertValidFallbackConfig(builtIn);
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

      const orchestratorCfg = path.join(repo, "bad-orchestrator.json");
      writeFileSync(orchestratorCfg, JSON.stringify({ orchestratorModel: badSpec }));
      expect(() =>
        parseCliArgs(["--repo", repo, "--spec", "15", "--config", orchestratorCfg]),
      ).toThrow(/Invalid config[\s\S]*ModelSpec/i);

      const triageCfg = path.join(repo, "bad-triage.json");
      writeFileSync(triageCfg, JSON.stringify({ triageModel: badSpec }));
      expect(() =>
        parseCliArgs(["--repo", repo, "--spec", "15", "--config", triageCfg]),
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
        parseCliArgs(["--repo", repo, "--spec", "15", "--dry-run", "--orchestrator", badSpec]),
      ).toThrow(/--orchestrator[\s\S]*ModelSpec/i);

      expect(() =>
        parseCliArgs(["--repo", repo, "--spec", "15", "--dry-run", "--triage-model", badSpec]),
      ).toThrow(/--triage-model[\s\S]*ModelSpec/i);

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
          "--orchestrator",
          verifierSpec,
          "--triage-model",
          builderSpec,
          "--verifiers",
          `${verifierSpec},${builderSpec}`,
        ]);
        expect(fromCli.builderModel).toBe(builderSpec);
        expect(fromCli.orchestratorModel).toBe(verifierSpec);
        expect(fromCli.triageModel).toBe(builderSpec);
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

        writeFileSync(cfgPath, JSON.stringify({ orchestratorModel: badSpec }));
        expect(() =>
          parseCliArgs(["--repo", repo, "--spec", "15", "--config", cfgPath]),
        ).toThrow(/Invalid config/);

        expect(() =>
          parseCliArgs(["--repo", repo, "--spec", "15", "--orchestrator", badSpec]),
        ).toThrow(/--orchestrator/);
      }),
      { numRuns: 50 },
    );
  });

  it("defaults verifyCommand to pnpm verify and allowWeb to true", () => {
    const repo = makeTempRepo();
    const cfg = parseCliArgs(["--repo", repo, "--spec", "15"]);
    expect(cfg.verifyCommand).toBe("pnpm verify");
    expect(cfg.allowWeb).toBe(true);
    expect(cfg.specFile).toBeNull();
  });

  it("loads verifyCommand and allowWeb from config and lets CLI flags override them", () => {
    const repo = makeTempRepo();
    writeFileSync(
      path.join(repo, "sandcastle.config.json"),
      JSON.stringify({ verifyCommand: "npm test", allowWeb: false }),
    );

    const fromRepo = parseCliArgs(["--repo", repo, "--spec", "15"]);
    expect(fromRepo.verifyCommand).toBe("npm test");
    expect(fromRepo.allowWeb).toBe(false);

    const overridden = parseCliArgs([
      "--repo",
      repo,
      "--spec",
      "15",
      "--verify-command",
      "pytest -q",
    ]);
    expect(overridden.verifyCommand).toBe("pytest -q");
    expect(overridden.allowWeb).toBe(false);
  });

  it("supports --no-web and keeps default allowWeb true otherwise", () => {
    const repo = makeTempRepo();
    const cfg = parseCliArgs(["--repo", repo, "--spec", "15", "--no-web"]);
    expect(cfg.allowWeb).toBe(false);
  });

  it("defaults fastVerify to false and loads/overrides it via config and --fast", () => {
    const repo = makeTempRepo();
    const defaultCfg = parseCliArgs(["--repo", repo, "--spec", "15"]);
    expect(defaultCfg.fastVerify).toBe(false);

    const repoCfg = path.join(repo, "sandcastle.config.json");
    writeFileSync(repoCfg, JSON.stringify({ fastVerify: true }));
    const fromRepo = parseCliArgs(["--repo", repo, "--spec", "15"]);
    expect(fromRepo.fastVerify).toBe(true);

    writeFileSync(repoCfg, JSON.stringify({ fastVerify: false }));
    const overridden = parseCliArgs(["--repo", repo, "--spec", "15", "--fast"]);
    expect(overridden.fastVerify).toBe(true);

    writeFileSync(path.join(repo, "bad-fast.json"), JSON.stringify({ fastVerify: "yes" }));
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--config", path.join(repo, "bad-fast.json")]),
    ).toThrow(/Invalid config[\s\S]*fastVerify/);
  });

  it("rejects empty or whitespace-only verifyCommand in config and CLI", () => {
    const repo = makeTempRepo();
    const badCfg = path.join(repo, "bad-verify.json");
    writeFileSync(badCfg, JSON.stringify({ verifyCommand: "   " }));

    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--config", badCfg]),
    ).toThrow(/Invalid config[\s\S]*verifyCommand/);
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--verify-command", "   "]),
    ).toThrow(/--verify-command/);
  });

  it("requires exactly one of --spec and --spec-file", () => {
    const repo = makeTempRepo();
    const specPath = writeOfflineSpec(repo);

    expect(() => parseCliArgs(["--repo", repo])).toThrow(/--spec[\s\S]*--spec-file/);
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--spec-file", specPath]),
    ).toThrow(/mutually exclusive|exactly one/i);
  });

  it("loads --spec-file offline with noPr, derived spec number and integration branch, and works with other flags", () => {
    const repo = makeTempRepo();
    const specPath = writeOfflineSpec(repo, { specNumber: 77 });
    writeFileSync(
      path.join(repo, "sandcastle.config.json"),
      JSON.stringify({ noPr: false, baseBranch: "develop" }),
    );

    const cfg = parseCliArgs([
      "--repo",
      repo,
      "--spec-file",
      specPath,
      "--dry-run",
      "--ticket",
      "100",
      "--base-branch",
      "release",
      "--fresh",
      "--verify-command",
      "npm test",
      "--no-web",
    ]);

    expect(cfg.specFile).toBe(specPath);
    expect(cfg.specNumber).toBe(77);
    expect(cfg.noPr).toBe(true);
    expect(cfg.integrationBranch).toBe("integration/spec-77");
    expect(cfg.ticketNumber).toBe(100);
    expect(cfg.baseBranch).toBe("release");
    expect(cfg.resumeTicket).toBe(false);
    expect(cfg.verifyCommand).toBe("npm test");
    expect(cfg.allowWeb).toBe(false);
    expect(cfg.dryRun).toBe(true);

    const explicitIntegration = parseCliArgs([
      "--repo",
      repo,
      "--spec-file",
      specPath,
      "--integration",
      "custom/branch",
    ]);
    expect(explicitIntegration.integrationBranch).toBe("custom/branch");
  });

  it("surfaces malformed offline spec files immediately during CLI parsing", () => {
    const repo = makeTempRepo();
    const badPath = writeOfflineSpec(repo, {
      tickets: [
        { number: 1, title: "A", body: "" },
        { number: 1, title: "B", body: "" },
      ],
    });
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec-file", badPath]),
    ).toThrow(/duplicate ticket number/i);
  });
});

describe("orchestrator model config & CLI", () => {
  it("defaults orchestratorModel to the resolved builderModel and honors CLI > config precedence", () => {
    const repo = makeTempRepo();
    const emptyCfg = path.join(repo, "empty.json");
    writeFileSync(emptyCfg, "{}");

    const defaults = parseCliArgs(["--repo", repo, "--spec", "15", "--config", emptyCfg]);
    expect(defaults.orchestratorModel).toBe(defaults.builderModel);

    const cliBuilder = parseCliArgs([
      "--repo",
      repo,
      "--spec",
      "15",
      "--config",
      emptyCfg,
      "--builder",
      "opencode/cli-builder",
    ]);
    expect(cliBuilder.orchestratorModel).toBe("opencode/cli-builder");

    writeFileSync(
      path.join(repo, "sandcastle.config.json"),
      JSON.stringify({
        builderModel: "opencode/config-builder",
        orchestratorModel: "opencode/config-orchestrator#high",
      }),
    );
    const fromConfig = parseCliArgs(["--repo", repo, "--spec", "15"]);
    expect(fromConfig.builderModel).toBe("opencode/config-builder");
    expect(fromConfig.orchestratorModel).toBe("opencode/config-orchestrator#high");

    const overridden = parseCliArgs([
      "--repo",
      repo,
      "--spec",
      "15",
      "--orchestrator",
      "opencode/cli-orchestrator",
    ]);
    expect(overridden.orchestratorModel).toBe("opencode/cli-orchestrator");
    expect(overridden.builderModel).toBe("opencode/config-builder");
  });
});

describe("execution mode config & CLI", () => {
  it("defaults to auto and honors CLI > config > default precedence for --mode and --strict", () => {
    const repo = makeTempRepo();
    const emptyCfg = path.join(repo, "empty.json");
    writeFileSync(emptyCfg, "{}");

    const defaults = parseCliArgs(["--repo", repo, "--spec", "15", "--config", emptyCfg]);
    expect(defaults.mode).toBe("auto");

    const cliDirect = parseCliArgs(["--repo", repo, "--spec", "15", "--mode", "direct"]);
    expect(cliDirect.mode).toBe("direct");

    writeFileSync(
      path.join(repo, "sandcastle.config.json"),
      JSON.stringify({ mode: "direct" }),
    );
    const fromConfig = parseCliArgs(["--repo", repo, "--spec", "15"]);
    expect(fromConfig.mode).toBe("direct");

    const cliOverride = parseCliArgs(["--repo", repo, "--spec", "15", "--mode", "subagents"]);
    expect(cliOverride.mode).toBe("subagents");

    const strictOverride = parseCliArgs(["--repo", repo, "--spec", "15", "--strict"]);
    expect(strictOverride.mode).toBe("worktrees");

    expect(
      parseCliArgs(["--repo", repo, "--spec", "15", "--mode", "auto"]).mode,
    ).toBe("auto");
  });

  it("rejects invalid mode values in config files and CLI flags and conflicting --mode/--strict", () => {
    const repo = makeTempRepo();
    const badCfg = path.join(repo, "bad-mode.json");
    writeFileSync(badCfg, JSON.stringify({ mode: "turbo" }));
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--config", badCfg]),
    ).toThrow(/Invalid config[\s\S]*mode/i);

    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--mode", "turbo"]),
    ).toThrow(/--mode/);

    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--mode", "direct", "--strict"]),
    ).toThrow(/--strict/);
  });

  it("resolves execution mode summaries for explicit modes", async () => {
    expect(await resolveExecutionMode({ mode: "direct", tickets: [], triageEnabled: false })).toEqual({
      executionMode: "direct",
      modeReason: "configured mode: direct",
    });
    expect(await resolveExecutionMode({ mode: "worktrees", tickets: [], triageEnabled: false })).toEqual({
      executionMode: "worktrees",
      modeReason: "configured mode: worktrees",
    });
    expect((await resolveExecutionMode({ mode: "auto", tickets: [], triageEnabled: false })).executionMode).toBe(
      "direct",
    );
    expect(await resolveExecutionMode({ mode: "subagents", tickets: [], triageEnabled: false })).toEqual({
      executionMode: "subagents",
      modeReason: "configured mode: subagents",
    });
  });
});

describe("triage and post-flight gate config & CLI", () => {
  it("defaults triageModel, triageShadow, escalateDiffLines, and escalateDiffFiles", () => {
    const repo = makeTempRepo();
    const emptyCfg = path.join(repo, "empty.json");
    writeFileSync(emptyCfg, "{}");

    const defaults = parseCliArgs(["--repo", repo, "--spec", "15", "--config", emptyCfg]);
    expect(defaults.triageModel).toBe("opencode-go/claude-haiku-5-5");
    expect(defaults.triageShadow).toBe(true);
    expect(defaults.escalateDiffLines).toBe(150);
    expect(defaults.escalateDiffFiles).toBe(5);
  });

  it("loads triage settings from config and lets CLI flags override them", () => {
    const repo = makeTempRepo();
    const repoCfg = path.join(repo, "sandcastle.config.json");
    writeFileSync(
      repoCfg,
      JSON.stringify({
        triageModel: "opencode-go/config-triage#low",
        triageShadow: false,
        escalateDiffLines: 80,
        escalateDiffFiles: 3,
      }),
    );

    const fromRepo = parseCliArgs(["--repo", repo, "--spec", "15"]);
    expect(fromRepo.triageModel).toBe("opencode-go/config-triage#low");
    expect(fromRepo.triageShadow).toBe(false);
    expect(fromRepo.escalateDiffLines).toBe(80);
    expect(fromRepo.escalateDiffFiles).toBe(3);

    const overridden = parseCliArgs([
      "--repo",
      repo,
      "--spec",
      "15",
      "--triage-model",
      "opencode-go/cli-triage",
      "--triage-shadow",
    ]);
    expect(overridden.triageModel).toBe("opencode-go/cli-triage");
    expect(overridden.triageShadow).toBe(true);

    const shadowDisabled = parseCliArgs([
      "--repo",
      repo,
      "--spec",
      "15",
      "--no-triage-shadow",
    ]);
    expect(shadowDisabled.triageShadow).toBe(false);

    const triageDisabled = parseCliArgs([
      "--repo",
      repo,
      "--spec",
      "15",
      "--no-triage",
      "--triage-model",
      "opencode-go/cli-triage",
    ]);
    expect(triageDisabled.triageModel).toBeNull();
  });

  it("rejects malformed triageModel values in config and on --triage-model", () => {
    const repo = makeTempRepo();
    const badCfg = path.join(repo, "bad-triage.json");
    writeFileSync(badCfg, JSON.stringify({ triageModel: "not-a-model" }));
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--config", badCfg]),
    ).toThrow(/Invalid config[\s\S]*ModelSpec/i);
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--triage-model", "not-a-model"]),
    ).toThrow(/--triage-model[\s\S]*ModelSpec/i);

    const badLinesCfg = path.join(repo, "bad-escalate-lines.json");
    writeFileSync(badLinesCfg, JSON.stringify({ escalateDiffLines: 0 }));
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--config", badLinesCfg]),
    ).toThrow(/Invalid config[\s\S]*escalateDiffLines/);

    const badFilesCfg = path.join(repo, "bad-escalate-files.json");
    writeFileSync(badFilesCfg, JSON.stringify({ escalateDiffFiles: -1 }));
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "15", "--config", badFilesCfg]),
    ).toThrow(/Invalid config[\s\S]*escalateDiffFiles/);
  });
});
