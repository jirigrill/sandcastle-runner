import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_GATE_FEEDBACK_BYTES,
  detectCompletedTickets,
  execShell,
  getDiffStat,
  isDirtyStatusIgnoringSandcastle,
  parseCompletedTicketNumbers,
  parseDiffStatChangedLines,
  prepareBranch,
  pushBranch,
  runDeterministicGate,
} from "../src/git.js";

const tempDirs: string[] = [];
const originalPath = process.env.PATH;

function makeTempDir(prefix = "sandcastle-git-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeGitRepo(): { repo: string; baseSha: string } {
  const repo = makeTempDir();
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.test");
  git(repo, "config", "user.name", "Test");
  writeFileSync(path.join(repo, "README.md"), "init\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "initial");
  return { repo, baseSha: git(repo, "rev-parse", "HEAD") };
}

function addCommit(repo: string, files: Record<string, string>, message: string): string {
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(repo, name);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

afterEach(() => {
  process.env.PATH = originalPath;
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("pure git helpers", () => {
  it("ignores .sandcastle/ paths when checking dirty status", () => {
    expect(isDirtyStatusIgnoringSandcastle("")).toBe("");
    expect(isDirtyStatusIgnoringSandcastle("?? .sandcastle/\n M .sandcastle/logs/a.log")).toBe("");
    expect(isDirtyStatusIgnoringSandcastle("?? .sandcastle/\n M src/index.ts")).toBe(
      " M src/index.ts",
    );
  });

  it("detects completed ticket numbers without prefix collisions (PBT)", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 999 }), { minLength: 1, maxLength: 12 }),
        fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
        (ticketNums, flags) => {
          const completed = ticketNums.filter((_, i) => flags[i]);
          const subjects = completed.map((n) => `feat: implement #${n} stuff`);
          const detected = parseCompletedTicketNumbers(subjects, ticketNums);
          expect([...detected].sort((a, b) => a - b)).toEqual([...completed].sort((a, b) => a - b));
        },
      ),
      { numRuns: 100 },
    );
  });

  it("parses changed line counts from git diff --stat output", () => {
    expect(parseDiffStatChangedLines("")).toBe(0);
    expect(parseDiffStatChangedLines("not a diff stat")).toBe(0);
    expect(parseDiffStatChangedLines(" 1 file changed, 1 insertion(+)")).toBe(1);
    expect(parseDiffStatChangedLines(" 1 file changed, 1 deletion(-)")).toBe(1);
    expect(parseDiffStatChangedLines(" 2 files changed, 1 insertion(+), 1 deletion(-)")).toBe(2);
    expect(
      parseDiffStatChangedLines(
        [
          " src/a.ts | 120 ++++++++++++++++++++++++++++++++++++++++++++++++++",
          " src/b.ts |  45 -------------------",
          " 3 files changed, 120 insertions(+), 45 deletions(-)",
        ].join("\n"),
      ),
    ).toBe(165);
    expect(parseDiffStatChangedLines(" 1 file changed, 0 insertions(+), 0 deletions(-)")).toBe(0);
  });

  it("sums insertions and deletions accurately across arbitrary diff stats (PBT)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        (files, ins, del) => {
          const parts = [`${files} ${files === 1 ? "file" : "files"} changed`];
          if (ins > 0) parts.push(`${ins} ${ins === 1 ? "insertion" : "insertions"}(+)`);
          if (del > 0) parts.push(`${del} ${del === 1 ? "deletion" : "deletions"}(-)`);
          const stat = ` src/file.ts | ${ins + del} ++--\n ${parts.join(", ")}\n`;
          expect(parseDiffStatChangedLines(stat)).toBe(ins + del);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("execShell and prepareBranch", () => {
  it("executes shell commands via sh -lc and returns exit code", async () => {
    const dir = makeTempDir();
    const ok = await execShell("printf hello", dir);
    expect(ok).toEqual({ stdout: "hello", stderr: "", exitCode: 0 });

    const fail = await execShell("printf oops >&2; exit 4", dir);
    expect(fail.exitCode).toBe(4);
    expect(fail.stderr).toContain("oops");
  });

  it("creates, resumes, and --fresh resets integration branch while guarding dirty trees", async () => {
    const { repo, baseSha } = makeGitRepo();

    // Untracked .sandcastle/ does not block prepareBranch
    mkdirSync(path.join(repo, ".sandcastle", "logs"), { recursive: true });
    writeFileSync(path.join(repo, ".sandcastle", "logs", "note.log"), "ok\n");

    const created = await prepareBranch(repo, "integration/spec-30", "main", false);
    expect(created.branch).toBe("integration/spec-30");
    expect(created.baseSha).toBe(baseSha);
    expect(git(repo, "branch", "--show-current")).toBe("integration/spec-30");

    const commitSha = addCommit(repo, { "a.txt": "1\n" }, "feat: #31");
    git(repo, "checkout", "-q", "main");

    const resumed = await prepareBranch(repo, "integration/spec-30", "main", false);
    expect(resumed.headSha).toBe(commitSha);

    const reset = await prepareBranch(repo, "integration/spec-30", "main", true);
    expect(reset.headSha).toBe(baseSha);

    // Dirty tracked file outside .sandcastle/ is rejected
    writeFileSync(path.join(repo, "README.md"), "dirty\n");
    await expect(prepareBranch(repo, "integration/spec-30", "main", false)).rejects.toThrow(
      /not clean|dirty/i,
    );
  });
});

describe("detectCompletedTickets, getDiffStat, and pushBranch", () => {
  it("detects tickets referenced in commits since baseSha and reports diff stat", async () => {
    const { repo, baseSha } = makeGitRepo();
    expect(await detectCompletedTickets(repo, baseSha, [3, 31, 32])).toEqual(new Set());

    addCommit(repo, { "core.ts": "export const x = 1;\n" }, "feat: core (#31)");
    expect(await detectCompletedTickets(repo, baseSha, [3, 31, 32])).toEqual(new Set([31]));

    const stat = await getDiffStat(repo, baseSha);
    expect(stat).toContain("core.ts");
  });

  it("pushes branch via injected exec seam with and without force-with-lease", async () => {
    const calls: Array<{ cmd: string; args: readonly string[]; cwd: string }> = [];
    const okExec = async (cmd: string, args: readonly string[], cwd: string) => {
      calls.push({ cmd, args, cwd });
      return { stdout: "", stderr: "", exitCode: 0 };
    };

    await pushBranch("/tmp/repo", "integration/spec-30", false, okExec);
    await pushBranch("/tmp/repo", "integration/spec-30", true, okExec);

    expect(calls).toEqual([
      { cmd: "git", args: ["push", "-u", "origin", "integration/spec-30"], cwd: "/tmp/repo" },
      { cmd: "git", args: ["push", "-u", "--force-with-lease", "origin", "integration/spec-30"], cwd: "/tmp/repo" },
    ]);

    const failExec = async () => ({ stdout: "", stderr: "rejected", exitCode: 1 });
    await expect(pushBranch("/tmp/repo", "integration/spec-30", false, failExec)).rejects.toThrow(/rejected/);
  });
});

describe("runDeterministicGate", () => {
  it("fails on dirty tree (outside .sandcastle/) or missing commits ahead of preTicketSha", async () => {
    const { repo, baseSha } = makeGitRepo();
    writeFileSync(path.join(repo, "untracked.txt"), "oops\n");
    const dirtyFail = await runDeterministicGate(repo, "integration/spec-30", baseSha, "true");
    expect(dirtyFail).toMatch(/not clean/i);

    rmSync(path.join(repo, "untracked.txt"));
    const noCommitFail = await runDeterministicGate(repo, "integration/spec-30", baseSha, "true");
    expect(noCommitFail).toMatch(/no new commits/i);
  });

  it("ignores .sandcastle/ files, runs verifyCommand, and only runs pnpm install on pnpm-lock.yaml change", async () => {
    const { repo, baseSha } = makeGitRepo();
    addCommit(repo, { "package.json": JSON.stringify({ name: "fixture" }) }, "feat: #31");
    mkdirSync(path.join(repo, ".sandcastle", "logs"), { recursive: true });
    writeFileSync(path.join(repo, ".sandcastle", "logs", "prev.log"), "ignored\n");

    const fakeBin = makeTempDir("sandcastle-bin-");
    const marker = path.join(fakeBin, "pnpm-ran.txt");
    const fakePnpm = path.join(fakeBin, "pnpm");
    writeFileSync(fakePnpm, `#!/bin/sh\nprintf yes > ${JSON.stringify(marker)}\nexit 0\n`);
    chmodSync(fakePnpm, 0o755);
    process.env.PATH = `${fakeBin}:${originalPath ?? ""}`;

    expect(await runDeterministicGate(repo, "integration/spec-30", baseSha, "true")).toBeNull();
    expect(existsSync(marker)).toBe(false);

    addCommit(repo, { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, "chore: lockfile");
    expect(await runDeterministicGate(repo, "integration/spec-30", baseSha, "true")).toBeNull();
    expect(existsSync(marker)).toBe(true);
  });

  it("bounds failure feedback to <= 8 KB and persists full log", async () => {
    const { repo, baseSha } = makeGitRepo();
    addCommit(repo, { "a.txt": "1\n" }, "feat: #31");

    const feedback = await runDeterministicGate(
      repo,
      "integration/spec-30",
      baseSha,
      "node -e \"console.log('X'.repeat(20000)); process.exit(1)\"",
    );

    expect(feedback).not.toBeNull();
    expect(Buffer.byteLength(feedback!, "utf8")).toBeLessThanOrEqual(MAX_GATE_FEEDBACK_BYTES);
    const logPath = path.join(repo, ".sandcastle", "logs", "deterministic-gate-failure.log");
    expect(readFileSync(logPath, "utf8").length).toBeGreaterThanOrEqual(20_000);
  });
});
