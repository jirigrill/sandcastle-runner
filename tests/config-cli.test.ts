import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli.js";
import { expandHomePath } from "../src/config.js";
import { REQUIRED_SKILLS, formatMissingSkillsWarning } from "../src/run-spec.js";

const tempDirs: string[] = [];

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
  it("loads runner defaults from sandcastle.config.json when repo has no config", () => {
    const repo = makeTempRepo();
    const cfg = parseCliArgs(["--repo", repo, "--spec", "15"]);

    expect(cfg.baseBranch).toBe("main");
    expect(cfg.integrationBranch).toBe("integration/spec-15");
    expect(cfg.builderModel).toBe("opencode-go/deepseek-v4.1-flash");
    expect(cfg.verifierModels).toEqual(["opencode-go/hy4-flash", "opencode-go/qwen3.8-flash"]);
    expect(cfg.maxRounds).toBe(4);
    expect(cfg.builderMaxIterations).toBe(5);
    expect(cfg.concurrency).toBe(3);
    expect(cfg.verifierIdleTimeoutSeconds).toBe(1200);
    expect(cfg.builderShellOnly).toBe(true);
    expect(cfg.resumeTicket).toBe(true);
    expect(cfg.noPr).toBe(false);
    expect(cfg.skillsDir).toBe(path.join(homedir(), ".agents/skills"));
    expect(cfg.configPath?.endsWith("sandcastle.config.json")).toBe(true);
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
      "--verifier-timeout",
      "1800",
      "--fresh",
      "--builder-full-tools",
    ]);
    expect(overridden.baseBranch).toBe("release");
    expect(overridden.builderModel).toBe("opencode/cli-builder");
    expect(overridden.verifierModels).toEqual(["opencode/v1", "opencode/v2"]);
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

  it("expands leading tilde paths", () => {
    expect(expandHomePath("~")).toBe(homedir());
    expect(expandHomePath("~/.agents/skills")).toBe(path.join(homedir(), ".agents/skills"));
  });

  it("warns when required skills are missing and stays silent when all are present", () => {
    const skillsDir = makeTempRepo();
    const allMissing = formatMissingSkillsWarning(skillsDir);
    expect(allMissing).toContain("tdd, code-review, pr");

    for (const skill of REQUIRED_SKILLS) {
      const dir = path.join(skillsDir, skill);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "SKILL.md"), `# ${skill}\n`);
    }
    expect(formatMissingSkillsWarning(skillsDir)).toBeNull();
  });
});
