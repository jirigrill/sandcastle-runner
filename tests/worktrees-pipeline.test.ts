import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Sandbox, SandboxRunResult, Worktree } from "@ai-hero/sandcastle";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CliConfig } from "../src/cli.js";
import type { SpecContext, TicketNode } from "../src/github.js";
import { AsyncMutex } from "../src/shell.js";
import {
  runTicketPipeline,
  type TicketPipelineDeps,
} from "../src/ticket-pipeline.js";
import type { ReviewResult } from "../src/verifier.js";

const tempDirs: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function commitFile(cwd: string, name: string, content: string, message = "change"): void {
  const target = path.join(cwd, name);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", message);
}

function makeRepo(): { repo: string; parent: string } {
  const parent = mkdtempSync(path.join(tmpdir(), "sandcastle-worktrees-pipeline-"));
  tempDirs.push(parent);
  const repo = path.join(parent, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "test@example.test");
  git(repo, "config", "user.name", "Test");
  writeFileSync(path.join(repo, "README.md"), "initial\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "initial");
  git(repo, "checkout", "-q", "-b", "integration/spec-42");
  return { repo, parent };
}

function makeWorktree(parent: string): { worktreePath: string; branch: string } {
  const branch = "ticket/1";
  const worktreePath = path.join(parent, "ticket-1");
  const repo = path.join(parent, "repo");
  git(repo, "worktree", "add", "-q", "-b", branch, worktreePath);
  return { worktreePath, branch };
}

function makeRunResult(
  resume?: (prompt: string) => Promise<SandboxRunResult>,
): SandboxRunResult {
  return {
    iterations: [],
    stdout: "",
    commits: [],
    ...(resume !== undefined ? { resume } : {}),
  } as unknown as SandboxRunResult;
}

function makeTicket(): TicketNode {
  return {
    number: 1,
    title: "First ticket",
    body: "Ticket body",
    url: "https://example.test/issues/1",
    state: "OPEN",
    blockedBy: [],
  };
}

function makeCtx(): SpecContext {
  const ticket = makeTicket();
  return {
    repoSlug: "local/test",
    specNumber: 42,
    specTitle: "Test Spec",
    specBody: "Spec body",
    specUrl: "",
    isStandalone: false,
    tickets: [ticket],
  };
}

function makeConfig(repo: string, overrides: Partial<CliConfig> = {}): CliConfig {
  return {
    repoPath: repo,
    configPath: null,
    specNumber: 42,
    specFile: null,
    ticketNumber: undefined,
    mode: "worktrees",
    baseBranch: "main",
    integrationBranch: "integration/spec-42",
    builderModel: "opencode/builder",
    orchestratorModel: "opencode-go/orchestrator#high",
    triageModel: "opencode-go/claude-haiku-5-5",
    triageShadow: true,
    escalateDiffLines: 150,
    escalateDiffFiles: 5,
    verifierModels: ["opencode/v1#high", "opencode/v2#high"],
    prModel: "opencode/pr",
    maxRounds: 4,
    builderMaxIterations: 2,
    concurrency: 1,
    verifierIdleTimeoutSeconds: 1200,
    skillsDir: path.join(tmpdir(), "sandcastle-skills"),
    dryRun: false,
    builderShellOnly: true,
    noPr: true,
    resumeTicket: true,
    verifyCommand: "true",
    allowWeb: true,
    fastVerify: false,
    ...overrides,
  };
}

function makeDeps(options: {
  worktreePath: string;
  branch: string;
  sandbox: Sandbox;
  verdicts?: readonly ReviewResult[];
  reviewSpy?: ReturnType<typeof vi.fn>;
}) {
  const closeSandbox = vi.fn(async () => ({}));
  const sandbox = Object.assign(options.sandbox, { close: closeSandbox });
  const createSandbox = vi.fn(async () => sandbox);
  const closeWorktree = vi.fn(async () => ({}));
  const wt = {
    branch: options.branch,
    worktreePath: options.worktreePath,
    createSandbox,
    close: closeWorktree,
  } as unknown as Worktree;
  const verdicts = options.verdicts ?? [
    { approved: true, summary: "Looks good", issues: [] },
  ];
  let reviewIndex = 0;
  const defaultReview = vi.fn(async () => verdicts[reviewIndex++] ?? verdicts.at(-1)!);
  const review = options.reviewSpy ?? defaultReview;
  const createWorktree = vi.fn(async () => wt);
  const createSandboxProvider = vi.fn(() => ({}) as never);
  const createHooks = vi.fn(() => undefined);
  const createAgent = vi.fn(() => ({}) as never);
  const deps: TicketPipelineDeps = {
    createWorktree,
    createSandboxProvider,
    createSandboxHooks: createHooks,
    createAgent,
    runConsensusReview: review as TicketPipelineDeps["runConsensusReview"],
  };
  return {
    deps,
    createSandbox,
    closeSandbox,
    closeWorktree,
    createSandboxProvider,
    createHooks,
    review,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("worktrees ticket pipeline upgrades", () => {
  it("reuses one Sandbox handle per ticket worktree and warm-resumes Round 2+ with feedback", async () => {
    const { repo, parent } = makeRepo();
    const { worktreePath, branch } = makeWorktree(parent);
    const resumePrompts: string[] = [];
    const resume = vi.fn(async (prompt: string) => {
      resumePrompts.push(prompt);
      commitFile(worktreePath, "fixed.txt", "fixed\n", "fix gate failure");
      return makeRunResult(resume);
    });
    const run = vi.fn(async () => {
      commitFile(worktreePath, "break.txt", "broken\n", "first attempt");
      return makeRunResult(resume);
    });
    const sandbox = { branch, worktreePath, run, close: vi.fn() } as unknown as Sandbox;
    const harness = makeDeps({ worktreePath, branch, sandbox });
    const telemetry = vi.fn();

    await runTicketPipeline(
      makeConfig(repo, { verifyCommand: "test -f fixed.txt" }),
      makeCtx(),
      makeTicket(),
      new AsyncMutex(),
      vi.fn(async () => {}),
      telemetry,
      harness.deps,
    );

    expect(harness.createSandboxProvider).toHaveBeenCalledTimes(1);
    expect(harness.createHooks).toHaveBeenCalledTimes(1);
    expect(harness.createSandbox).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resumePrompts).toHaveLength(1);
    expect(resumePrompts[0]).toContain("Fix Round Rules (Round 2");
    expect(resumePrompts[0]).toContain("Deterministic gate");
    expect(resumePrompts[0]).toContain("test -f fixed.txt");
    expect(harness.closeSandbox).toHaveBeenCalledTimes(1);
    expect(harness.closeWorktree).toHaveBeenCalledTimes(1);
    expect(telemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "merged",
        roundsExecuted: 2,
        deterministicGateFailures: 1,
      }),
    );
  });

  it("still closes the worktree when reused Sandbox.close() rejects after a merged ticket", async () => {
    const { repo, parent } = makeRepo();
    const { worktreePath, branch } = makeWorktree(parent);
    const run = vi.fn(async () => {
      commitFile(worktreePath, "feature.txt", "feature\n", "implement");
      return makeRunResult();
    });
    const sandbox = { branch, worktreePath, run, close: vi.fn() } as unknown as Sandbox;
    const harness = makeDeps({
      worktreePath,
      branch,
      sandbox,
      verdicts: [{ approved: true, summary: "Approved", issues: [] }],
    });
    harness.closeSandbox.mockRejectedValueOnce(new Error("close failed"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const telemetry = vi.fn();

    try {
      await expect(
        runTicketPipeline(
          makeConfig(repo),
          makeCtx(),
          makeTicket(),
          new AsyncMutex(),
          vi.fn(async () => {}),
          telemetry,
          harness.deps,
        ),
      ).resolves.toBeUndefined();
      expect(harness.closeSandbox).toHaveBeenCalledTimes(1);
      expect(harness.closeWorktree).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("ticket #1"),
        expect.any(Error),
      );
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ status: "merged" }));
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("does not fail a merged ticket when worktree.close() rejects during teardown", async () => {
    const { repo, parent } = makeRepo();
    const { worktreePath, branch } = makeWorktree(parent);
    const run = vi.fn(async () => {
      commitFile(worktreePath, "feature.txt", "feature\n", "implement");
      return makeRunResult();
    });
    const sandbox = { branch, worktreePath, run, close: vi.fn() } as unknown as Sandbox;
    const harness = makeDeps({
      worktreePath,
      branch,
      sandbox,
      verdicts: [{ approved: true, summary: "Approved", issues: [] }],
    });
    harness.closeWorktree.mockRejectedValueOnce(new Error("worktree busy"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const telemetry = vi.fn();

    try {
      await expect(
        runTicketPipeline(
          makeConfig(repo),
          makeCtx(),
          makeTicket(),
          new AsyncMutex(),
          vi.fn(async () => {}),
          telemetry,
          harness.deps,
        ),
      ).resolves.toBeUndefined();
      expect(harness.closeWorktree).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("ticket #1"),
        expect.any(Error),
      );
      expect(telemetry).toHaveBeenCalledWith(expect.objectContaining({ status: "merged" }));
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("runs verifyCommand on the integration branch immediately after merging each ticket", async () => {
    const { repo, parent } = makeRepo();
    const { worktreePath, branch } = makeWorktree(parent);
    const run = vi.fn(async () => {
      commitFile(worktreePath, "feature.txt", "feature\n", "implement");
      return makeRunResult();
    });
    const sandbox = { branch, worktreePath, run, close: vi.fn() } as unknown as Sandbox;
    const harness = makeDeps({
      worktreePath,
      branch,
      sandbox,
      verdicts: [{ approved: true, summary: "Approved", issues: [] }],
    });
    const onMerged = vi.fn(async () => {});
    const telemetry = vi.fn();

    await expect(
      runTicketPipeline(
        makeConfig(repo, {
          verifyCommand: "test \"$(git rev-parse --abbrev-ref HEAD)\" = ticket/1",
        }),
        makeCtx(),
        makeTicket(),
        new AsyncMutex(),
        onMerged,
        telemetry,
        harness.deps,
      ),
    ).rejects.toThrow(/Integration branch .* failed after merging #1/);

    expect(onMerged).not.toHaveBeenCalled();
    expect(harness.closeSandbox).toHaveBeenCalledTimes(1);
    expect(harness.closeWorktree).toHaveBeenCalledTimes(1);
    expect(telemetry).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed" }),
    );
  });

  it("uses one fast verifier for small clean ticket diffs and full consensus for large diffs", async () => {
    const cases = [
      { label: "small diff with --fast", fastVerify: true, files: 1, expected: ["opencode/v1#high"] },
      {
        label: "large diff with --fast",
        fastVerify: true,
        files: 6,
        expected: ["opencode/v1#high", "opencode/v2#high"],
      },
      {
        label: "small diff without --fast",
        fastVerify: false,
        files: 1,
        expected: ["opencode/v1#high", "opencode/v2#high"],
      },
    ] as const;

    for (const testCase of cases) {
      const { repo, parent } = makeRepo();
      const { worktreePath, branch } = makeWorktree(parent);
      const run = vi.fn(async () => {
        for (let i = 0; i < testCase.files; i++) {
          commitFile(worktreePath, `file-${i}.txt`, `line ${i}\n`, `add ${i}`);
        }
        return makeRunResult();
      });
      const sandbox = { branch, worktreePath, run, close: vi.fn() } as unknown as Sandbox;
      const reviewSpy = vi.fn(async (_params: unknown) => ({
        approved: true,
        summary: testCase.label,
        issues: [],
      }));
      const harness = makeDeps({
        worktreePath,
        branch,
        sandbox,
        reviewSpy,
      });

      await runTicketPipeline(
        makeConfig(repo, { fastVerify: testCase.fastVerify }),
        makeCtx(),
        makeTicket(),
        new AsyncMutex(),
        vi.fn(async () => {}),
        undefined,
        harness.deps,
      );

      expect(reviewSpy).toHaveBeenCalledTimes(1);
      const reviewParams = reviewSpy.mock.calls[0]?.[0] as unknown as {
        verifierModels: readonly string[];
      };
      expect(reviewParams.verifierModels, testCase.label).toEqual(testCase.expected);
    }
  });

  it("includes the 4-point anti-shortcut checklist in worktrees Verifier prompt templates", () => {
    const templates = [
      "review-prompt.md",
      "review-debate-prompt.md",
      "review-consensus-prompt.md",
      "final-review-prompt.md",
    ];
    for (const template of templates) {
      const prompt = readFileSync(
        path.join(import.meta.dirname, "..", "prompts", template),
        "utf8",
      );
      expect(prompt, template).toContain("ANTI-SHORTCUT VERIFICATION CHECKLIST");
      expect(prompt, template).toContain("Fixture & media asset authenticity");
      expect(prompt, template).toContain("CODING_STANDARDS.md` property-test coverage");
      expect(prompt, template).toContain("Boot/initial-state symmetry");
      expect(prompt, template).toContain("UTC midnight/date rollovers");
      expect(prompt, template).toContain("negative-caching of 5xx errors");
    }
  });
});
