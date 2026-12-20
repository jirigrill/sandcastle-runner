import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  RUN_SUMMARY_FILENAME,
  buildRunSummary,
  formatRunSummary,
  writeRunSummary,
  type BuildRunSummaryParams,
} from "../src/run-summary.js";

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "sandcastle-run-summary-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeParams(overrides: Partial<BuildRunSummaryParams> = {}): BuildRunSummaryParams {
  return {
    spec: {
      number: 16,
      title: "Offline specs and telemetry",
      url: "https://github.com/example/repo/issues/16",
      repoSlug: "example/repo",
      isStandalone: false,
    },
    config: {
      builderModel: "opencode-go/deepseek-v4.1-flash#high",
      verifierModels: ["opencode-go/hy4-flash#high", "opencode-go/qwen3.8-flash#xhigh"],
      verifyCommand: "npm test",
      allowWeb: false,
      concurrency: 2,
      maxRounds: 4,
    },
    executionMode: "worktrees",
    modeReason: "configured mode: worktrees",
    status: "success",
    durationMs: 12345,
    tickets: [
      {
        ticketNumber: 18,
        title: "Second",
        status: "merged",
        durationMs: 3000,
        roundsExecuted: 2,
        deterministicGateFailures: 1,
        consensusReview: {
          phase1Approvals: 0,
          phase2Debates: 1,
          phase3Syntheses: 1,
        },
      },
      {
        ticketNumber: 17,
        title: "First",
        status: "skipped",
        durationMs: 0,
        roundsExecuted: 0,
        deterministicGateFailures: 0,
        consensusReview: {
          phase1Approvals: 0,
          phase2Debates: 0,
          phase3Syntheses: 0,
        },
      },
    ],
    finalIntegrationReview: {
      rounds: 2,
      approved: false,
      verificationPassed: true,
    },
    ...overrides,
  };
}

describe("run summary", () => {
  it("builds a self-describing summary with config snapshot and sorted tickets", () => {
    const summary = buildRunSummary(makeParams());

    expect(summary).toEqual({
      spec: {
        number: 16,
        title: "Offline specs and telemetry",
        url: "https://github.com/example/repo/issues/16",
        repoSlug: "example/repo",
        isStandalone: false,
      },
      config: {
        builderModel: "opencode-go/deepseek-v4.1-flash#high",
        verifierModels: ["opencode-go/hy4-flash#high", "opencode-go/qwen3.8-flash#xhigh"],
        verifyCommand: "npm test",
        allowWeb: false,
        concurrency: 2,
        maxRounds: 4,
      },
      executionMode: "worktrees",
      modeReason: "configured mode: worktrees",
      status: "success",
      durationMs: 12345,
      tickets: [
        {
          ticketNumber: 17,
          title: "First",
          status: "skipped",
          durationMs: 0,
          roundsExecuted: 0,
          deterministicGateFailures: 0,
          consensusReview: {
            phase1Approvals: 0,
            phase2Debates: 0,
            phase3Syntheses: 0,
          },
        },
        {
          ticketNumber: 18,
          title: "Second",
          status: "merged",
          durationMs: 3000,
          roundsExecuted: 2,
          deterministicGateFailures: 1,
          consensusReview: {
            phase1Approvals: 0,
            phase2Debates: 1,
            phase3Syntheses: 1,
          },
        },
      ],
      finalIntegrationReview: {
        rounds: 2,
        approved: false,
        verificationPassed: true,
      },
    });
  });

  it("defaults finalIntegrationReview to null and records failed status", () => {
    const summary = buildRunSummary(
      makeParams({ status: "failed", finalIntegrationReview: undefined }),
    );
    expect(summary.status).toBe("failed");
    expect(summary.finalIntegrationReview).toBeNull();
    expect(summary.postFlightGate).toBeUndefined();
  });

  it("records direct execution mode, completed ticket status, and optional post-flight gate outcome", () => {
    const riskFlags = ["schema-change"];
    const summary = buildRunSummary(
      makeParams({
        executionMode: "direct",
        modeReason: "single-ticket task routed to direct",
        tickets: [
          {
            ticketNumber: 22,
            title: "Direct mode",
            status: "completed",
            durationMs: 5000,
            roundsExecuted: 2,
            deterministicGateFailures: 1,
            consensusReview: {
              phase1Approvals: 0,
              phase2Debates: 0,
              phase3Syntheses: 0,
            },
          },
        ],
        postFlightGate: {
          escalated: false,
          reason: null,
          riskFlags,
          shadowVote: "ship",
          verifierApproved: true,
        },
      }),
    );

    expect(summary.executionMode).toBe("direct");
    expect(summary.modeReason).toBe("single-ticket task routed to direct");
    expect(summary.tickets[0]?.status).toBe("completed");
    expect(summary.postFlightGate).toEqual({
      escalated: false,
      reason: null,
      riskFlags: ["schema-change"],
      shadowVote: "ship",
      verifierApproved: true,
    });
    expect(summary.postFlightGate?.riskFlags).not.toBe(riskFlags);
  });

  it("records subagents execution mode with completed ticket statuses", () => {
    const summary = buildRunSummary(
      makeParams({
        executionMode: "subagents",
        modeReason: "configured mode: subagents",
        tickets: [
          {
            ticketNumber: 23,
            title: "Subagents mode",
            status: "completed",
            durationMs: 9000,
            roundsExecuted: 2,
            deterministicGateFailures: 1,
            consensusReview: {
              phase1Approvals: 0,
              phase2Debates: 0,
              phase3Syntheses: 0,
            },
          },
        ],
      }),
    );

    expect(summary.executionMode).toBe("subagents");
    expect(summary.modeReason).toBe("configured mode: subagents");
    expect(summary.tickets[0]?.status).toBe("completed");
  });

  it("formats run-summary.json as formatted JSON and persists it under .sandcastle/logs", () => {
    const repoPath = makeTempRepo();
    const summary = buildRunSummary(makeParams());

    const formatted = formatRunSummary(summary);
    expect(formatted.endsWith("\n")).toBe(true);
    expect(formatted).toContain('\n  "config": {');
    expect(JSON.parse(formatted)).toEqual(summary);

    const writtenPath = writeRunSummary(repoPath, summary);
    expect(writtenPath).toBe(path.join(repoPath, ".sandcastle", "logs", RUN_SUMMARY_FILENAME));
    expect(RUN_SUMMARY_FILENAME).toBe("run-summary.json");
    expect(existsSync(writtenPath)).toBe(true);
    expect(JSON.parse(readFileSync(writtenPath, "utf8"))).toEqual(summary);
  });
});
