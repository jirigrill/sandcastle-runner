import path from "node:path";
import { Output, run } from "@ai-hero/sandcastle";
import { z } from "zod";
import { withTransientRetry } from "./retry.js";
import { PROMPTS_DIR, createAgent, createSandbox, createSandboxHooks } from "./sandbox.js";

export const DEFAULT_VERIFIER_IDLE_TIMEOUT_SECONDS = 1200;

export const ReviewSchema = z.object({
  approved: z.boolean(),
  summary: z.string(),
  issues: z.array(z.string()),
});

export type ReviewResult = z.infer<typeof ReviewSchema>;

export const FAST_VERIFY_MAX_DIFF_LINES = 150;
export const FAST_VERIFY_MAX_DIFF_FILES = 5;

export interface DiffStats {
  readonly changedLines: number;
  readonly changedFiles: number;
}

export interface VerifierSelectionParams {
  readonly verifierModels: readonly string[];
  readonly fastVerify: boolean;
  readonly diffStats?: DiffStats | null;
  readonly isFinalReview?: boolean;
  readonly hadDeterministicGateFailure?: boolean;
}

export function selectVerifierModels(params: VerifierSelectionParams): readonly string[] {
  const {
    verifierModels,
    fastVerify,
    diffStats = null,
    isFinalReview = false,
    hadDeterministicGateFailure = false,
  } = params;

  if (!fastVerify || isFinalReview || hadDeterministicGateFailure || verifierModels.length <= 1) {
    return [...verifierModels];
  }
  if (diffStats === null) {
    return [...verifierModels];
  }
  const isSmallCleanDiff =
    diffStats.changedLines <= FAST_VERIFY_MAX_DIFF_LINES &&
    diffStats.changedFiles <= FAST_VERIFY_MAX_DIFF_FILES;
  return isSmallCleanDiff ? [verifierModels[0]!] : [...verifierModels];
}

export type ConsensusReviewEvent =
  | "phase1-approved"
  | "phase2-debate"
  | "phase3-synthesis";

export interface ConsensusReviewParams {
  readonly runPrefix: string;
  readonly logPrefix: string;
  readonly reviewSubject: string;
  readonly cwd: string;
  readonly verifierModels: readonly string[];
  readonly promptFile: string;
  readonly promptArgs: Record<string, string>;
  readonly idleTimeoutSeconds?: number;
  readonly skillsDir?: string;
  readonly allowWeb?: boolean;
  readonly onEvent?: (event: ConsensusReviewEvent) => void;
}

function formatReviewBlock(model: string, review: ReviewResult): string {
  const issuesBlock =
    review.issues.length > 0
      ? review.issues.map((issue, idx) => `${idx + 1}. ${issue}`).join("\n")
      : "(none)";
  return [
    `### ${model}`,
    `- approved: ${String(review.approved)}`,
    `- summary: ${review.summary}`,
    `- issues:\n${issuesBlock}`,
  ].join("\n");
}

function isApproved(review: ReviewResult): boolean {
  return review.approved && review.issues.length === 0;
}

async function runSingleReview(
  name: string,
  cwd: string,
  model: string,
  promptFile: string,
  promptArgs: Record<string, string>,
  idleTimeoutSeconds: number = DEFAULT_VERIFIER_IDLE_TIMEOUT_SECONDS,
  skillsDir?: string,
  allowWeb?: boolean,
): Promise<ReviewResult> {
  const res = await withTransientRetry(
    () =>
      run({
        name,
        cwd,
        branchStrategy: { type: "head" },
        agent: createAgent(model, { allowWeb, readOnly: true }),
        sandbox: createSandbox(skillsDir),
        hooks: createSandboxHooks(),
        promptFile,
        promptArgs,
        idleTimeoutSeconds,
        output: Output.object({
          tag: "review",
          schema: ReviewSchema,
          maxRetries: 2,
        }),
      }),
    { label: `verifier ${name}` },
  );
  return res.output;
}

export async function runConsensusReview(params: ConsensusReviewParams): Promise<ReviewResult> {
  const {
    runPrefix,
    logPrefix,
    reviewSubject,
    cwd,
    verifierModels,
    promptFile,
    promptArgs,
    idleTimeoutSeconds = DEFAULT_VERIFIER_IDLE_TIMEOUT_SECONDS,
    skillsDir,
    allowWeb,
    onEvent,
  } = params;

  if (verifierModels.length === 0) {
    throw new Error("At least one verifier model is required.");
  }

  if (verifierModels.length === 1) {
    const model = verifierModels[0]!;
    const verdict = await runSingleReview(
      runPrefix,
      cwd,
      model,
      promptFile,
      promptArgs,
      idleTimeoutSeconds,
      skillsDir,
      allowWeb,
    );
    console.log(
      `${logPrefix} Verifier (${model}): approved=${verdict.approved} (${verdict.issues.length} issues) — ${verdict.summary}`,
    );
    if (isApproved(verdict)) {
      onEvent?.("phase1-approved");
    }
    return verdict;
  }

  // Phase 1: Independent parallel reviews (zero anchoring bias)
  const initialResults = await Promise.all(
    verifierModels.map(async (model, idx) => {
      const verdict = await runSingleReview(
        `${runPrefix}-v${idx + 1}`,
        cwd,
        model,
        promptFile,
        promptArgs,
        idleTimeoutSeconds,
        skillsDir,
        allowWeb,
      );
      console.log(
        `${logPrefix} Verifier ${idx + 1} (${model}): approved=${verdict.approved} (${verdict.issues.length} issues) — ${verdict.summary}`,
      );
      return { model, verdict };
    }),
  );

  if (initialResults.every((r) => isApproved(r.verdict))) {
    onEvent?.("phase1-approved");
    return {
      approved: true,
      summary: initialResults.map((r) => `[${r.model}] ${r.verdict.summary}`).join(" | "),
      issues: [],
    };
  }

  // Phase 2: Parallel peer discussion / cross-critique
  onEvent?.("phase2-debate");
  console.log(`${logPrefix} Verifiers debating findings (${verifierModels.join(" <-> ")})...`);
  const debatedResults = await Promise.all(
    initialResults.map(async (self, idx) => {
      const peers = initialResults
        .filter((_, peerIdx) => peerIdx !== idx)
        .map((p) => formatReviewBlock(p.model, p.verdict))
        .join("\n\n");

      const verdict = await runSingleReview(
        `${runPrefix}-debate-v${idx + 1}`,
        cwd,
        self.model,
        path.join(PROMPTS_DIR, "review-debate-prompt.md"),
        {
          SELF_MODEL: self.model,
          REVIEW_SUBJECT: reviewSubject,
          SELF_REVIEW: formatReviewBlock(self.model, self.verdict),
          PEER_REVIEWS: peers,
        },
        idleTimeoutSeconds,
        skillsDir,
        allowWeb,
      );
      console.log(
        `${logPrefix} Debate ${idx + 1} (${self.model}): approved=${verdict.approved} (${verdict.issues.length} issues) — ${verdict.summary}`,
      );
      return { model: self.model, verdict };
    }),
  );

  if (debatedResults.every((r) => isApproved(r.verdict))) {
    return {
      approved: true,
      summary: debatedResults.map((r) => `[${r.model}] ${r.verdict.summary}`).join(" | "),
      issues: [],
    };
  }

  // Phase 3: Synthesize a single deduplicated consensus verdict for the Builder
  onEvent?.("phase3-synthesis");
  const synthesizerModel = verifierModels[0]!;
  console.log(`${logPrefix} Synthesizing consensus verdict (${synthesizerModel})...`);
  const consensus = await runSingleReview(
    `${runPrefix}-consensus`,
    cwd,
    synthesizerModel,
    path.join(PROMPTS_DIR, "review-consensus-prompt.md"),
    {
      REVIEW_SUBJECT: reviewSubject,
      POSITIONS_BLOCK: debatedResults
        .map((r) => formatReviewBlock(r.model, r.verdict))
        .join("\n\n"),
    },
    idleTimeoutSeconds,
    skillsDir,
    allowWeb,
  );
  console.log(
    `${logPrefix} Consensus: approved=${consensus.approved} (${consensus.issues.length} issues) — ${consensus.summary}`,
  );
  return consensus;
}
