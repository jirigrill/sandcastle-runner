import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/cli.js";

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "sandcastle-runner-ticket16-"));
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
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("ticket #16 config and CLI flags", () => {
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
    const badPath = writeOfflineSpec(repo, { tickets: [{ number: 1, title: "A", body: "" }, { number: 1, title: "B", body: "" }] });
    expect(() =>
      parseCliArgs(["--repo", repo, "--spec-file", badPath]),
    ).toThrow(/duplicate ticket number/i);
  });
});
