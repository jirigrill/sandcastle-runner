import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CliConfig } from "../src/cli.js";
import {
  DIRECT_PROMPT_FILENAME,
  boundDirectGateFeedback,
  prepareDirectIntegrationBranch,
  runDirectPostFlightGate,
  runDirectTicket,
  type DirectFinalizeRequest,
  type DirectRunnerDeps,
} from "../src/direct-runner.js";
import { finalizeIntegrationBranch, type FinalizationDeps } from "../src/finalization.js";
import type { SpecContext, TicketNode } from "../src/github.js";
import type { PostFlightGateSummary, TicketRunSummary } from "../src/run-summary.js";
import { PROMPTS_DIR } from "../src/sandbox.js";
import {
  finalizeDirectTicket,
  type DirectFinalizationState,
} from "../src/run-spec.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sandcastle-direct-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function makeGitRepo(): { repo: string; baseSha: string } {
  const repo = makeTempDir("sandcastle-direct-git-");
  git(repo, "init", "-q");
  git(repo, "checkout", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.test");
  git(repo, "config", "user.name", "Test");
  writeFileSync(path.join(repo, "README.md"), "initial\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "initial");
  const baseSha = git(repo, "rev-parse", "HEAD").trim();
  return { repo, baseSha };
}

function makeTicket(): TicketNode {
  return {
    number: 22,
    title: "Direct mode",
    body: "Implement --mode direct end-to-end.",
    url: "https://github.com/example/repo/issues/22",
    state: "OPEN",
    blockedBy: [],
  };
}

function makeContext(): SpecContext {
  return {
    repoSlug: "example/repo",
    specNumber: 20,
    specTitle: "Adaptive execution modes",
    specBody: "Spec body",
    specUrl: "https://github.com/example/repo/issues/20",
    isStandalone: true,
    tickets: [makeTicket()],
  };
}

function makeConfig(repoPath: string, overrides: Partial<CliConfig> = {}): CliConfig {
  return {
    repoPath,
    configPath: null,
    specNumber: 20,
    specFile: null,
    ticketNumber: undefined,
    mode: "direct",
    baseBranch: "main",
    integrationBranch: "integration/spec-20",
    builderModel: "opencode-go/deepseek-v4.1-flash#high",
    orchestratorModel: "opencode-go/orchestrator#high",
    triageModel: "opencode-go/claude-haiku-5-5",
    triageShadow: true,
    escalateDiffLines: 150,
    escalateDiffFiles: 5,
    verifierModels: ["opencode-go/hy4-flash#high"],
    prModel: "opencode-go/qwen3.8-flash#xhigh",
    maxRounds: 3,
    builderMaxIterations: 5,
    concurrency: 1,
    verifierIdleTimeoutSeconds: 1200,
    skillsDir: "/tmp/skills",
    dryRun: false,
    builderShellOnly: true,
    noPr: false,
    resumeTicket: true,
    verifyCommand: "pnpm verify",
    allowWeb: true,
    fastVerify: false,
    ...overrides,
  };
}

type SessionResult = {
  readonly resume?: (prompt: string) => Promise<SessionResult>;
};

function makeRunnerDeps(overrides: Partial<DirectRunnerDeps> = {}): DirectRunnerDeps {
  return {
    prepareBranch: vi.fn<DirectRunnerDeps["prepareBranch"]>(async () => ({ baseSha: "base" })),
    startSession: vi.fn<DirectRunnerDeps["startSession"]>(async () => ({})),
    runGate: vi.fn<DirectRunnerDeps["runGate"]>(async () => null),
    runPostFlightGate: vi.fn<DirectRunnerDeps["runPostFlightGate"]>(async () => ({
      escalated: false,
      reason: null,
      riskFlags: [],
      shadowVote: null,
      shouldRunVerifier: false,
      layer: null,
    })),
    runVerifier: vi.fn<DirectRunnerDeps["runVerifier"]>(async () => ({
      approved: true,
      summary: "approved",
      issues: [],
    })),
    finalize: vi.fn<DirectRunnerDeps["finalize"]>(async () => {}),
    ...overrides,
  };
}

function captureTelemetry(): {
  readonly summaries: TicketRunSummary[];
  readonly onTelemetry: (summary: TicketRunSummary) => void;
} {
  const summaries: TicketRunSummary[] = [];
  return { summaries, onTelemetry: (summary) => summaries.push(summary) };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("direct mode prompt", () => {
  it("is a compact single-ticket prompt referencing tdd and code-review skills and {{VERIFY_COMMAND}}", () => {
    const prompt = readFileSync(path.join(PROMPTS_DIR, DIRECT_PROMPT_FILENAME), "utf8");
    expect(prompt).toContain("tdd/SKILL.md");
    expect(prompt).toContain("code-review/SKILL.md");
    expect(prompt).toContain("{{VERIFY_COMMAND}}");
    expect(prompt).toContain("{{TASK_ID}}");
    expect(prompt).toContain("{{INTEGRATION_BRANCH}}");
  });
});

describe("prepareDirectIntegrationBranch", () => {
  it("creates integrationBranch from baseBranch and preserves existing commits when resuming", async () => {
    const { repo, baseSha } = makeGitRepo();

    const created = await prepareDirectIntegrationBranch(
      repo,
      "integration/spec-20",
      "main",
      true,
    );
    expect(created.baseSha).toBe(baseSha);
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("integration/spec-20");
    expect(git(repo, "rev-parse", "HEAD").trim()).toBe(baseSha);

    writeFileSync(path.join(repo, "feature.txt"), "work\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "feat: prior work");
    const priorWorkSha = git(repo, "rev-parse", "HEAD").trim();

    const resumed = await prepareDirectIntegrationBranch(
      repo,
      "integration/spec-20",
      "main",
      true,
    );
    expect(resumed.baseSha).toBe(baseSha);
    expect(git(repo, "rev-parse", "HEAD").trim()).toBe(priorWorkSha);
  });

  it("hard-resets integrationBranch to baseBranch when --fresh disables resumeTicket", async () => {
    const { repo, baseSha } = makeGitRepo();
    await prepareDirectIntegrationBranch(repo, "integration/spec-20", "main", true);
    writeFileSync(path.join(repo, "feature.txt"), "work\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "feat: prior work");
    expect(git(repo, "rev-parse", "HEAD").trim()).not.toBe(baseSha);

    const fresh = await prepareDirectIntegrationBranch(
      repo,
      "integration/spec-20",
      "main",
      false,
    );
    expect(fresh.baseSha).toBe(baseSha);
    expect(git(repo, "rev-parse", "HEAD").trim()).toBe(baseSha);
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("integration/spec-20");
  });

  it("rejects a dirty working tree while ignoring .sandcastle runtime logs", async () => {
    const { repo } = makeGitRepo();
    mkdirSync(path.join(repo, ".sandcastle", "logs"), { recursive: true });
    writeFileSync(path.join(repo, ".sandcastle", "logs", "run.log"), "log\n");
    await expect(
      prepareDirectIntegrationBranch(repo, "integration/spec-20", "main", true),
    ).resolves.toMatchObject({ baseSha: expect.any(String) });

    writeFileSync(path.join(repo, "dirty.txt"), "dirty\n");
    await expect(
      prepareDirectIntegrationBranch(repo, "integration/spec-20", "main", true),
    ).rejects.toThrow(/uncommitted changes/i);
  });
});

describe("boundDirectGateFeedback", () => {
  it("bounds oversized feedback to 8 KB while preserving the head and failure tail", () => {
    const huge = `HEAD_MARKER\n${"X".repeat(20_000)}\nTAIL_MARKER`;
    const bounded = boundDirectGateFeedback(huge);
    expect(bounded.length).toBeLessThanOrEqual(8000);
    expect(bounded).toContain("HEAD_MARKER");
    expect(bounded).toContain("TAIL_MARKER");
    expect(bounded).toContain("gate feedback truncated");
  });
});

describe("runDirectTicket", () => {
  it("runs one warm head session, host DeterministicGate, and finalization on the happy path", async () => {
    const repoPath = makeTempDir();
    const ticket = makeTicket();
    const ctx = makeContext();
    const config = makeConfig(repoPath, {
      builderModel: "opencode-go/custom-builder#high",
      builderShellOnly: true,
      allowWeb: false,
      verifyCommand: "npm run check",
      integrationBranch: "integration/custom",
    });
    const startResult: SessionResult = {};
    const deps = makeRunnerDeps({
      startSession: vi.fn<DirectRunnerDeps["startSession"]>(async () => startResult),
    });
    const telemetry = captureTelemetry();

    await runDirectTicket({
      config,
      ctx,
      ticket,
      deps,
      onTelemetry: telemetry.onTelemetry,
    });

    expect(deps.prepareBranch).toHaveBeenCalledWith(
      repoPath,
      "integration/custom",
      "main",
      true,
    );
    expect(deps.startSession).toHaveBeenCalledTimes(1);
    const sessionRequest = vi.mocked(deps.startSession).mock.calls[0]![0];
    expect(sessionRequest.name).toBe("spec-20-direct-r1");
    expect(sessionRequest.model).toBe("opencode-go/custom-builder#high");
    expect(sessionRequest.agentOptions).toEqual({
      shellOnly: true,
      allowWeb: false,
      disableSubagents: true,
    });
    expect(sessionRequest.promptFile).toBe(
      path.join(PROMPTS_DIR, DIRECT_PROMPT_FILENAME),
    );
    expect(sessionRequest.promptArgs.VERIFY_COMMAND).toBe("npm run check");
    expect(sessionRequest.promptArgs.INTEGRATION_BRANCH).toBe("integration/custom");
    expect(sessionRequest.promptArgs.TASK_ID).toBe("22");

    const prompt = readFileSync(
      path.join(PROMPTS_DIR, DIRECT_PROMPT_FILENAME),
      "utf8",
    );
    for (const match of prompt.matchAll(/\{\{([A-Z_]+)\}\}/g)) {
      const key = match[1]!;
      expect(sessionRequest.promptArgs).toHaveProperty(key);
    }

    expect(deps.runGate).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.runGate).mock.calls[0]![0]).toEqual({
      repoPath,
      branch: "integration/custom",
      baseSha: "base",
      verifyCommand: "npm run check",
    });
    expect(deps.finalize).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.finalize).mock.calls[0]![0]).toMatchObject({
      ticket,
      noPr: false,
    });
    expect(telemetry.summaries).toEqual([
      expect.objectContaining({
        ticketNumber: 22,
        status: "completed",
        roundsExecuted: 1,
        deterministicGateFailures: 0,
      }),
    ]);
  });

  it("warm-resumes the same session with bounded 8 KB feedback when DeterministicGate fails", async () => {
    const repoPath = makeTempDir();
    const ticket = makeTicket();
    const ctx = makeContext();
    const config = makeConfig(repoPath);
    const successfulResumeResult: SessionResult = {};
    const resume = vi.fn<(prompt: string) => Promise<SessionResult>>(async () =>
      successfulResumeResult,
    );
    const deps = makeRunnerDeps({
      startSession: vi.fn<DirectRunnerDeps["startSession"]>(async () => ({ resume })),
      runGate: vi
        .fn<DirectRunnerDeps["runGate"]>()
        .mockResolvedValueOnce(`FAIL_HEAD\n${"Y".repeat(20_000)}\nFAIL_TAIL`)
        .mockResolvedValueOnce(null),
    });
    const telemetry = captureTelemetry();

    await runDirectTicket({
      config,
      ctx,
      ticket,
      deps,
      onTelemetry: telemetry.onTelemetry,
    });

    expect(deps.startSession).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledTimes(1);
    const feedback = resume.mock.calls[0]![0];
    expect(feedback.length).toBeLessThanOrEqual(8000);
    expect(feedback).toContain("FAIL_HEAD");
    expect(feedback).toContain("FAIL_TAIL");
    expect(deps.runGate).toHaveBeenCalledTimes(2);
    expect(deps.finalize).toHaveBeenCalledTimes(1);
    expect(telemetry.summaries[0]).toMatchObject({
      status: "completed",
      roundsExecuted: 2,
      deterministicGateFailures: 1,
    });
  });

  it("stops after maxRounds gate failures and reports a failed ticket summary", async () => {
    const repoPath = makeTempDir();
    const ticket = makeTicket();
    const ctx = makeContext();
    const config = makeConfig(repoPath, { maxRounds: 2 });
    const resume = vi.fn<(prompt: string) => Promise<SessionResult>>();
    resume.mockImplementation(async () => ({ resume }));
    let gateCalls = 0;
    const deps = makeRunnerDeps({
      startSession: vi.fn<DirectRunnerDeps["startSession"]>(async () => ({ resume })),
      runGate: vi.fn<DirectRunnerDeps["runGate"]>(async () => {
        gateCalls++;
        return `gate failure ${gateCalls}`;
      }),
    });
    const telemetry = captureTelemetry();

    await expect(
      runDirectTicket({
        config,
        ctx,
        ticket,
        deps,
        onTelemetry: telemetry.onTelemetry,
      }),
    ).rejects.toThrow(/within 2 round/);

    expect(deps.startSession).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(gateCalls).toBe(2);
    expect(deps.finalize).not.toHaveBeenCalled();
    expect(telemetry.summaries[0]).toMatchObject({
      status: "failed",
      roundsExecuted: 2,
      deterministicGateFailures: 2,
    });
  });

  it("passes --fresh (resumeTicket=false) to branch preparation", async () => {
    const repoPath = makeTempDir();
    const config = makeConfig(repoPath, { resumeTicket: false });
    const deps = makeRunnerDeps();

    await runDirectTicket({
      config,
      ctx: makeContext(),
      ticket: makeTicket(),
      deps,
    });

    expect(deps.prepareBranch).toHaveBeenCalledWith(
      repoPath,
      config.integrationBranch,
      config.baseBranch,
      false,
    );
  });

  it("runs draft PR finalization (skipping finalIntegrationReview) unless --no-pr", async () => {
    const repoPath = makeTempDir();
    const ticket = makeTicket();
    const ctx = makeContext();

    const makeFinalizationDeps = (): FinalizationDeps => ({
      runFinalReview: vi.fn<FinalizationDeps["runFinalReview"]>(async () => {
        throw new Error("finalIntegrationReview must be skipped in direct mode");
      }),
      runFinalFix: vi.fn<FinalizationDeps["runFinalFix"]>(async () => {
        throw new Error("finalIntegrationReview must be skipped in direct mode");
      }),
      getWorkingTreeStatus: vi.fn<FinalizationDeps["getWorkingTreeStatus"]>(async () => ""),
      runFinalVerification: vi.fn<FinalizationDeps["runFinalVerification"]>(async () => ({
        passed: true,
        summary: "verify passed",
      })),
      syncAndPushDraftPr: vi.fn<FinalizationDeps["syncAndPushDraftPr"]>(
        async () => "https://github.com/example/repo/pull/22",
      ),
      updatePrBodyWithEvidence: vi.fn<FinalizationDeps["updatePrBodyWithEvidence"]>(
        async () => {},
      ),
      markPrReady: vi.fn<FinalizationDeps["markPrReady"]>(async () => {}),
    });

    const draftDeps = makeFinalizationDeps();
    const draftFinalize = vi.fn<DirectRunnerDeps["finalize"]>(
      async (request: DirectFinalizeRequest) => {
        await finalizeIntegrationBranch({
          isStandalone: true,
          noPr: request.noPr,
          deps: draftDeps,
        });
      },
    );
    await runDirectTicket({
      config: makeConfig(repoPath, { noPr: false }),
      ctx,
      ticket,
      deps: makeRunnerDeps({ finalize: draftFinalize }),
    });

    expect(draftFinalize).toHaveBeenCalledWith(expect.objectContaining({ noPr: false }));
    expect(draftDeps.runFinalReview).not.toHaveBeenCalled();
    expect(draftDeps.runFinalVerification).toHaveBeenCalledTimes(1);
    expect(draftDeps.syncAndPushDraftPr).toHaveBeenCalledTimes(1);
    expect(draftDeps.markPrReady).toHaveBeenCalledWith(
      "https://github.com/example/repo/pull/22",
    );

    const noPrDeps = makeFinalizationDeps();
    const noPrFinalize = vi.fn<DirectRunnerDeps["finalize"]>(
      async (request: DirectFinalizeRequest) => {
        await finalizeIntegrationBranch({
          isStandalone: true,
          noPr: request.noPr,
          deps: noPrDeps,
        });
      },
    );
    await runDirectTicket({
      config: makeConfig(repoPath, { noPr: true }),
      ctx,
      ticket,
      deps: makeRunnerDeps({ finalize: noPrFinalize }),
    });

    expect(noPrFinalize).toHaveBeenCalledWith(expect.objectContaining({ noPr: true }));
    expect(noPrDeps.runFinalReview).not.toHaveBeenCalled();
    expect(noPrDeps.runFinalVerification).toHaveBeenCalledTimes(1);
    expect(noPrDeps.syncAndPushDraftPr).not.toHaveBeenCalled();
    expect(noPrDeps.updatePrBodyWithEvidence).not.toHaveBeenCalled();
    expect(noPrDeps.markPrReady).not.toHaveBeenCalled();
  });
});


function makeMultiTicketContext(): SpecContext {
  return {
    ...makeContext(),
    isStandalone: false,
    tickets: [
      makeTicket(),
      {
        ...makeTicket(),
        number: 23,
        title: "Other ticket",
        url: "https://github.com/example/repo/issues/23",
      },
    ],
  };
}

function makeDirectFinalizationIo() {
  return {
    ensureDraftPr: vi.fn(async () => "https://github.com/example/repo/pull/22"),
    generateAndApplyPrBody: vi.fn(async () => {}),
    runHostFinalVerification: vi.fn(async () => ({
      passed: true,
      summary: "verify passed",
    })),
    markPrReady: vi.fn(async () => {}),
    mustExec: vi.fn(async () => ""),
  };
}

describe("finalizeDirectTicket", () => {
  const prUrl = "https://github.com/example/repo/pull/22";

  it("keeps the draft PR as draft for a partial --ticket direct run on a multi-ticket Spec", async () => {
    const repoPath = makeTempDir();
    const ctx = makeMultiTicketContext();
    const ticket = ctx.tickets[0]!;
    const config = makeConfig(repoPath);
    const io = makeDirectFinalizationIo();
    const finalIntegrationState: DirectFinalizationState = {
      applicable: false,
      rounds: 0,
      approved: false,
      verificationPassed: null,
    };
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      await finalizeDirectTicket({
        request: {
          repoPath,
          integrationBranch: config.integrationBranch,
          ticket,
          spec: ctx,
          noPr: false,
        },
        config,
        finalIntegrationState,
        deps: io,
      });

      expect(io.ensureDraftPr).toHaveBeenCalledWith(
        repoPath,
        ctx,
        config.integrationBranch,
        [ticket.number],
        false,
      );
      expect(io.markPrReady).not.toHaveBeenCalled();
      expect(logSpy.mock.calls.flat().join("\n")).toContain("Draft PR stays draft");
    } finally {
      logSpy.mockRestore();
    }

    expect(finalIntegrationState).toEqual({
      applicable: true,
      rounds: 0,
      approved: true,
      verificationPassed: true,
    });
  });

  it.each<[string, SpecContext]>([
    ["standalone", makeContext()],
    ["single-ticket Spec", { ...makeContext(), isStandalone: false }],
  ])("marks the PR ready for a complete %s direct run", async (_label, ctx) => {
    const repoPath = makeTempDir();
    const ticket = ctx.tickets[0]!;
    const config = makeConfig(repoPath);
    const io = makeDirectFinalizationIo();

    await finalizeDirectTicket({
      request: {
        repoPath,
        integrationBranch: config.integrationBranch,
        ticket,
        spec: ctx,
        noPr: false,
      },
      config,
      finalIntegrationState: {
        applicable: false,
        rounds: 0,
        approved: false,
        verificationPassed: null,
      },
      deps: io,
    });

    expect(io.ensureDraftPr).toHaveBeenCalledWith(
      repoPath,
      ctx,
      config.integrationBranch,
      [ticket.number],
      true,
    );
    expect(io.markPrReady).toHaveBeenCalledWith(repoPath, ctx.repoSlug, prUrl);
  });

  it("force-pushes before creating the draft PR for a --fresh direct run", async () => {
    const repoPath = makeTempDir();
    const ctx = makeContext();
    const ticket = ctx.tickets[0]!;
    const config = makeConfig(repoPath, { resumeTicket: false });
    const baseIo = makeDirectFinalizationIo();
    const calls: string[] = [];
    const io = {
      ...baseIo,
      mustExec: vi.fn(async (_cmd: string, args: readonly string[], _cwd: string) => {
        calls.push(`mustExec:${args.join(" ")}`);
        return "";
      }),
      ensureDraftPr: vi.fn(async () => {
        calls.push("ensureDraftPr");
        return prUrl;
      }),
    };

    await finalizeDirectTicket({
      request: {
        repoPath,
        integrationBranch: config.integrationBranch,
        ticket,
        spec: ctx,
        noPr: false,
      },
      config,
      finalIntegrationState: {
        applicable: false,
        rounds: 0,
        approved: false,
        verificationPassed: null,
      },
      deps: io,
    });

    expect(io.mustExec).toHaveBeenCalledWith(
      "git",
      ["push", "--force-with-lease", "origin", config.integrationBranch],
      repoPath,
    );
    expect(calls.indexOf(`mustExec:push --force-with-lease origin ${config.integrationBranch}`)).toBeLessThan(
      calls.indexOf("ensureDraftPr"),
    );
  });

  it("does not force-push on a default resume direct run", async () => {
    const repoPath = makeTempDir();
    const ctx = makeContext();
    const ticket = ctx.tickets[0]!;
    const config = makeConfig(repoPath);
    const io = makeDirectFinalizationIo();

    await finalizeDirectTicket({
      request: {
        repoPath,
        integrationBranch: config.integrationBranch,
        ticket,
        spec: ctx,
        noPr: false,
      },
      config,
      finalIntegrationState: {
        applicable: false,
        rounds: 0,
        approved: false,
        verificationPassed: null,
      },
      deps: io,
    });

    expect(io.mustExec).not.toHaveBeenCalled();
    expect(io.ensureDraftPr).toHaveBeenCalledTimes(1);
  });

  it("captures the failed final verification outcome before finalization rejects", async () => {
    const repoPath = makeTempDir();
    const ctx = makeContext();
    const ticket = ctx.tickets[0]!;
    const config = makeConfig(repoPath);
    const io = makeDirectFinalizationIo();
    io.runHostFinalVerification.mockResolvedValue({
      passed: false,
      summary: "verify failed",
    });
    const finalIntegrationState: DirectFinalizationState = {
      applicable: false,
      rounds: 0,
      approved: false,
      verificationPassed: null,
    };

    await expect(
      finalizeDirectTicket({
        request: {
          repoPath,
          integrationBranch: config.integrationBranch,
          ticket,
          spec: ctx,
          noPr: false,
        },
        config,
        finalIntegrationState,
        deps: io,
      }),
    ).rejects.toThrow("Final verification failed.");

    expect(finalIntegrationState).toEqual({
      applicable: true,
      rounds: 0,
      approved: false,
      verificationPassed: false,
    });
  });
});

describe("direct PostFlightGate and System 2 escalation loop", () => {
  const layer1Decision = {
    escalated: true,
    reason: "Layer 1: changed lines 200 > 150",
    riskFlags: [],
    shadowVote: null,
    shouldRunVerifier: true,
    layer: 1 as const,
  };

  it("runs the cold System 2 Verifier on escalation and records the gate outcome", async () => {
    const repoPath = makeTempDir();
    const ticket = makeTicket();
    const ctx = makeContext();
    const config = makeConfig(repoPath);
    const runPostFlightGate = vi.fn<DirectRunnerDeps["runPostFlightGate"]>(
      async () => layer1Decision,
    );
    const runVerifier = vi.fn<DirectRunnerDeps["runVerifier"]>(async () => ({
      approved: true,
      summary: "looks correct",
      issues: [],
    }));
    const deps = makeRunnerDeps({ runPostFlightGate, runVerifier });
    const postFlight: PostFlightGateSummary[] = [];

    await runDirectTicket({
      config,
      ctx,
      ticket,
      deps,
      onPostFlightGate: (summary) => postFlight.push(summary),
    });

    expect(runPostFlightGate).toHaveBeenCalledWith({
      repoPath,
      baseSha: "base",
      ticket,
      deterministicGateRetries: 0,
      config: {
        escalateDiffLines: 150,
        escalateDiffFiles: 5,
        triageModel: "opencode-go/claude-haiku-5-5",
        triageShadow: true,
      },
      triageAdapter: null,
    });
    expect(runVerifier).toHaveBeenCalledTimes(1);
    const verifierRequest = vi.mocked(runVerifier).mock.calls[0]![0];
    expect(verifierRequest.model).toBe(config.verifierModels[0]);
    expect(verifierRequest.promptFile).toBe(path.join(PROMPTS_DIR, "review-prompt.md"));
    expect(verifierRequest.promptArgs).toMatchObject({
      TASK_ID: "22",
      ISSUE_TITLE: ticket.title,
      ISSUE_BODY: ticket.body,
      BASE_SHA: "base",
      ROUND: "1",
      TARGET_BRANCH: config.integrationBranch,
      SKILLS_DIR: config.skillsDir,
      VERIFY_COMMAND: config.verifyCommand,
    });
    expect(deps.finalize).toHaveBeenCalledTimes(1);
    expect(postFlight.at(-1)).toEqual({
      escalated: true,
      reason: layer1Decision.reason,
      verifierApproved: true,
    });
  });

  it("logs Layer 2 risk flags and shadow vote while still running System 2 in shadow mode", async () => {
    const repoPath = makeTempDir();
    const deps = makeRunnerDeps({
      runPostFlightGate: vi.fn<DirectRunnerDeps["runPostFlightGate"]>(async () => ({
        escalated: false,
        reason: null,
        riskFlags: [],
        shadowVote: "ship",
        shouldRunVerifier: true,
        layer: 2,
      })),
    });
    const postFlight: PostFlightGateSummary[] = [];

    await runDirectTicket({
      config: makeConfig(repoPath),
      ctx: makeContext(),
      ticket: makeTicket(),
      deps,
      onPostFlightGate: (summary) => postFlight.push(summary),
    });

    expect(deps.runVerifier).toHaveBeenCalledTimes(1);
    expect(deps.finalize).toHaveBeenCalledTimes(1);
    expect(postFlight.at(-1)).toEqual({
      escalated: false,
      reason: null,
      riskFlags: [],
      shadowVote: "ship",
      verifierApproved: true,
    });
  });

  it("ships without a Verifier when non-shadow Layer 2 votes ship", async () => {
    const repoPath = makeTempDir();
    const deps = makeRunnerDeps({
      runPostFlightGate: vi.fn<DirectRunnerDeps["runPostFlightGate"]>(async () => ({
        escalated: false,
        reason: null,
        riskFlags: [],
        shadowVote: "ship",
        shouldRunVerifier: false,
        layer: 2,
      })),
    });
    const postFlight: PostFlightGateSummary[] = [];

    await runDirectTicket({
      config: makeConfig(repoPath, { triageShadow: false }),
      ctx: makeContext(),
      ticket: makeTicket(),
      deps,
      onPostFlightGate: (summary) => postFlight.push(summary),
    });

    expect(deps.runVerifier).not.toHaveBeenCalled();
    expect(deps.finalize).toHaveBeenCalledTimes(1);
    expect(postFlight.at(-1)).toEqual({
      escalated: false,
      reason: null,
      riskFlags: [],
      shadowVote: "ship",
      verifierApproved: null,
    });
  });

  it("warm-resumes the Builder with verifier defects, re-runs DeterministicGate, and re-verifies within maxRounds", async () => {
    const repoPath = makeTempDir();
    const config = makeConfig(repoPath, { maxRounds: 3 });
    const resume = vi.fn<(prompt: string) => Promise<SessionResult>>(async () => ({}));
    let verifierCalls = 0;
    const runPostFlightGate = vi.fn<DirectRunnerDeps["runPostFlightGate"]>(
      async () => layer1Decision,
    );
    const runVerifier = vi.fn<DirectRunnerDeps["runVerifier"]>(async () => {
      verifierCalls++;
      if (verifierCalls === 1) {
        return {
          approved: false,
          summary: "found blocking defects",
          issues: ["Fix race in teardown", "Add missing edge test"],
        };
      }
      return { approved: true, summary: "fixed", issues: [] };
    });
    const deps = makeRunnerDeps({
      startSession: vi.fn<DirectRunnerDeps["startSession"]>(async () => ({ resume })),
      runPostFlightGate,
      runVerifier,
    });
    const telemetry = captureTelemetry();
    const postFlight: PostFlightGateSummary[] = [];

    await runDirectTicket({
      config,
      ctx: makeContext(),
      ticket: makeTicket(),
      deps,
      onTelemetry: telemetry.onTelemetry,
      onPostFlightGate: (summary) => postFlight.push(summary),
    });

    expect(deps.startSession).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume.mock.calls[0]![0]).toContain("Fix race in teardown");
    expect(resume.mock.calls[0]![0]).toContain("Add missing edge test");
    expect(deps.runGate).toHaveBeenCalledTimes(2);
    expect(runPostFlightGate).toHaveBeenCalledTimes(1);
    expect(runVerifier).toHaveBeenCalledTimes(2);
    expect(deps.finalize).toHaveBeenCalledTimes(1);
    expect(telemetry.summaries[0]).toMatchObject({
      status: "completed",
      roundsExecuted: 2,
      deterministicGateFailures: 0,
    });
    expect(postFlight.at(-1)).toEqual({
      escalated: true,
      reason: layer1Decision.reason,
      verifierApproved: true,
    });
  });

  it("passes deterministic gate retry count into PostFlightGate Layer 1", async () => {
    const repoPath = makeTempDir();
    const resume = vi.fn<(prompt: string) => Promise<SessionResult>>(async () => ({}));
    const runPostFlightGate = vi.fn<DirectRunnerDeps["runPostFlightGate"]>(async () => ({
      escalated: false,
      reason: null,
      riskFlags: [],
      shadowVote: "ship",
      shouldRunVerifier: false,
      layer: 2,
    }));
    const deps = makeRunnerDeps({
      startSession: vi.fn<DirectRunnerDeps["startSession"]>(async () => ({ resume })),
      runGate: vi
        .fn<DirectRunnerDeps["runGate"]>()
        .mockResolvedValueOnce("gate failed once")
        .mockResolvedValueOnce(null),
      runPostFlightGate,
    });

    await runDirectTicket({
      config: makeConfig(repoPath),
      ctx: makeContext(),
      ticket: makeTicket(),
      deps,
    });

    expect(runPostFlightGate).toHaveBeenCalledWith(
      expect.objectContaining({ deterministicGateRetries: 1 }),
    );
    expect(deps.finalize).toHaveBeenCalledTimes(1);
  });

  it("exhausts the shared maxRounds budget when the System 2 Verifier keeps rejecting", async () => {
    const repoPath = makeTempDir();
    const config = makeConfig(repoPath, { maxRounds: 2 });
    const resume = vi.fn<(prompt: string) => Promise<SessionResult>>();
    resume.mockImplementation(async () => ({ resume }));
    const runVerifier = vi.fn<DirectRunnerDeps["runVerifier"]>(async () => ({
      approved: false,
      summary: "still broken",
      issues: ["Still broken"],
    }));
    const deps = makeRunnerDeps({
      startSession: vi.fn<DirectRunnerDeps["startSession"]>(async () => ({ resume })),
      runPostFlightGate: vi.fn<DirectRunnerDeps["runPostFlightGate"]>(async () => layer1Decision),
      runVerifier,
    });
    const telemetry = captureTelemetry();

    await expect(
      runDirectTicket({
        config,
        ctx: makeContext(),
        ticket: makeTicket(),
        deps,
        onTelemetry: telemetry.onTelemetry,
      }),
    ).rejects.toThrow(/System 2 verification[\s\S]*within 2 round/i);

    expect(deps.startSession).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(deps.runGate).toHaveBeenCalledTimes(2);
    expect(runVerifier).toHaveBeenCalledTimes(2);
    expect(deps.finalize).not.toHaveBeenCalled();
    expect(telemetry.summaries[0]).toMatchObject({
      status: "failed",
      roundsExecuted: 2,
    });
  });
});
describe("default direct PostFlightGate diff inspection", () => {
  it("reads git diff stats and sensitive paths for Layer 1 escalation", async () => {
    const { repo, baseSha } = makeGitRepo();
    writeFileSync(path.join(repo, "src-auth.ts"), "export const auth = true;\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "touch auth");

    const decision = await runDirectPostFlightGate({
      repoPath: repo,
      baseSha,
      ticket: makeTicket(),
      deterministicGateRetries: 0,
      config: {
        escalateDiffLines: 150,
        escalateDiffFiles: 5,
        triageModel: null,
        triageShadow: false,
      },
      triageAdapter: null,
    });
    expect(decision.escalated).toBe(true);
    expect(decision.layer).toBe(1);
    expect(decision.reason).toContain("src-auth.ts");
    expect(decision.shouldRunVerifier).toBe(true);
  });
});
