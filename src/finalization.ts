import type { ReviewResult } from "./verifier.js";

export const DEFAULT_MAX_FINAL_REVIEW_ROUNDS = 2;

export interface FinalVerificationOutcome {
  readonly passed: boolean;
  readonly summary: string;
  readonly failureMessage?: string;
}

export interface FinalizationDeps {
  readonly runFinalReview: (round: number) => Promise<ReviewResult>;
  readonly runFinalFix: (round: number, issues: readonly string[]) => Promise<void>;
  readonly getWorkingTreeStatus: () => Promise<string>;
  readonly runFinalVerification: () => Promise<FinalVerificationOutcome>;
  readonly syncAndPushDraftPr: () => Promise<string | null>;
  readonly updatePrBodyWithEvidence: (prUrl: string, verificationSummary: string) => Promise<void>;
  readonly markPrReady: (prUrl: string) => Promise<void>;
  readonly log?: (message: string) => void;
}

export interface FinalizeIntegrationBranchParams {
  readonly isStandalone: boolean;
  readonly noPr: boolean;
  readonly maxFinalReviewRounds?: number;
  readonly deps: FinalizationDeps;
}

export interface FinalizationResult {
  readonly approved: boolean;
  readonly prReady: boolean;
  readonly prUrl: string | null;
  readonly roundsRun: number;
  readonly remainingIssues: readonly string[];
  readonly verificationSummary: string;
}

function isVerdictApproved(verdict: ReviewResult): boolean {
  return verdict.approved && verdict.issues.length === 0;
}

export async function finalizeIntegrationBranch(
  params: FinalizeIntegrationBranchParams,
): Promise<FinalizationResult> {
  const {
    isStandalone,
    noPr,
    maxFinalReviewRounds = DEFAULT_MAX_FINAL_REVIEW_ROUNDS,
    deps,
  } = params;
  const log = deps.log ?? console.log;

  if (maxFinalReviewRounds < 1) {
    throw new Error(`maxFinalReviewRounds must be >= 1 (received ${maxFinalReviewRounds}).`);
  }

  let approved = true;
  let roundsRun = 0;
  let remainingIssues: readonly string[] = [];

  if (!isStandalone) {
    approved = false;

    for (let round = 1; round <= maxFinalReviewRounds; round++) {
      roundsRun = round;
      const verdict = await deps.runFinalReview(round);

      if (isVerdictApproved(verdict)) {
        approved = true;
        remainingIssues = [];
        break;
      }

      remainingIssues =
        verdict.issues.length > 0 ? [...verdict.issues] : [verdict.summary || "Final review rejected without explicit issues."];

      if (round < maxFinalReviewRounds) {
        log(
          `Final review round ${round}/${maxFinalReviewRounds} raised ${remainingIssues.length} issue(s); running final Builder fix pass...`,
        );
        await deps.runFinalFix(round, remainingIssues);

        const postFixStatus = await deps.getWorkingTreeStatus();
        if (postFixStatus.trim().length > 0) {
          throw new Error(
            `Final fix pass (round ${round}) left uncommitted changes:\n${postFixStatus}`,
          );
        }
      } else {
        log(
          `Final review round ${round}/${maxFinalReviewRounds} still raised ${remainingIssues.length} blocking issue(s); exhausting final review loop.`,
        );
      }
    }
  }

  const verification = await deps.runFinalVerification();
  if (approved && !verification.passed) {
    throw new Error(verification.failureMessage ?? "Final verification failed.");
  }

  let prUrl: string | null = null;
  let prReady = false;

  if (!noPr) {
    prUrl = await deps.syncAndPushDraftPr();
    if (prUrl !== null) {
      await deps.updatePrBodyWithEvidence(prUrl, verification.summary);
      if (approved) {
        await deps.markPrReady(prUrl);
        prReady = true;
      }
    }
  }

  return {
    approved,
    prReady,
    prUrl,
    roundsRun,
    remainingIssues,
    verificationSummary: verification.summary,
  };
}
