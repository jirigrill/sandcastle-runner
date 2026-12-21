import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { CliConfig } from "../src/cli.js";
import { type PipelineDeps, runPipeline } from "../src/pipeline.js";
import type { AgentRunner, BuilderSession, ReviewResult } from "../src/runner.js";
import { acquireCaffeinate, runSpecCli } from "../src/run-spec.js";
import { RUN_SUMMARY_FILENAME, SANDCASTLE_LOGS_SUBDIR, writeRunSummary } from "../src/run-summary.js";
import type { SpecContext, TicketNode } from "../src/spec.js";

function makeConfig(overrides: Partial<CliConfig> = {}): CliConfig {
  return {
    repoPath: "/tmp/test-repo",
    configPath: null,
    specNumber: 30,
    specFile: null,
    ticketNumber: undefined,
    baseBranch: "main",
    integrationBranch: "integration/spec-30",
    builderModel: "opencode-go/deepseek-v4.1-flash#high",
    verifierModel: "opencode-go/qwen3.8-flash#xhigh",
    verifierMode: "auto",
    verifyCommand: "pnpm verify",
    maxVerifyRounds: 3,
    maxGateRetries: 3,
    idleTimeoutSeconds: 1200,
    allowWeb: true,
    builderShellOnly: true,
    skillsDir: "/tmp/skills",
    noPr: false,
    dryRun: false,
    fresh: false,
    ...overrides,
  };
}

function makeTicket(number: number, overrides: Partial<TicketNode> = {}): TicketNode {
  return {
    number,
    title: `Ticket #${number}`,
    body: `Implement ticket #${number}`,
    url: `https://github.com/o/r/issues/${number}`,
    state: "OPEN",
    blockedBy: [],
    ...overrides,
  };
}

function makeSpec(tickets: readonly TicketNode[], overrides: Partial<SpecContext> = {}): SpecContext {
  return {
    repoSlug: "o/r",
    specNumber: 30,
    specTitle: "Spec #30",
    specBody: "Spec body",
    specUrl: "https://github.com/o/r/issues/30",
    isStandalone: tickets.length === 1 && tickets[0]?.number === 30,
    tickets,
    ...overrides,
  };
}

function makeHarness(overrides: Partial<PipelineDeps> = {}) {
  const events: string[] = [];
  const ghCalls: string[][] = [];
  const session: BuilderSession = { resume: vi.fn(async () => session) };
  let shaCounter = 1;

  const runner: AgentRunner = {
    startBuilder: vi.fn(async (name: string) => {
      events.push(`startBuilder:${name}`);
      return session;
    }),
    resumeBuilder: vi.fn(async (_s: BuilderSession, prompt: string) => {
      events.push(`resumeBuilder:${prompt.slice(0, 40).replace(/\s+/g, " ")}`);
      return session;
    }),
    runVerifier: vi.fn(async (name: string): Promise<ReviewResult> => {
      events.push(`runVerifier:${name}`);
      return { approved: true, summary: "LGTM", issues: [] };
    }),
    runPrBody: vi.fn(async (name: string) => {
      events.push(`runPrBody:${name}`);
      return "## Summary\nAll good.";
    }),
  };

  const deps: PipelineDeps = {
    runner,
    prepareBranch: vi.fn(async (_repo, branch) => ({ branch, baseSha: "base000", headSha: "base000" })),
    detectCompletedTickets: vi.fn(async () => new Set<number>()),
    getHeadSha: vi.fn(async () => `sha-${shaCounter++}`),
    runGate: vi.fn(async () => null),
    execShell: vi.fn(async (cmd: string) => {
      events.push(`execShell:${cmd}`);
      return { stdout: "ok", stderr: "", exitCode: 0 };
    }),
    execCmd: vi.fn(async (cmd: string, args: readonly string[]) => {
      if (cmd === "gh") ghCalls.push([...args]);
      if (cmd === "gh" && args[0] === "pr" && args[1] === "view") {
        return { stdout: "", stderr: "no pull requests found", exitCode: 1 };
      }
      if (cmd === "gh" && args[0] === "pr" && args[1] === "create") {
        return { stdout: "https://github.com/o/r/pull/99\n", stderr: "", exitCode: 0 };
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    }),
    hasE2eScript: vi.fn(() => false),
    pushBranch: vi.fn(async (_repo, branch, force) => {
      events.push(`pushBranch:${branch}:force=${String(force)}`);
    }),
    getDiffStat: vi.fn(async () => " 2 files changed, 20 insertions(+)"),
    getCommitsOnBranch: vi.fn(async () => "abc1234 feat: implement (#31)"),
    log: () => {},
    ...overrides,
  };

  return { deps, events, ghCalls, runner };
}

describe("runPipeline", () => {
  it("runs 1-ticket Spec end-to-end with real prompt templates, e2e script, and marks PR ready", async () => {
    const { deps, events, ghCalls } = makeHarness({ hasE2eScript: () => true });
    const summary = await runPipeline(makeConfig(), makeSpec([makeTicket(30)]), deps);

    expect(summary.status).toBe("success");
    expect(summary.prUrl).toBe("https://github.com/o/r/pull/99");
    expect(summary.config.verifierMode).toBe("auto");
    expect(summary.verifyPhase).toEqual({
      rounds: 1,
      approved: true,
      blockingIssuesRemaining: 0,
      mode: "single",
      lenses: [{ name: "single", approved: true, blockingIssuesCount: 0 }],
    });
    expect(summary.tickets).toHaveLength(1);
    expect(summary.tickets[0]?.status).toBe("completed");
    expect(events).toContain("startBuilder:build-30");
    expect(events).toContain("runVerifier:verify-round-1");
    expect(events).toContain("execShell:pnpm verify");
    expect(events).toContain("execShell:pnpm test:e2e");
    expect(events).toContain("pushBranch:integration/spec-30:force=false");
    expect(ghCalls.some((a) => a[0] === "pr" && a[1] === "ready")).toBe(true);
  });

  it("runs multi-ticket Spec in topological order with warm resume across tickets", async () => {
    const { deps, runner } = makeHarness();
    const spec = makeSpec([makeTicket(31), makeTicket(32, { blockedBy: [31] }), makeTicket(33, { blockedBy: [32] })]);
    const summary = await runPipeline(makeConfig({ noPr: true }), spec, deps);

    expect(summary.status).toBe("success");
    expect(runner.startBuilder).toHaveBeenCalledTimes(1);
    expect(runner.startBuilder).toHaveBeenCalledWith("build-31", expect.stringContaining("#31"));
    expect(runner.resumeBuilder).toHaveBeenCalledTimes(2);
    expect(summary.tickets.map((t) => [t.ticketNumber, t.status])).toEqual([
      [31, "completed"],
      [32, "completed"],
      [33, "completed"],
    ]);
  });

  it("skips CLOSED and already-committed tickets without invoking Builder", async () => {
    const { deps, runner } = makeHarness({
      detectCompletedTickets: vi.fn(async () => new Set([31])),
    });
    const spec = makeSpec([
      makeTicket(31),
      makeTicket(32, { state: "CLOSED" }),
      makeTicket(33),
    ]);
    const summary = await runPipeline(makeConfig({ noPr: true }), spec, deps);

    expect(summary.status).toBe("success");
    expect(runner.startBuilder).toHaveBeenCalledTimes(1);
    expect(runner.startBuilder).toHaveBeenCalledWith("build-33", expect.stringContaining("#33"));
    expect(summary.tickets.map((t) => [t.ticketNumber, t.status])).toEqual([
      [31, "skipped"],
      [32, "skipped"],
      [33, "completed"],
    ]);
  });

  it("warm-resumes Builder on DeterministicGate failures up to maxGateRetries", async () => {
    let gateAttempt = 0;
    const { deps, runner } = makeHarness({
      runGate: vi.fn(async () => {
        gateAttempt++;
        return gateAttempt <= 2 ? `Gate error attempt ${gateAttempt}` : null;
      }),
    });
    const summary = await runPipeline(makeConfig({ noPr: true, maxGateRetries: 3 }), makeSpec([makeTicket(31)]), deps);

    expect(summary.status).toBe("success");
    expect(runner.startBuilder).toHaveBeenCalledTimes(1);
    expect(runner.resumeBuilder).toHaveBeenCalledTimes(2);
    expect(summary.tickets[0]?.gateRetries).toBe(2);
  });

  it("runs verify -> fix -> mandatory re-verify loop until approved with 0 issues", async () => {
    let verifyRound = 0;
    const { deps, runner } = makeHarness();
    vi.mocked(runner.runVerifier).mockImplementation(async () => {
      verifyRound++;
      if (verifyRound === 1) {
        return { approved: false, summary: "Found 1 bug", issues: ["src/a.ts:10 missing check"] };
      }
      return { approved: true, summary: "Clean", issues: [] };
    });

    const summary = await runPipeline(makeConfig({ noPr: true }), makeSpec([makeTicket(31)]), deps);

    expect(summary.status).toBe("success");
    expect(runner.runVerifier).toHaveBeenCalledTimes(2);
    expect(runner.resumeBuilder).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runner.resumeBuilder).mock.calls[0]?.[1]).toContain("src/a.ts:10 missing check");
    expect(summary.verifyPhase).toEqual({
      rounds: 2,
      approved: true,
      blockingIssuesRemaining: 0,
      mode: "single",
      lenses: [{ name: "single", approved: true, blockingIssuesCount: 0 }],
    });
  });

  it("fails on exhausted verify rounds and writes failed run-summary.json", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "sc-pipeline-"));
    try {
      const { deps, runner, ghCalls } = makeHarness();
      vi.mocked(runner.runVerifier).mockResolvedValue({
        approved: false,
        summary: "Still broken",
        issues: ["src/a.ts:5 bug 1", "src/b.ts:9 bug 2"],
      });

      const summary = await runPipeline(
        makeConfig({ repoPath: tmp, maxVerifyRounds: 2 }),
        makeSpec([makeTicket(31)]),
        deps,
      );
      const outPath = writeRunSummary(tmp, summary);

      expect(summary.status).toBe("failed");
      expect(summary.error).toContain("exhausted");
      expect(summary.verifyPhase).toEqual({
        rounds: 2,
        approved: false,
        blockingIssuesRemaining: 2,
        mode: "single",
        lenses: [{ name: "single", approved: false, blockingIssuesCount: 2 }],
      });
      expect(ghCalls).toHaveLength(0);
      expect(outPath).toBe(path.join(tmp, SANDCASTLE_LOGS_SUBDIR, RUN_SUMMARY_FILENAME));
      const disk = JSON.parse(readFileSync(outPath, "utf8"));
      expect(disk.status).toBe("failed");
      expect(disk.verifyPhase.blockingIssuesRemaining).toBe(2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces --spec-file zero-gh guarantee and skips PR push", async () => {
    const { deps, ghCalls, runner } = makeHarness();
    const summary = await runPipeline(
      makeConfig({ specFile: "/tmp/local-spec.json", noPr: true }),
      makeSpec([makeTicket(1)], { repoSlug: "local/offline", specUrl: "" }),
      deps,
    );

    expect(summary.status).toBe("success");
    expect(summary.prUrl).toBeNull();
    expect(ghCalls).toHaveLength(0);
    expect(deps.pushBranch).not.toHaveBeenCalled();
    expect(runner.runPrBody).not.toHaveBeenCalled();
  });

  it("keeps PR Draft when --ticket filters a multi-ticket Spec, scopes Verify prompt, and force-pushes on --fresh", async () => {
    const { deps, ghCalls, events, runner } = makeHarness();
    const spec = makeSpec([makeTicket(31), makeTicket(32)]);
    const summary = await runPipeline(makeConfig({ ticketNumber: 31, fresh: true }), spec, deps);

    expect(summary.status).toBe("success");
    expect(events).toContain("pushBranch:integration/spec-30:force=true");
    expect(ghCalls.some((a) => a[0] === "pr" && a[1] === "create")).toBe(true);
    expect(ghCalls.some((a) => a[0] === "pr" && a[1] === "ready")).toBe(false);
    const verifyPrompt = vi.mocked(runner.runVerifier).mock.calls[0]?.[1] ?? "";
    expect(verifyPrompt).toContain("Ticket #31");
    expect(verifyPrompt).not.toContain("Ticket #32");
  });

  it("marks PR ready when --ticket targets the only ticket of a 1-ticket non-standalone Spec", async () => {
    const { deps, ghCalls } = makeHarness();
    const spec = makeSpec([makeTicket(31)], { isStandalone: false });
    const summary = await runPipeline(makeConfig({ ticketNumber: 31 }), spec, deps);

    expect(summary.status).toBe("success");
    expect(ghCalls.some((a) => a[0] === "pr" && a[1] === "ready")).toBe(true);
    const editCall = ghCalls.find((a) => a[0] === "pr" && a[1] === "edit");
    const bodyArg = editCall?.[editCall.indexOf("--body") + 1] ?? "";
    expect(bodyArg).toContain("Closes #30");
    expect(bodyArg).toContain("Closes #31");
  });

  it("includes both already-committed and newly-completed tickets in Closes footer on resumed runs", async () => {
    const { deps, ghCalls } = makeHarness({
      detectCompletedTickets: vi.fn(async () => new Set([31])),
    });
    const spec = makeSpec([
      makeTicket(31),
      makeTicket(32, { state: "CLOSED" }),
      makeTicket(33),
    ]);
    const summary = await runPipeline(makeConfig(), spec, deps);

    expect(summary.status).toBe("success");
    const editCall = ghCalls.find((a) => a[0] === "pr" && a[1] === "edit");
    const bodyArg = editCall?.[editCall.indexOf("--body") + 1] ?? "";
    expect(bodyArg).toContain("Closes #30");
    expect(bodyArg).toContain("Closes #31");
    expect(bodyArg).not.toContain("Closes #32");
    expect(bodyArg).toContain("Closes #33");
  });

  it("handles malformed package.json gracefully in defaultHasE2eScript", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "sc-bad-pkg-"));
    try {
      writeFileSync(path.join(tmp, "package.json"), "{not-valid-json", "utf8");
      const { deps, events } = makeHarness();
      const { hasE2eScript: _omit, ...depsWithoutE2e } = deps;
      const summary = await runPipeline(makeConfig({ repoPath: tmp, noPr: true }), makeSpec([makeTicket(31)]), depsWithoutE2e);

      expect(summary.status).toBe("success");
      expect(events).not.toContain("execShell:pnpm test:e2e");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("fails ticket and run when maxGateRetries is exhausted", async () => {
    const { deps } = makeHarness({ runGate: vi.fn(async () => "typecheck failed") });
    const summary = await runPipeline(makeConfig({ noPr: true, maxGateRetries: 1 }), makeSpec([makeTicket(31)]), deps);

    expect(summary.status).toBe("failed");
    expect(summary.error).toContain("exhausted 1 gate retries");
    expect(summary.tickets[0]?.status).toBe("failed");
    expect(summary.tickets[0]?.gateRetries).toBe(1);
  });
});

describe("runSpecCli", () => {
  it("supports --dry-run without running pipeline or writing run-summary.json", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "sc-cli-dry-"));
    try {
      const specFile = path.join(tmp, "spec.json");
      writeFileSync(
        specFile,
        JSON.stringify({ specNumber: 7, specTitle: "Offline Spec", specBody: "Body", tickets: [] }),
        "utf8",
      );
      const runPipelineFn = vi.fn();
      const writeSummaryFn = vi.fn();
      const logs: string[] = [];

      const code = await runSpecCli(["--repo", tmp, "--spec-file", specFile, "--dry-run"], {
        runPipelineFn,
        writeSummaryFn,
        log: (m) => logs.push(m),
      });

      expect(code).toBe(0);
      expect(runPipelineFn).not.toHaveBeenCalled();
      expect(writeSummaryFn).not.toHaveBeenCalled();
      expect(logs.join("\n")).toContain("[dry-run] Spec #7");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("always writes run-summary.json on both success and failure", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "sc-cli-run-"));
    try {
      const specFile = path.join(tmp, "spec.json");
      writeFileSync(
        specFile,
        JSON.stringify({ specNumber: 8, specTitle: "Offline Spec", specBody: "Body", tickets: [] }),
        "utf8",
      );
      const { deps, runner } = makeHarness();
      vi.mocked(runner.runVerifier).mockResolvedValue({ approved: false, summary: "No", issues: ["bug"] });
      const release = vi.fn();
      const acquireWakeLock = vi.fn(() => release);

      const failCode = await runSpecCli(["--repo", tmp, "--spec-file", specFile], {
        runPipelineFn: (cfg, spec) => runPipeline(cfg, spec, deps),
        acquireWakeLock,
        log: () => {},
      });
      expect(failCode).toBe(1);
      expect(acquireWakeLock).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
      const disk = JSON.parse(readFileSync(path.join(tmp, SANDCASTLE_LOGS_SUBDIR, RUN_SUMMARY_FILENAME), "utf8"));
      expect(disk.status).toBe("failed");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("acquireCaffeinate spawns caffeinate -i -w <pid> on darwin and skips non-darwin", () => {
    const fakeChild = { killed: false, on: vi.fn(), unref: vi.fn(), kill: vi.fn() };
    const spawnFn = vi.fn(() => fakeChild) as unknown as Parameters<typeof acquireCaffeinate>[2];

    const noop = acquireCaffeinate("linux", 1234, spawnFn);
    noop();
    expect(spawnFn).not.toHaveBeenCalled();

    const release = acquireCaffeinate("darwin", 4321, spawnFn);
    expect(spawnFn).toHaveBeenCalledWith("caffeinate", ["-i", "-w", "4321"], { stdio: "ignore" });
    expect(fakeChild.unref).toHaveBeenCalledTimes(1);
    release();
    expect(fakeChild.kill).toHaveBeenCalledTimes(1);
  });
});
