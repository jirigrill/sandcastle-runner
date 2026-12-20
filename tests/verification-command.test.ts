import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareIntegrationBranch, runHostFinalVerification } from "../src/run-spec.js";
import { runDeterministicGates } from "../src/ticket-pipeline.js";

const tempDirs: string[] = [];
const originalPath = process.env.PATH;

function makeTempDir(prefix = "sandcastle-verify-cmd-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function makeGitRepoWithCommit(): { repo: string; baseSha: string } {
  const repo = makeTempDir("sandcastle-gate-");
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "test@example.test");
  git(repo, "config", "user.name", "Test");
  writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "fixture" }));
  writeFileSync(path.join(repo, "README.md"), "initial\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "initial");
  const baseSha = git(repo, "rev-parse", "HEAD").trim();
  return { repo, baseSha };
}

function addCommit(repo: string, files: Record<string, string>, message = "change"): void {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(repo, name), content);
  }
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", message);
}

afterEach(() => {
  process.env.PATH = originalPath;
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("configurable verify command execution", () => {
  it("runs the configured verification command through the shell in DeterministicGate", async () => {
    const { repo, baseSha } = makeGitRepoWithCommit();
    addCommit(repo, { "feature.txt": "new feature\n" });

    const result = await runDeterministicGates(
      repo,
      "ticket/1",
      baseSha,
      "printf custom-verify > verify-ran.txt",
    );

    expect(result).toBeNull();
    expect(readFileSync(path.join(repo, "verify-ran.txt"), "utf8")).toBe("custom-verify");
  });

  it("surfaces the configured verify command and output in DeterministicGate failures", async () => {
    const { repo, baseSha } = makeGitRepoWithCommit();
    addCommit(repo, { "feature.txt": "new feature\n" });

    const result = await runDeterministicGates(
      repo,
      "ticket/1",
      baseSha,
      "printf 'custom-failure-output'; exit 7",
    );

    expect(result).toContain("custom-failure-output");
    expect(result).toContain("printf 'custom-failure-output'; exit 7");
    expect(result).not.toContain("`pnpm verify`");
  });

  it("excludes .sandcastle/ from DeterministicGate cleanliness checks while failing on other untracked files", async () => {
    const { repo, baseSha } = makeGitRepoWithCommit();
    addCommit(repo, { "feature.txt": "new feature\n" });
    mkdirSync(path.join(repo, ".sandcastle", "logs"), { recursive: true });
    writeFileSync(path.join(repo, ".sandcastle", "logs", "ticket-1.log"), "runtime log\n");

    await expect(
      runDeterministicGates(repo, "ticket/1", baseSha, "true"),
    ).resolves.toBeNull();

    writeFileSync(path.join(repo, "stray.txt"), "untracked\n");
    const dirty = await runDeterministicGates(repo, "ticket/1", baseSha, "true");
    expect(dirty).toContain("Working tree is not clean");
    expect(dirty).toContain("stray.txt");
    expect(dirty).not.toContain(".sandcastle");
  });

  it("only runs pnpm install when pnpm-lock.yaml changed, not on package.json-only changes", async () => {
    const { repo, baseSha } = makeGitRepoWithCommit();
    addCommit(repo, { "package.json": JSON.stringify({ name: "fixture", version: "2" }) });

    const fakeBin = makeTempDir("sandcastle-fake-bin-");
    const marker = path.join(fakeBin, "pnpm-called.txt");
    const fakePnpm = path.join(fakeBin, "pnpm");
    writeFileSync(fakePnpm, `#!/bin/sh\nprintf called > ${JSON.stringify(marker)}\nexit 0\n`);
    chmodSync(fakePnpm, 0o755);
    process.env.PATH = `${fakeBin}:${originalPath ?? ""}`;

    await expect(
      runDeterministicGates(repo, "ticket/1", baseSha, "true"),
    ).resolves.toBeNull();
    expect(existsSync(marker)).toBe(false);

    addCommit(repo, { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" });
    await expect(
      runDeterministicGates(repo, "ticket/1", baseSha, "true"),
    ).resolves.toBeNull();
    expect(existsSync(marker)).toBe(true);
  });

  it("runs the configured verify command in final host verification and persists logs", async () => {
    const repo = makeTempDir();

    const passed = await runHostFinalVerification(
      repo,
      42,
      "printf 'custom-final-pass\\n'",
    );
    expect(passed.passed).toBe(true);
    expect(passed.summary).toContain("printf 'custom-final-pass\\n'");
    expect(passed.summary).toContain(".sandcastle/logs/spec-42-verify.log");
    expect(
      readFileSync(path.join(repo, ".sandcastle", "logs", "spec-42-verify.log"), "utf8"),
    ).toContain("custom-final-pass");

    const failed = await runHostFinalVerification(
      repo,
      42,
      "printf 'custom-final-fail'; exit 5",
    );
    expect(failed.passed).toBe(false);
    expect(failed.failureMessage).toContain("custom-final-fail");
    expect(failed.summary).toContain("Exit code: 5");
    expect(failed.failureMessage).toContain("printf 'custom-final-fail'; exit 5");
    expect(failed.failureMessage).not.toContain("pnpm verify");
  });

  it("ignores .sandcastle/ in the worktrees host-branch preparation guard and still rejects stray changes", async () => {
    const { repo } = makeGitRepoWithCommit();
    git(repo, "checkout", "-q", "-b", "integration/spec-42");
    mkdirSync(path.join(repo, ".sandcastle", "worktrees"), { recursive: true });
    writeFileSync(path.join(repo, ".sandcastle", "worktrees", "dirty.txt"), "runtime\n");

    await expect(
      prepareIntegrationBranch(repo, "integration/spec-42", "main"),
    ).resolves.toBeUndefined();

    writeFileSync(path.join(repo, "stray.txt"), "untracked\n");
    await expect(
      prepareIntegrationBranch(repo, "integration/spec-42", "main"),
    ).rejects.toThrow(/uncommitted changes/);
  });
});
