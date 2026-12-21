import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli.js";
import { DEFAULT_RUNNER_CONFIG } from "../src/config.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sandcastle-cli-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("parseCliArgs", () => {
  it("parses --spec, --issue, and all 12 supported v2 flags", () => {
    const repo = makeTempDir();
    const cfgPath = path.join(repo, "custom.json");
    writeFileSync(cfgPath, JSON.stringify({ allowWeb: false, maxVerifyRounds: 2 }));

    const cfg = parseCliArgs([
      "--",
      "--repo",
      repo,
      "--spec",
      "30",
      "--ticket",
      "31",
      "--builder",
      "openai/gpt-5#high",
      "--verifier",
      "anthropic/claude-4#medium",
      "--verifier-mode",
      "parallel",
      "--verify-command",
      "npm test",
      "--base-branch",
      "develop",
      "--no-pr",
      "--dry-run",
      "--fresh",
      "--config",
      cfgPath,
    ]);

    expect(cfg).toMatchObject({
      repoPath: path.resolve(repo),
      configPath: cfgPath,
      specNumber: 30,
      specFile: null,
      ticketNumber: 31,
      baseBranch: "develop",
      integrationBranch: "integration/spec-30",
      builderModel: "openai/gpt-5#high",
      verifierModel: "anthropic/claude-4#medium",
      verifierMode: "parallel",
      verifyCommand: "npm test",
      maxVerifyRounds: 2,
      allowWeb: false,
      noPr: true,
      dryRun: true,
      fresh: true,
    });

    const issueCfg = parseCliArgs(["--repo", repo, "--issue", "42"]);
    expect(issueCfg.specNumber).toBe(42);
    expect(issueCfg.integrationBranch).toBe("integration/spec-42");
    expect(issueCfg.verifierMode).toBe("auto");
    expect(issueCfg.noPr).toBe(false);
    expect(issueCfg.fresh).toBe(false);
  });

  it("loads specNumber from --spec-file and always implies noPr: true", () => {
    const repo = makeTempDir();
    const specPath = path.join(repo, "spec.json");
    writeFileSync(
      specPath,
      JSON.stringify({ specNumber: 77, specTitle: "Offline Spec", specBody: "Body" }),
    );

    const cfg = parseCliArgs(["--repo", repo, "--spec-file", specPath]);
    expect(cfg.specNumber).toBe(77);
    expect(cfg.specFile).toBe(specPath);
    expect(cfg.integrationBranch).toBe("integration/spec-77");
    expect(cfg.noPr).toBe(true);
  });

  it("enforces CLI > config file > defaults precedence (PBT)", () => {
    const tokenArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,9}$/);
    const modelArb = fc.tuple(tokenArb, tokenArb).map(([p, m]) => `${p}/${m}#high`);
    const branchArb = fc.stringMatching(/^[a-z][a-z0-9/-]{1,12}$/);
    const cmdArb = fc.stringMatching(/^[a-z]{2,8}( [a-z]{2,8})?$/);
    const modeArb = fc.constantFrom("auto", "single", "parallel");

    fc.assert(
      fc.property(
        fc.option(modelArb, { nil: undefined }),
        fc.option(modelArb, { nil: undefined }),
        fc.option(branchArb, { nil: undefined }),
        fc.option(branchArb, { nil: undefined }),
        fc.option(cmdArb, { nil: undefined }),
        fc.option(cmdArb, { nil: undefined }),
        fc.option(modeArb, { nil: undefined }),
        fc.option(modeArb, { nil: undefined }),
        (fileBuilder, cliBuilder, fileBranch, cliBranch, fileCmd, cliCmd, fileMode, cliMode) => {
          const repo = makeTempDir();
          const fileCfg: Record<string, unknown> = {};
          if (fileBuilder !== undefined) fileCfg.builderModel = fileBuilder;
          if (fileBranch !== undefined) fileCfg.baseBranch = fileBranch;
          if (fileCmd !== undefined) fileCfg.verifyCommand = fileCmd;
          if (fileMode !== undefined) fileCfg.verifierMode = fileMode;
          writeFileSync(path.join(repo, "sandcastle.config.json"), JSON.stringify(fileCfg));

          const argv = ["--repo", repo, "--spec", "1"];
          if (cliBuilder !== undefined) argv.push("--builder", cliBuilder);
          if (cliBranch !== undefined) argv.push("--base-branch", cliBranch);
          if (cliCmd !== undefined) argv.push("--verify-command", cliCmd);
          if (cliMode !== undefined) argv.push("--verifier-mode", cliMode);

          const resolved = parseCliArgs(argv);
          expect(resolved.builderModel).toBe(
            cliBuilder ?? fileBuilder ?? DEFAULT_RUNNER_CONFIG.builderModel,
          );
          expect(resolved.baseBranch).toBe(
            cliBranch ?? fileBranch ?? DEFAULT_RUNNER_CONFIG.baseBranch,
          );
          expect(resolved.verifyCommand).toBe(
            cliCmd ?? fileCmd ?? DEFAULT_RUNNER_CONFIG.verifyCommand,
          );
          expect(resolved.verifierMode).toBe(
            cliMode ?? fileMode ?? DEFAULT_RUNNER_CONFIG.verifierMode,
          );
        },
      ),
      { numRuns: 50 },
    );
  });

  it("rejects unknown flags, removed v1 flags, positional args, and missing values", () => {
    const repo = makeTempDir();
    expect(() => parseCliArgs(["--repo", repo, "--spec", "1", "--unknown"])).toThrow(/Unknown flag/);
    expect(() => parseCliArgs(["--repo", repo, "--spec", "1", "--concurrency", "2"])).toThrow(
      /Unknown flag/,
    );
    expect(() => parseCliArgs(["--repo", repo, "--spec", "1", "--mode", "direct"])).toThrow(
      /Unknown flag/,
    );
    expect(() => parseCliArgs(["--repo", repo, "--spec", "1", "extra"])).toThrow(
      /Unexpected positional/,
    );
    expect(() => parseCliArgs(["--repo", repo, "--spec"])).toThrow(/Missing value/);
  });

  it("rejects missing/mutually-exclusive target flags and invalid flag values", () => {
    const repo = makeTempDir();
    expect(() => parseCliArgs(["--repo", repo])).toThrow(/Missing required/);
    expect(() => parseCliArgs(["--repo", repo, "--spec", "1", "--issue", "2"])).toThrow(
      /mutually exclusive/i,
    );
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "1", "--spec-file", "a.json"]),
    ).toThrow(/mutually exclusive/i);
    expect(() => parseCliArgs(["--repo", repo, "--spec", "0"])).toThrow(/>= 1/);
    expect(() => parseCliArgs(["--repo", repo, "--spec", "abc"])).toThrow(/Invalid integer/);
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "1", "--builder", "bad-model"]),
    ).toThrow(/Invalid value for --builder/);
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "1", "--verifier-mode", "dual"]),
    ).toThrow(/Invalid value for --verifier-mode/);
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "1", "--verify-command", "   "]),
    ).toThrow(/non-empty/);
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec", "1", "--base-branch", "   "]),
    ).toThrow(/non-empty/);
  });
});
