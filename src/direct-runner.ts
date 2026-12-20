import path from "node:path";
import { run } from "@ai-hero/sandcastle";
import type { CliConfig } from "./cli.js";
import type { SpecContext, TicketNode } from "./github.js";
import { withTransientRetry } from "./retry.js";
import type { TicketRunSummary } from "./run-summary.js";
import {
  PROMPTS_DIR,
  createAgent,
  createSandbox,
  createSandboxHooks,
  type CreateAgentOptions,
} from "./sandbox.js";
import { execCmd, mustExec } from "./shell.js";
import {
  MAX_GATE_FEEDBACK_CHARS,
  runDeterministicGates,
} from "./ticket-pipeline.js";

export const DIRECT_PROMPT_FILENAME = "direct-prompt.md";

export function boundDirectGateFeedback(
  feedback: string,
  maxChars: number = MAX_GATE_FEEDBACK_CHARS,
): string {
  if (feedback.length <= maxChars) {
    return feedback;
  }
  const marker = "\n...[gate feedback truncated]...\n";
  if (maxChars <= marker.length) {
    return feedback.slice(-maxChars);
  }
  const headBudget = Math.min(500, Math.floor((maxChars - marker.length) / 4));
  const tailBudget = maxChars - marker.length - headBudget;
  return `${feedback.slice(0, headBudget)}${marker}${feedback.slice(-tailBudget)}`;
}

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

export interface DirectRunnerDeps {
  readonly prepareBranch: (
    repoPath: string,
    integrationBranch: string,
    baseBranch: string,
    resumeTicket: boolean,
  ) => Promise<PrepareIntegrationBranchResult>;
  readonly startSession: (request: DirectSessionRequest) => Promise<DirectRunResult>;
  readonly runGate: (request: DirectGateRequest) => Promise<string | null>;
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

export function createDirectRunnerDeps(
  finalize: DirectRunnerDeps["finalize"],
): DirectRunnerDeps {
  return {
    prepareBranch: prepareDirectIntegrationBranch,
    startSession: startDirectSandcastleSession,
    runGate: runDirectDeterministicGate,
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

export interface RunDirectTicketParams {
  readonly config: CliConfig;
  readonly ctx: SpecContext;
  readonly ticket: TicketNode;
  readonly deps: DirectRunnerDeps;
  readonly onTelemetry?: (summary: TicketRunSummary) => void;
}

export async function runDirectTicket(params: RunDirectTicketParams): Promise<void> {
  const { config, ctx, ticket, deps, onTelemetry } = params;
  const startedAt = Date.now();
  let status: "completed" | "failed" = "failed";
  let roundsExecuted = 0;
  let deterministicGateFailures = 0;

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
      if (gateFailure === null) {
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

      deterministicGateFailures++;
      lastFeedback = boundDirectGateFeedback(gateFailure);
      if (round < config.maxRounds) {
        console.log(
          `[direct] Deterministic gate failed; warm-resuming Builder (round ${round}/${config.maxRounds}).`,
        );
      }
    }

    throw new Error(
      `Direct run for ticket #${ticket.number} did not pass DeterministicGate within ${config.maxRounds} round(s).\nLast feedback:\n${lastFeedback ?? "(none)"}`,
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
