import path from "node:path";
import { run } from "@ai-hero/sandcastle";
import type { CliConfig } from "./cli.js";
import type { SpecContext, TicketNode } from "./github.js";
import { withTransientRetry } from "./retry.js";
import type { PostFlightGateSummary, TicketRunSummary } from "./run-summary.js";
import {
  evaluatePostFlightGate,
  readPostFlightDiffInputs,
  type PostFlightGateDecision,
} from "./post-flight-gate.js";
import type { TriageAdapter } from "./triage.js";
import { runConsensusReview, type ReviewResult } from "./verifier.js";
import {
  PROMPTS_DIR,
  createAgent,
  createSandbox,
  createSandboxHooks,
  type CreateAgentOptions,
} from "./sandbox.js";
import { execCmd, mustExec } from "./shell.js";
import { boundGateFeedback, runDeterministicGates } from "./ticket-pipeline.js";

export const DIRECT_PROMPT_FILENAME = "direct-prompt.md";

export const boundDirectGateFeedback = boundGateFeedback;

export interface PrepareIntegrationBranchResult {
  readonly baseSha: string;
}

export async function prepareDirectIntegrationBranch(
  repoPath: string,
  integrationBranch: string,
  baseBranch: string,
  resumeTicket: boolean,
): Promise<PrepareIntegrationBranchResult> {
  const status = await mustExec(
    "git",
    ["status", "--porcelain", "--", ":!.sandcastle"],
    repoPath,
  );
  if (status.length > 0) {
    throw new Error(
      `Target repo ${repoPath} has uncommitted changes. Commit or stash first:\n${status}`,
    );
  }

  const baseRes = await execCmd("git", ["rev-parse", "--verify", baseBranch], repoPath);
  if (baseRes.exitCode !== 0) {
    throw new Error(`Base branch \`${baseBranch}\` does not exist in ${repoPath}.`);
  }
  const baseSha = baseRes.stdout.trim();

  const branchExists =
    (await execCmd("git", ["rev-parse", "--verify", "--quiet", integrationBranch], repoPath))
      .exitCode === 0;
  if (!branchExists) {
    await mustExec("git", ["checkout", "-b", integrationBranch, baseBranch], repoPath);
    return { baseSha };
  }

  await mustExec("git", ["checkout", integrationBranch], repoPath);
  if (!resumeTicket) {
    await mustExec("git", ["reset", "--hard", baseBranch], repoPath);
  }
  return { baseSha };
}

export interface DirectSessionRequest {
  readonly name: string;
  readonly cwd: string;
  readonly model: string;
  readonly agentOptions: CreateAgentOptions;
  readonly skillsDir: string;
  readonly maxIterations: number;
  readonly idleTimeoutSeconds: number;
  readonly promptFile: string;
  readonly promptArgs: Record<string, string>;
}

export interface DirectRunResult {
  readonly resume?: (prompt: string) => Promise<DirectRunResult>;
}

export interface DirectGateRequest {
  readonly repoPath: string;
  readonly branch: string;
  readonly baseSha: string;
  readonly verifyCommand: string;
}

export interface DirectFinalizeRequest {
  readonly repoPath: string;
  readonly integrationBranch: string;
  readonly ticket: TicketNode;
  readonly spec: SpecContext;
  readonly noPr: boolean;
}

export interface DirectPostFlightGateRequest {
  readonly repoPath: string;
  readonly baseSha: string;
  readonly ticket: TicketNode;
  readonly deterministicGateRetries: number;
  readonly config: Pick<
    CliConfig,
    "escalateDiffLines" | "escalateDiffFiles" | "triageModel" | "triageShadow"
  >;
  readonly triageAdapter: TriageAdapter | null;
}

export interface DirectVerifierRequest {
  readonly name: string;
  readonly cwd: string;
  readonly model: string;
  readonly promptFile: string;
  readonly promptArgs: Record<string, string>;
  readonly idleTimeoutSeconds: number;
  readonly skillsDir: string;
  readonly allowWeb: boolean;
}

export interface DirectRunnerDeps {
  readonly prepareBranch: (
    repoPath: string,
    integrationBranch: string,
    baseBranch: string,
    resumeTicket: boolean,
  ) => Promise<PrepareIntegrationBranchResult>;
  readonly startSession: (request: DirectSessionRequest) => Promise<DirectRunResult>;
  readonly runGate: (request: DirectGateRequest) => Promise<string | null>;
  readonly runPostFlightGate: (
    request: DirectPostFlightGateRequest,
  ) => Promise<PostFlightGateDecision>;
  readonly runVerifier: (request: DirectVerifierRequest) => Promise<ReviewResult>;
  readonly finalize: (request: DirectFinalizeRequest) => Promise<void>;
}

export async function startDirectSandcastleSession(
  request: DirectSessionRequest,
): Promise<DirectRunResult> {
  return withTransientRetry(
    () =>
      run({
        name: request.name,
        cwd: request.cwd,
        agent: createAgent(request.model, request.agentOptions),
        sandbox: createSandbox(request.skillsDir),
        hooks: createSandboxHooks(),
        branchStrategy: { type: "head" },
        maxIterations: request.maxIterations,
        idleTimeoutSeconds: request.idleTimeoutSeconds,
        promptFile: request.promptFile,
        promptArgs: request.promptArgs,
      }),
    { label: request.name },
  );
}

export async function runDirectDeterministicGate(
  request: DirectGateRequest,
): Promise<string | null> {
  return runDeterministicGates(
    request.repoPath,
    request.branch,
    request.baseSha,
    request.verifyCommand,
  );
}

export async function runDirectPostFlightGate(
  request: DirectPostFlightGateRequest,
): Promise<PostFlightGateDecision> {
  const { diffStats, changedFiles, diff } = await readPostFlightDiffInputs(
    request.repoPath,
    request.baseSha,
  );
  return evaluatePostFlightGate({
    diffStats,
    changedFiles,
    diff,
    issue: { title: request.ticket.title, body: request.ticket.body },
    deterministicGateRetries: request.deterministicGateRetries,
    escalateDiffLines: request.config.escalateDiffLines,
    escalateDiffFiles: request.config.escalateDiffFiles,
    triageEnabled: request.config.triageModel !== null,
    triageShadow: request.config.triageShadow,
    triageAdapter: request.triageAdapter,
  });
}

export async function runDirectVerifier(
  request: DirectVerifierRequest,
): Promise<ReviewResult> {
  return runConsensusReview({
    runPrefix: request.name,
    logPrefix: "[direct]",
    reviewSubject: "direct escalation review",
    cwd: request.cwd,
    verifierModels: [request.model],
    promptFile: request.promptFile,
    promptArgs: request.promptArgs,
    idleTimeoutSeconds: request.idleTimeoutSeconds,
    skillsDir: request.skillsDir,
    allowWeb: request.allowWeb,
  });
}

export function createDirectRunnerDeps(
  finalize: DirectRunnerDeps["finalize"],
): DirectRunnerDeps {
  return {
    prepareBranch: prepareDirectIntegrationBranch,
    startSession: startDirectSandcastleSession,
    runGate: runDirectDeterministicGate,
    runPostFlightGate: runDirectPostFlightGate,
    runVerifier: runDirectVerifier,
    finalize,
  };
}

function buildDirectPromptArgs(
  config: CliConfig,
  ctx: SpecContext,
  ticket: TicketNode,
): Record<string, string> {
  return {
    TASK_ID: String(ticket.number),
    ISSUE_TITLE: ticket.title,
    ISSUE_URL: ticket.url,
    ISSUE_BODY: ticket.body,
    SPEC_NUMBER: String(ctx.specNumber),
    SPEC_TITLE: ctx.specTitle,
    SPEC_BODY: ctx.specBody,
    INTEGRATION_BRANCH: config.integrationBranch,
    SKILLS_DIR: config.skillsDir,
    VERIFY_COMMAND: config.verifyCommand,
  };
}

function buildDirectVerifierPromptArgs(
  config: CliConfig,
  ctx: SpecContext,
  ticket: TicketNode,
  baseSha: string,
  round: number,
): Record<string, string> {
  return {
    TASK_ID: String(ticket.number),
    ISSUE_TITLE: ticket.title,
    SPEC_NUMBER: String(ctx.specNumber),
    SPEC_TITLE: ctx.specTitle,
    ISSUE_BODY: ticket.body,
    SPEC_BODY: ctx.specBody,
    BASE_SHA: baseSha,
    ROUND: String(round),
    TARGET_BRANCH: config.integrationBranch,
    SKILLS_DIR: config.skillsDir,
    VERIFY_COMMAND: config.verifyCommand,
  };
}

export function formatDirectVerifierFeedback(verdict: ReviewResult): string {
  const issues =
    verdict.issues.length > 0
      ? verdict.issues
      : [verdict.summary || "Verifier rejected without explicit issues."];
  return [
    `Verifier summary: ${verdict.summary}`,
    "",
    "Issues to resolve:",
    ...issues.map((item, idx) => `${idx + 1}. ${item}`),
  ].join("\n");
}

function toPostFlightSummary(
  decision: PostFlightGateDecision,
  verifierApproved: boolean | null,
): PostFlightGateSummary {
  const base = {
    escalated: decision.escalated,
    reason: decision.reason,
    verifierApproved,
  };
  if (decision.layer === 2) {
    return {
      ...base,
      riskFlags: [...decision.riskFlags],
      shadowVote: decision.shadowVote,
    };
  }
  return base;
}

export interface RunDirectTicketParams {
  readonly config: CliConfig;
  readonly ctx: SpecContext;
  readonly ticket: TicketNode;
  readonly deps: DirectRunnerDeps;
  readonly triageAdapter?: TriageAdapter | null;
  readonly onTelemetry?: (summary: TicketRunSummary) => void;
  readonly onPostFlightGate?: (summary: PostFlightGateSummary) => void;
}

export async function runDirectTicket(params: RunDirectTicketParams): Promise<void> {
  const { config, ctx, ticket, deps, onTelemetry, onPostFlightGate } = params;
  const startedAt = Date.now();
  let status: "completed" | "failed" = "failed";
  let roundsExecuted = 0;
  let deterministicGateFailures = 0;
  let postFlightDecision: PostFlightGateDecision | null = null;
  let lastFailureKind: "gate" | "verifier" = "gate";

  console.log(`\n[direct] Starting ticket #${ticket.number}: ${ticket.title}`);

  try {
    const { baseSha } = await deps.prepareBranch(
      config.repoPath,
      config.integrationBranch,
      config.baseBranch,
      config.resumeTicket,
    );

    let result = await deps.startSession({
      name: `spec-${ctx.specNumber}-direct-r1`,
      cwd: config.repoPath,
      model: config.builderModel,
      agentOptions: {
        shellOnly: config.builderShellOnly,
        allowWeb: config.allowWeb,
        disableSubagents: true,
      },
      skillsDir: config.skillsDir,
      maxIterations: config.builderMaxIterations,
      idleTimeoutSeconds: config.verifierIdleTimeoutSeconds,
      promptFile: path.join(PROMPTS_DIR, DIRECT_PROMPT_FILENAME),
      promptArgs: buildDirectPromptArgs(config, ctx, ticket),
    });

    let lastFeedback: string | null = null;

    for (let round = 1; round <= config.maxRounds; round++) {
      roundsExecuted = round;

      if (round > 1) {
        const resume = result.resume;
        if (resume === undefined) {
          throw new Error(
            `Direct session for ticket #${ticket.number} cannot resume: RunResult.resume() is unavailable.`,
          );
        }
        const feedback = lastFeedback ?? "";
        console.log(
          `[direct] Round ${round}/${config.maxRounds} — warm resume (${config.builderModel})`,
        );
        result = await withTransientRetry(() => resume(feedback), {
          label: `ticket #${ticket.number} direct resume r${round}`,
        });
      }

      const gateFailure = await deps.runGate({
        repoPath: config.repoPath,
        branch: config.integrationBranch,
        baseSha,
        verifyCommand: config.verifyCommand,
      });
      if (gateFailure !== null) {
        deterministicGateFailures++;
        lastFailureKind = "gate";
        lastFeedback = boundDirectGateFeedback(gateFailure);
        if (round < config.maxRounds) {
          console.log(
            `[direct] Deterministic gate failed; warm-resuming Builder (round ${round}/${config.maxRounds}).`,
          );
        }
        continue;
      }

      if (postFlightDecision === null) {
        postFlightDecision = await deps.runPostFlightGate({
          repoPath: config.repoPath,
          baseSha,
          ticket,
          deterministicGateRetries: deterministicGateFailures,
          config: {
            escalateDiffLines: config.escalateDiffLines,
            escalateDiffFiles: config.escalateDiffFiles,
            triageModel: config.triageModel,
            triageShadow: config.triageShadow,
          },
          triageAdapter: params.triageAdapter ?? null,
        });
        onPostFlightGate?.(toPostFlightSummary(postFlightDecision, null));
      }

      if (postFlightDecision.shouldRunVerifier) {
        const verifierModel = config.verifierModels[0];
        if (verifierModel === undefined) {
          throw new Error("At least one verifier model is required for System 2 verification.");
        }
        if (postFlightDecision.escalated) {
          console.log(
            `[direct] Post-flight gate escalated (${postFlightDecision.reason ?? "escalated"}); running System 2 Verifier (${verifierModel}).`,
          );
        } else {
          console.log(
            `[direct] Post-flight gate shadow mode (vote=${postFlightDecision.shadowVote ?? "none"}); running System 2 Verifier (${verifierModel}).`,
          );
        }

        const verdict = await deps.runVerifier({
          name: `spec-${ctx.specNumber}-direct-verify-r${round}`,
          cwd: config.repoPath,
          model: verifierModel,
          promptFile: path.join(PROMPTS_DIR, "review-prompt.md"),
          promptArgs: buildDirectVerifierPromptArgs(config, ctx, ticket, baseSha, round),
          idleTimeoutSeconds: config.verifierIdleTimeoutSeconds,
          skillsDir: config.skillsDir,
          allowWeb: config.allowWeb,
        });
        const approved = verdict.approved && verdict.issues.length === 0;
        onPostFlightGate?.(toPostFlightSummary(postFlightDecision, approved));

        if (approved) {
          await deps.finalize({
            repoPath: config.repoPath,
            integrationBranch: config.integrationBranch,
            ticket,
            spec: ctx,
            noPr: config.noPr,
          });
          status = "completed";
          console.log(`[direct] Ticket #${ticket.number} completed in ${round} round(s).`);
          return;
        }

        lastFailureKind = "verifier";
        lastFeedback = boundDirectGateFeedback(formatDirectVerifierFeedback(verdict));
        if (round < config.maxRounds) {
          console.log(
            `[direct] System 2 Verifier found blocking defects; warm-resuming Builder (round ${round}/${config.maxRounds}).`,
          );
        }
        continue;
      }

      await deps.finalize({
        repoPath: config.repoPath,
        integrationBranch: config.integrationBranch,
        ticket,
        spec: ctx,
        noPr: config.noPr,
      });
      status = "completed";
      console.log(`[direct] Ticket #${ticket.number} completed in ${round} round(s).`);
      return;
    }

    const failureLabel =
      lastFailureKind === "verifier" ? "System 2 verification" : "DeterministicGate";
    throw new Error(
      `Direct run for ticket #${ticket.number} did not pass ${failureLabel} within ${config.maxRounds} round(s).\nLast feedback:\n${lastFeedback ?? "(none)"}`,
    );
  } finally {
    onTelemetry?.({
      ticketNumber: ticket.number,
      title: ticket.title,
      status,
      durationMs: Date.now() - startedAt,
      roundsExecuted,
      deterministicGateFailures,
      consensusReview: {
        phase1Approvals: 0,
        phase2Debates: 0,
        phase3Syntheses: 0,
      },
    });
  }
}
