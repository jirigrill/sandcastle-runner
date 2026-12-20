import fc from "fast-check";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CliConfig } from "../src/cli.js";
import { finalizeIntegrationBranch, type FinalizationDeps } from "../src/finalization.js";
import type { SpecContext, TicketNode } from "../src/github.js";
import type { TicketRunSummary } from "../src/run-summary.js";
import { PROMPTS_DIR } from "../src/sandbox.js";
import {
  SUBAGENTS_PROMPT_FILENAME,
  buildSubagentsPromptArgs,
  formatTopologicalTicketBlock,
  runSubagentsSpec,
  sortTicketsTopologically,
  type MaterializedSubagentDefinitions,
  type SubagentsRunResult,
  type SubagentsRunnerDeps,
} from "../src/subagents-runner.js";
import {
  finalizeSubagentsSpec,
  type DirectFinalizationState,
} from "../src/run-spec.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sandcastle-subagents-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeTicket(overrides: Partial<TicketNode> = {}): TicketNode {
  return {
    number: 100,
    title: "First ticket",
    body: "First ticket body",
    url: "https://github.com/example/repo/issues/100",
    state: "OPEN",
    blockedBy: [],
    ...overrides,
  };
}

function makeContext(overrides: Partial<SpecContext> = {}): SpecContext {
  const first = makeTicket();
  const second = makeTicket({
    number: 101,
    title: "Second ticket",
    body: "Second ticket body",
    url: "https://github.com/example/repo/issues/101",
    blockedBy: [100],
  });
  return {
    repoSlug: "example/repo",
    specNumber: 20,
    specTitle: "Adaptive execution modes",
    specBody: "Spec body",
    specUrl: "https://github.com/example/repo/issues/20",
    isStandalone: false,
    tickets: [first, second],
    ...overrides,
  };
}

function makeConfig(repoPath: string, overrides: Partial<CliConfig> = {}): CliConfig {
  return {
    repoPath,
    configPath: null,
    specNumber: 20,
    specFile: null,
    ticketNumber: undefined,
    mode: "subagents",
    baseBranch: "main",
    integrationBranch: "integration/spec-20",
    builderModel: "opencode-go/builder#high",
    orchestratorModel: "opencode-go/orchestrator#xhigh",
    triageModel: "opencode-go/claude-haiku-5-5",
    triageShadow: true,
    escalateDiffLines: 150,
    escalateDiffFiles: 5,
    verifierModels: ["opencode-go/v1#high", "opencode-go/v2#xhigh"],
    prModel: "opencode-go/pr",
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

function makeMaterialized(): { materialized: MaterializedSubagentDefinitions; cleanup: ReturnType<typeof vi.fn> } {
  const cleanup = vi.fn();
  return {
    materialized: { dir: "/tmp/subagent-defs-test", files: [], cleanup },
    cleanup,
  };
}

function makeRunnerDeps(overrides: Partial<SubagentsRunnerDeps> = {}) {
  const { materialized, cleanup } = makeMaterialized();
  const deps: SubagentsRunnerDeps = {
    prepareBranch: vi.fn<SubagentsRunnerDeps["prepareBranch"]>(async () => ({ baseSha: "base" })),
    materializeSubagents: vi.fn<SubagentsRunnerDeps["materializeSubagents"]>(() => materialized),
    startSession: vi.fn<SubagentsRunnerDeps["startSession"]>(async () => ({})),
    runGate: vi.fn<SubagentsRunnerDeps["runGate"]>(async () => null),
    finalize: vi.fn<SubagentsRunnerDeps["finalize"]>(async () => {}),
    ...overrides,
  };
  return { deps, cleanup, materialized };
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

describe("subagents Orchestrator prompt", () => {
  it("describes topological delegation, builder commits, verification, and verifier review", () => {
    const prompt = readFileSync(path.join(PROMPTS_DIR, SUBAGENTS_PROMPT_FILENAME), "utf8");
    for (const marker of [
      "{{TICKET_ORDER_BLOCK}}",
      "{{VERIFIER_NAMES}}",
      "{{SKILLS_DIR}}",
      "{{VERIFY_COMMAND}}",
      "{{INTEGRATION_BRANCH}}",
      "{{SPEC_NUMBER}}",
      "{{SPEC_TITLE}}",
      "{{SPEC_BODY}}",
    ]) {
      expect(prompt).toContain(marker);
    }
    expect(prompt).toContain("topological ticket order");
    expect(prompt).toContain("`builder`");
    expect(prompt).toContain("`{{VERIFIER_NAMES}}`");
    expect(prompt).toContain("commit clean checkpoints");
    expect(prompt).toContain("run `{{VERIFY_COMMAND}}`");
    expect(prompt).toContain("until every Verifier approves");
    expect(prompt).toContain("tdd/SKILL.md");
    expect(prompt).toContain("code-review/SKILL.md");
  });
});

describe("topological ticket ordering", () => {
  it("orders tickets by blockedBy dependencies with deterministic tie-breaking", () => {
    const tickets = [
      makeTicket({ number: 3, blockedBy: [2] }),
      makeTicket({ number: 1, blockedBy: [] }),
      makeTicket({ number: 2, blockedBy: [1] }),
      makeTicket({ number: 5, blockedBy: [] }),
      makeTicket({ number: 4, blockedBy: [1, 2] }),
    ];
    expect(sortTicketsTopologically(tickets).map((t) => t.number)).toEqual([1, 2, 3, 4, 5]);

    const block = formatTopologicalTicketBlock(tickets);
    expect(block.indexOf("#1")).toBeLessThan(block.indexOf("#2"));
    expect(block.indexOf("#2")).toBeLessThan(block.indexOf("#3"));
    expect(block.indexOf("#3")).toBeLessThan(block.indexOf("#4"));
    expect(block.indexOf("#4")).toBeLessThan(block.indexOf("#5"));
    expect(block).toContain("Ticket #1");
    expect(block).toContain("blockedBy: #2");
  });

  it("rejects dependency cycles", () => {
    const tickets = [
      makeTicket({ number: 1, blockedBy: [2] }),
      makeTicket({ number: 2, blockedBy: [1] }),
    ];
    expect(() => sortTicketsTopologically(tickets)).toThrow(/cycle/i);
  });

  it("builds prompt args with every placeholder referenced by the Orchestrator prompt", () => {
    const ctx = makeContext();
    const args = buildSubagentsPromptArgs(makeConfig("/tmp/repo"), ctx);
    const prompt = readFileSync(path.join(PROMPTS_DIR, SUBAGENTS_PROMPT_FILENAME), "utf8");
    for (const match of prompt.matchAll(/\{\{([A-Z_]+)\}\}/g)) {
      expect(args).toHaveProperty(match[1]!);
    }
    expect(args.VERIFIER_NAMES).toBe("verifier-1, verifier-2");
    expect(args.TICKET_ORDER_BLOCK?.indexOf("#100")).toBeLessThan(
      args.TICKET_ORDER_BLOCK?.indexOf("#101") ?? -1,
    );
  });
});

const topoDagArb = fc
  .integer({ min: 2, max: 10 })
  .chain((count) =>
    fc.tuple(
      fc.constant(count),
      fc.array(
        fc.tuple(
          fc.integer({ min: 1, max: count }),
          fc.integer({ min: 1, max: count }),
        ),
        { minLength: 0, maxLength: count * 2 },
      ),
      fc.array(fc.integer({ min: 1, max: count }), { minLength: 1, maxLength: count }),
    ),
  )
  .map(([count, rawEdges, extraBlockerTargets]) => {
    const deps = Array.from({ length: count }, () => new Set<number>());
    for (const [a, b] of rawEdges) {
      if (a !== b) {
        const hi = Math.max(a, b);
        const lo = Math.min(a, b);
        deps[hi - 1]!.add(lo);
      }
    }
    deps[count - 1]!.add(count - 1);
    extraBlockerTargets.forEach((target, idx) => {
      deps[target - 1]!.add(count + 2 + idx);
    });
    return deps.map((blockers, idx) =>
      makeTicket({
        number: idx + 1,
        title: `Ticket #${idx + 1}`,
        body: `Body ${idx + 1}`,
        url: `https://github.com/example/repo/issues/${idx + 1}`,
        blockedBy: [...blockers].sort((x, y) => x - y),
      }),
    );
  });

describe("topological ticket ordering properties", () => {
  it("returns a deterministic topological permutation for generated DAGs with out-of-graph blockers", () => {
    fc.assert(
      fc.property(topoDagArb, (tickets) => {
        const ordered = sortTicketsTopologically(tickets);
        expect(ordered).toHaveLength(tickets.length);
        expect(ordered.map((ticket) => ticket.number).sort((a, b) => a - b)).toEqual(
          tickets.map((ticket) => ticket.number),
        );

        const byNumber = new Map(tickets.map((ticket) => [ticket.number, ticket]));
        const position = new Map(ordered.map((ticket, idx) => [ticket.number, idx]));
        for (const ticket of tickets) {
          for (const blocker of ticket.blockedBy) {
            if (byNumber.has(blocker)) {
              expect(position.get(blocker)!).toBeLessThan(position.get(ticket.number)!);
            }
          }
        }

        const second = sortTicketsTopologically(tickets);
        expect(second.map((ticket) => ticket.number)).toEqual(
          ordered.map((ticket) => ticket.number),
        );

        const block = formatTopologicalTicketBlock(tickets);
        const headings = [...block.matchAll(/\*\*Ticket #(\d+)/g)].map((match) =>
          Number(match[1]),
        );
        expect(headings).toEqual(ordered.map((ticket) => ticket.number));
      }),
      { numRuns: 50 },
    );
  });

  it("rejects generated dependency cycles", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 8 }), (count) => {
        const tickets = Array.from({ length: count }, (_, idx) =>
          makeTicket({
            number: idx + 1,
            title: `Cycle ticket #${idx + 1}`,
            body: "cycle",
            url: `https://github.com/example/repo/issues/${idx + 1}`,
            blockedBy: [((idx + 1) % count) + 1],
          }),
        );
        expect(() => sortTicketsTopologically(tickets)).toThrow(/cycle/i);
      }),
    );
  });
});

describe("runSubagentsSpec", () => {
  it("runs one warm Orchestrator session on orchestratorModel with materialized subagents and completes all tickets", async () => {
    const repoPath = makeTempDir();
    const ctx = makeContext();
    const config = makeConfig(repoPath, {
      orchestratorModel: "opencode-go/custom-orchestrator#max",
      builderModel: "opencode-go/custom-builder#high",
      builderShellOnly: true,
      allowWeb: false,
      verifyCommand: "npm run check",
      integrationBranch: "integration/custom",
    });
    const { deps, cleanup, materialized } = makeRunnerDeps();
    const telemetry = captureTelemetry();

    await runSubagentsSpec({
      config,
      ctx,
      deps,
      onTelemetry: telemetry.onTelemetry,
    });

    expect(deps.prepareBranch).toHaveBeenCalledWith(repoPath, "integration/custom", "main", true);
    expect(deps.materializeSubagents).toHaveBeenCalledWith({
      builderModel: "opencode-go/custom-builder#high",
      builderShellOnly: true,
      allowWeb: false,
      verifierModels: config.verifierModels,
      skillsDir: config.skillsDir,
    });
    expect(deps.startSession).toHaveBeenCalledTimes(1);
    const session = vi.mocked(deps.startSession).mock.calls[0]![0];
    expect(session.name).toBe("spec-20-subagents-r1");
    expect(session.model).toBe("opencode-go/custom-orchestrator#max");
    expect(session.agentOptions).toEqual({ orchestrator: true, allowWeb: false });
    expect(session.skillsDir).toBe(config.skillsDir);
    expect(session.subagentsDir).toBe(materialized.dir);
    expect(session.maxIterations).toBe(config.builderMaxIterations);
    expect(session.idleTimeoutSeconds).toBe(config.verifierIdleTimeoutSeconds);
    expect(session.promptFile).toBe(path.join(PROMPTS_DIR, SUBAGENTS_PROMPT_FILENAME));
    expect(session.promptArgs.VERIFY_COMMAND).toBe("npm run check");
    expect(session.promptArgs.INTEGRATION_BRANCH).toBe("integration/custom");
    expect(session.promptArgs.TICKET_ORDER_BLOCK?.indexOf("#100")).toBeLessThan(
      session.promptArgs.TICKET_ORDER_BLOCK?.indexOf("#101") ?? -1,
    );
    expect(deps.runGate).toHaveBeenCalledWith({
      repoPath,
      branch: "integration/custom",
      baseSha: "base",
      verifyCommand: "npm run check",
    });
    expect(deps.finalize).toHaveBeenCalledWith({
      repoPath,
      integrationBranch: "integration/custom",
      spec: ctx,
      noPr: false,
      allComplete: true,
    });
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(telemetry.summaries).toHaveLength(2);
    expect(telemetry.summaries.every((summary) => summary.status === "completed")).toBe(true);
    expect(telemetry.summaries.map((summary) => summary.ticketNumber)).toEqual([100, 101]);
    expect(telemetry.summaries[0]).toMatchObject({
      roundsExecuted: 1,
      deterministicGateFailures: 0,
    });
  });

  it("warm-resumes the Orchestrator with bounded 8 KB feedback when DeterministicGate fails", async () => {
    const repoPath = makeTempDir();
    const config = makeConfig(repoPath);
    const finalResult: SubagentsRunResult = {};
    const resume = vi.fn<(prompt: string) => Promise<SubagentsRunResult>>(async () => finalResult);
    const { deps, cleanup } = makeRunnerDeps({
      startSession: vi.fn<SubagentsRunnerDeps["startSession"]>(async () => ({ resume })),
      runGate: vi
        .fn<SubagentsRunnerDeps["runGate"]>()
        .mockResolvedValueOnce(`HEAD_FAIL\n${"Z".repeat(20_000)}\nTAIL_FAIL`)
        .mockResolvedValueOnce(null),
    });
    const telemetry = captureTelemetry();

    await runSubagentsSpec({
      config,
      ctx: makeContext(),
      deps,
      onTelemetry: telemetry.onTelemetry,
    });

    expect(deps.startSession).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledTimes(1);
    const feedback = resume.mock.calls[0]![0];
    expect(feedback.length).toBeLessThanOrEqual(8000);
    expect(feedback).toContain("HEAD_FAIL");
    expect(feedback).toContain("TAIL_FAIL");
    expect(deps.runGate).toHaveBeenCalledTimes(2);
    expect(deps.finalize).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(telemetry.summaries[0]).toMatchObject({
      status: "completed",
      roundsExecuted: 2,
      deterministicGateFailures: 1,
    });
  });

  it("stops after maxRounds gate failures, cleans up temp definitions, and reports failed tickets", async () => {
    const repoPath = makeTempDir();
    const config = makeConfig(repoPath, { maxRounds: 2 });
    const resume = vi.fn<(prompt: string) => Promise<SubagentsRunResult>>();
    resume.mockImplementation(async () => ({ resume }));
    let gateCalls = 0;
    const { deps, cleanup } = makeRunnerDeps({
      startSession: vi.fn<SubagentsRunnerDeps["startSession"]>(async () => ({ resume })),
      runGate: vi.fn<SubagentsRunnerDeps["runGate"]>(async () => {
        gateCalls++;
        return `gate failure ${gateCalls}`;
      }),
    });
    const telemetry = captureTelemetry();

    await expect(
      runSubagentsSpec({
        config,
        ctx: makeContext(),
        deps,
        onTelemetry: telemetry.onTelemetry,
      }),
    ).rejects.toThrow(/within 2 round/);

    expect(deps.startSession).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(gateCalls).toBe(2);
    expect(deps.finalize).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(telemetry.summaries.every((summary) => summary.status === "failed")).toBe(true);
    expect(telemetry.summaries[0]).toMatchObject({
      roundsExecuted: 2,
      deterministicGateFailures: 2,
    });
  });

  it("cleans up temp definitions even when the Orchestrator session fails", async () => {
    const repoPath = makeTempDir();
    const { deps, cleanup } = makeRunnerDeps({
      startSession: vi.fn<SubagentsRunnerDeps["startSession"]>(async () => {
        throw new Error("session crashed");
      }),
    });

    await expect(
      runSubagentsSpec({ config: makeConfig(repoPath), ctx: makeContext(), deps }),
    ).rejects.toThrow(/session crashed/);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("narrows the prompt, telemetry, and finalize request to --ticket on a multi-ticket Spec", async () => {
    const repoPath = makeTempDir();
    const ctx = makeContext();
    const selectedTicket = ctx.tickets[1]!;
    const config = makeConfig(repoPath, { ticketNumber: selectedTicket.number });
    const { deps } = makeRunnerDeps();
    const telemetry = captureTelemetry();

    await runSubagentsSpec({
      config,
      ctx,
      deps,
      onTelemetry: telemetry.onTelemetry,
    });

    const session = vi.mocked(deps.startSession).mock.calls[0]![0];
    expect(session.promptArgs.TICKET_ORDER_BLOCK).toContain("Ticket #101");
    expect(session.promptArgs.TICKET_ORDER_BLOCK).not.toContain("Ticket #100");
    expect(telemetry.summaries.map((summary) => summary.ticketNumber)).toEqual([101]);
    expect(deps.finalize).toHaveBeenCalledWith({
      repoPath,
      integrationBranch: config.integrationBranch,
      spec: { ...ctx, tickets: [selectedTicket] },
      noPr: false,
      allComplete: false,
    });
  });

  it("passes --fresh (resumeTicket=false) through to branch preparation", async () => {
    const repoPath = makeTempDir();
    const config = makeConfig(repoPath, { resumeTicket: false });
    const { deps } = makeRunnerDeps();

    await runSubagentsSpec({ config, ctx: makeContext(), deps });

    expect(deps.prepareBranch).toHaveBeenCalledWith(
      repoPath,
      config.integrationBranch,
      config.baseBranch,
      false,
    );
  });
});

function makeFinalizationIo() {
  return {
    ensureDraftPr: vi.fn(async () => "https://github.com/example/repo/pull/20"),
    generateAndApplyPrBody: vi.fn(async () => {}),
    runHostFinalVerification: vi.fn(async () => ({
      passed: true,
      summary: "verify passed",
    })),
    markPrReady: vi.fn(async () => {}),
    mustExec: vi.fn(async () => ""),
  };
}

describe("finalizeSubagentsSpec", () => {
  const prUrl = "https://github.com/example/repo/pull/20";

  it("runs draft PR finalization for all tickets while skipping finalIntegrationReview", async () => {
    const repoPath = makeTempDir();
    const ctx = makeContext();
    const config = makeConfig(repoPath);
    const io = makeFinalizationIo();
    const state: DirectFinalizationState = {
      applicable: false,
      rounds: 0,
      approved: false,
      verificationPassed: null,
    };

    await finalizeSubagentsSpec({
      request: {
        repoPath,
        integrationBranch: config.integrationBranch,
        spec: ctx,
        noPr: false,
        allComplete: true,
      },
      config,
      finalIntegrationState: state,
      deps: io,
    });

    expect(io.ensureDraftPr).toHaveBeenCalledWith(
      repoPath,
      ctx,
      config.integrationBranch,
      [100, 101],
      true,
    );
    expect(io.runHostFinalVerification).toHaveBeenCalledWith(repoPath, 20, "pnpm verify");
    expect(io.generateAndApplyPrBody).toHaveBeenCalled();
    expect(io.markPrReady).toHaveBeenCalledWith(repoPath, ctx.repoSlug, prUrl);
    expect(state).toEqual({
      applicable: true,
      rounds: 0,
      approved: true,
      verificationPassed: true,
    });
  });

  it("skips PR creation with --no-pr while still running final verification", async () => {
    const repoPath = makeTempDir();
    const ctx = makeContext();
    const config = makeConfig(repoPath, { noPr: true });
    const io = makeFinalizationIo();

    await finalizeSubagentsSpec({
      request: {
        repoPath,
        integrationBranch: config.integrationBranch,
        spec: ctx,
        noPr: true,
        allComplete: true,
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

    expect(io.runHostFinalVerification).toHaveBeenCalledTimes(1);
    expect(io.ensureDraftPr).not.toHaveBeenCalled();
    expect(io.generateAndApplyPrBody).not.toHaveBeenCalled();
    expect(io.markPrReady).not.toHaveBeenCalled();
  });

  it("force-pushes before creating the draft PR for a --fresh subagents run", async () => {
    const repoPath = makeTempDir();
    const ctx = makeContext();
    const config = makeConfig(repoPath, { resumeTicket: false });
    const baseIo = makeFinalizationIo();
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

    await finalizeSubagentsSpec({
      request: {
        repoPath,
        integrationBranch: config.integrationBranch,
        spec: ctx,
        noPr: false,
        allComplete: true,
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
    expect(
      calls.indexOf(`mustExec:push --force-with-lease origin ${config.integrationBranch}`),
    ).toBeLessThan(calls.indexOf("ensureDraftPr"));
  });

  it("keeps the draft PR as draft and closes only the selected ticket when allComplete is false", async () => {
    const repoPath = makeTempDir();
    const ctx = makeContext();
    const selectedTicket = ctx.tickets[1]!;
    const selectedSpec = { ...ctx, tickets: [selectedTicket] };
    const config = makeConfig(repoPath);
    const io = makeFinalizationIo();

    await finalizeSubagentsSpec({
      request: {
        repoPath,
        integrationBranch: config.integrationBranch,
        spec: selectedSpec,
        noPr: false,
        allComplete: false,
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
      selectedSpec,
      config.integrationBranch,
      [101],
      false,
    );
    expect(io.generateAndApplyPrBody).toHaveBeenCalledWith(
      repoPath,
      config.prModel,
      config.integrationBranch,
      selectedSpec,
      prUrl,
      [101],
      false,
      "verify passed",
      config.skillsDir,
      config.verifyCommand,
      config.allowWeb,
    );
    expect(io.markPrReady).not.toHaveBeenCalled();
  });

  it("uses finalizeIntegrationBranch without invoking the final review callbacks", async () => {
    const deps: FinalizationDeps = {
      runFinalReview: vi.fn(async () => {
        throw new Error("must not run final review");
      }),
      runFinalFix: vi.fn(async () => {}),
      getWorkingTreeStatus: vi.fn(async () => ""),
      runFinalVerification: vi.fn(async () => ({ passed: true, summary: "ok" })),
      syncAndPushDraftPr: vi.fn(async () => null),
      updatePrBodyWithEvidence: vi.fn(async () => {}),
      markPrReady: vi.fn(async () => {}),
    };
    const result = await finalizeIntegrationBranch({
      isStandalone: true,
      noPr: true,
      deps,
    });
    expect(result.approved).toBe(true);
    expect(deps.runFinalReview).not.toHaveBeenCalled();
  });
});
