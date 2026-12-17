import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MAX_FINAL_REVIEW_ROUNDS,
  finalizeIntegrationBranch,
  type FinalizationDeps,
} from "../src/finalization.js";
import type { ReviewResult } from "../src/verifier.js";

function makeDeps(overrides: Partial<FinalizationDeps> = {}): FinalizationDeps {
  return {
    runFinalReview: vi.fn<FinalizationDeps["runFinalReview"]>(async () => ({
      approved: true,
      summary: "Looks good",
      issues: [],
    })),
    runFinalFix: vi.fn<FinalizationDeps["runFinalFix"]>(async () => {}),
    getWorkingTreeStatus: vi.fn<FinalizationDeps["getWorkingTreeStatus"]>(async () => ""),
    runFinalVerification: vi.fn<FinalizationDeps["runFinalVerification"]>(async () => ({
      passed: true,
      summary: "### `pnpm verify`\n- Exit code: 0 (PASS)",
    })),
    syncAndPushDraftPr: vi.fn<FinalizationDeps["syncAndPushDraftPr"]>(
      async () => "https://github.com/example/repo/pull/42",
    ),
    updatePrBodyWithEvidence: vi.fn<FinalizationDeps["updatePrBodyWithEvidence"]>(async () => {}),
    markPrReady: vi.fn<FinalizationDeps["markPrReady"]>(async () => {}),
    log: () => {},
    ...overrides,
  };
}

describe("finalizeIntegrationBranch", () => {
  it("defaults to 2 max final review rounds", () => {
    expect(DEFAULT_MAX_FINAL_REVIEW_ROUNDS).toBe(2);
  });

  it("Round-1 approval skips final-fix and marks the PR Ready for Review", async () => {
    const deps = makeDeps();

    const result = await finalizeIntegrationBranch({
      isStandalone: false,
      noPr: false,
      deps,
    });

    expect(result).toEqual({
      approved: true,
      prReady: true,
      prUrl: "https://github.com/example/repo/pull/42",
      roundsRun: 1,
      remainingIssues: [],
      verificationSummary: "### `pnpm verify`\n- Exit code: 0 (PASS)",
    });
    expect(deps.runFinalReview).toHaveBeenCalledTimes(1);
    expect(deps.runFinalReview).toHaveBeenCalledWith(1);
    expect(deps.runFinalFix).not.toHaveBeenCalled();
    expect(deps.getWorkingTreeStatus).not.toHaveBeenCalled();
    expect(deps.runFinalVerification).toHaveBeenCalledTimes(1);
    expect(deps.updatePrBodyWithEvidence).toHaveBeenCalledWith(
      "https://github.com/example/repo/pull/42",
      "### `pnpm verify`\n- Exit code: 0 (PASS)",
    );
    expect(deps.markPrReady).toHaveBeenCalledWith("https://github.com/example/repo/pull/42");
  });

  it("Round-1 rejection runs final-fix, checks clean tree, re-reviews in Round 2, and marks PR Ready on approval", async () => {
    const verdicts: ReviewResult[] = [
      { approved: false, summary: "Missing edge-case check", issues: ["Handle empty list"] },
      { approved: true, summary: "Fixed cleanly", issues: [] },
    ];
    let idx = 0;
    const deps = makeDeps({
      runFinalReview: vi.fn(async () => verdicts[idx++]!),
    });

    const result = await finalizeIntegrationBranch({
      isStandalone: false,
      noPr: false,
      deps,
    });

    expect(result.approved).toBe(true);
    expect(result.prReady).toBe(true);
    expect(result.roundsRun).toBe(2);
    expect(result.remainingIssues).toEqual([]);
    expect(deps.runFinalReview).toHaveBeenCalledTimes(2);
    expect(deps.runFinalFix).toHaveBeenCalledTimes(1);
    expect(deps.runFinalFix).toHaveBeenCalledWith(1, ["Handle empty list"]);
    expect(deps.getWorkingTreeStatus).toHaveBeenCalledTimes(1);
    expect(deps.markPrReady).toHaveBeenCalledWith("https://github.com/example/repo/pull/42");
  });

  it("keeps the PR as Draft, updates its body, and surfaces remaining issues when rejection persists after max rounds", async () => {
    const verdicts: ReviewResult[] = [
      { approved: false, summary: "Round 1 failed", issues: ["Issue A", "Issue B"] },
      { approved: false, summary: "Round 2 still failed", issues: ["Issue B still broken"] },
    ];
    let idx = 0;
    const deps = makeDeps({
      runFinalReview: vi.fn(async () => verdicts[idx++]!),
    });

    const result = await finalizeIntegrationBranch({
      isStandalone: false,
      noPr: false,
      deps,
    });

    expect(result.approved).toBe(false);
    expect(result.prReady).toBe(false);
    expect(result.roundsRun).toBe(2);
    expect(result.remainingIssues).toEqual(["Issue B still broken"]);
    expect(deps.runFinalReview).toHaveBeenCalledTimes(2);
    // Must not run an unreviewed final-fix after the final round
    expect(deps.runFinalFix).toHaveBeenCalledTimes(1);
    expect(deps.runFinalVerification).toHaveBeenCalledTimes(1);
    expect(deps.syncAndPushDraftPr).toHaveBeenCalledTimes(1);
    expect(deps.updatePrBodyWithEvidence).toHaveBeenCalledWith(
      "https://github.com/example/repo/pull/42",
      "### `pnpm verify`\n- Exit code: 0 (PASS)",
    );
    expect(deps.markPrReady).not.toHaveBeenCalled();
  });

  it("fails fast if final-fix leaves uncommitted changes before re-review or PR marking", async () => {
    const deps = makeDeps({
      runFinalReview: vi.fn(async () => ({
        approved: false,
        summary: "Needs fix",
        issues: ["Fix lint"],
      })),
      getWorkingTreeStatus: vi.fn(async () => " M src/foo.ts"),
    });

    await expect(
      finalizeIntegrationBranch({
        isStandalone: false,
        noPr: false,
        deps,
      }),
    ).rejects.toThrow(/uncommitted changes/i);

    expect(deps.runFinalReview).toHaveBeenCalledTimes(1);
    expect(deps.runFinalFix).toHaveBeenCalledTimes(1);
    expect(deps.runFinalVerification).not.toHaveBeenCalled();
    expect(deps.markPrReady).not.toHaveBeenCalled();
  });

  it("standalone Spec skips final ConsensusReview while running final verification and marking PR Ready", async () => {
    const deps = makeDeps();

    const result = await finalizeIntegrationBranch({
      isStandalone: true,
      noPr: false,
      deps,
    });

    expect(result.approved).toBe(true);
    expect(result.prReady).toBe(true);
    expect(result.roundsRun).toBe(0);
    expect(result.remainingIssues).toEqual([]);
    expect(deps.runFinalReview).not.toHaveBeenCalled();
    expect(deps.runFinalFix).not.toHaveBeenCalled();
    expect(deps.runFinalVerification).toHaveBeenCalledTimes(1);
    expect(deps.updatePrBodyWithEvidence).toHaveBeenCalledTimes(1);
    expect(deps.markPrReady).toHaveBeenCalledWith("https://github.com/example/repo/pull/42");
  });

  it("skips PR push, body update, and mark-ready when noPr is true", async () => {
    const deps = makeDeps();

    const result = await finalizeIntegrationBranch({
      isStandalone: false,
      noPr: true,
      deps,
    });

    expect(result.approved).toBe(true);
    expect(result.prReady).toBe(false);
    expect(result.prUrl).toBeNull();
    expect(deps.syncAndPushDraftPr).not.toHaveBeenCalled();
    expect(deps.updatePrBodyWithEvidence).not.toHaveBeenCalled();
    expect(deps.markPrReady).not.toHaveBeenCalled();
  });

  it("still pushes and updates Draft PR with failing verification evidence when final review exhausts without approval", async () => {
    const deps = makeDeps({
      runFinalReview: vi.fn(async () => ({
        approved: false,
        summary: "Still failing",
        issues: ["Unresolved bug"],
      })),
      runFinalVerification: vi.fn(async () => ({
        passed: false,
        summary: "### `pnpm verify`\n- Exit code: 1 (FAIL)",
        failureMessage: "Final pnpm verify failed",
      })),
    });

    const result = await finalizeIntegrationBranch({
      isStandalone: false,
      noPr: false,
      deps,
    });

    expect(result.approved).toBe(false);
    expect(result.prReady).toBe(false);
    expect(result.remainingIssues).toEqual(["Unresolved bug"]);
    expect(deps.syncAndPushDraftPr).toHaveBeenCalledTimes(1);
    expect(deps.updatePrBodyWithEvidence).toHaveBeenCalledWith(
      "https://github.com/example/repo/pull/42",
      "### `pnpm verify`\n- Exit code: 1 (FAIL)",
    );
    expect(deps.markPrReady).not.toHaveBeenCalled();
  });

  it("throws and does not mark PR Ready when final review approves but final verification fails", async () => {
    const deps = makeDeps({
      runFinalVerification: vi.fn(async () => ({
        passed: false,
        summary: "### `pnpm verify`\n- Exit code: 1 (FAIL)",
        failureMessage: "Final pnpm verify failed",
      })),
    });

    await expect(
      finalizeIntegrationBranch({
        isStandalone: false,
        noPr: false,
        deps,
      }),
    ).rejects.toThrow(/Final pnpm verify failed/);

    expect(deps.markPrReady).not.toHaveBeenCalled();
  });
});
