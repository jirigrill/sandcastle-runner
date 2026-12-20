import path from "node:path";
import { run } from "@ai-hero/sandcastle";
import type { CliConfig } from "./cli.js";
import {
  prepareDirectIntegrationBranch,
  runDirectDeterministicGate,
  type DirectGateRequest,
} from "./direct-runner.js";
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
import {
  buildSubagentDefinitions,
  materializeSubagentDefinitions,
  type MaterializedSubagentDefinitions,
  type SubagentDefinitionOptions,
} from "./subagent-definitions.js";
export type { MaterializedSubagentDefinitions, SubagentDefinitionOptions } from "./subagent-definitions.js";
import { boundGateFeedback } from "./ticket-pipeline.js";

export const SUBAGENTS_PROMPT_FILENAME = "subagents-orchestrator-prompt.md";

export function sortTicketsTopologically(tickets: readonly TicketNode[]): readonly TicketNode[] {
  const byNumber = new Map<number, TicketNode>();
  for (const ticket of tickets) {
    byNumber.set(ticket.number, ticket);
  }
  const indegree = new Map<number, number>();
  const dependents = new Map<number, number[]>();
  for (const ticket of tickets) {
    indegree.set(ticket.number, 0);
    dependents.set(ticket.number, []);
  }
  for (const ticket of tickets) {
    for (const blocker of ticket.blockedBy) {
      if (!byNumber.has(blocker)) {
        continue;
      }
      indegree.set(ticket.number, (indegree.get(ticket.number) ?? 0) + 1);
      dependents.get(blocker)!.push(ticket.number);
    }
  }

  const ready = tickets
    .filter((ticket) => (indegree.get(ticket.number) ?? 0) === 0)
    .map((ticket) => ticket.number)
    .sort((a, b) => a - b);
  const ordered: TicketNode[] = [];

  while (ready.length > 0) {
    const nextNumber = ready.shift()!;
    const next = byNumber.get(nextNumber);
    if (next !== undefined) {
      ordered.push(next);
    }
    for (const dependent of dependents.get(nextNumber) ?? []) {
      const remaining = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, remaining);
      if (remaining === 0) {
        ready.push(dependent);
        ready.sort((a, b) => a - b);
      }
    }
  }

  if (ordered.length !== tickets.length) {
    const remaining = tickets
      .map((ticket) => ticket.number)
      .filter((number) => !ordered.some((ticket) => ticket.number === number));
    throw new Error(
      `Ticket dependency cycle detected among ticket(s): ${remaining.map((n) => `#${n}`).join(", ")}`,
    );
  }
  return ordered;
}

export function formatTopologicalTicketBlock(tickets: readonly TicketNode[]): string {
  return sortTicketsTopologically(tickets)
    .map((ticket, idx) => {
      const blockers =
        ticket.blockedBy.length > 0
          ? ticket.blockedBy.map((blocker) => `#${blocker}`).join(", ")
          : "none";
      const status = ticket.state === "CLOSED" ? "CLOSED - skip unless new work is needed" : "OPEN";
      const body = ticket.body.trim().length > 0 ? ticket.body.trim() : "(empty)";
      const indentedBody = body
        .split("\n")
        .map((line) => `     ${line}`)
        .join("\n");
      return [
        `${idx + 1}. **Ticket #${ticket.number} - ${ticket.title}** [${status}]`,
        `   - blockedBy: ${blockers}`,
        `   - url: ${ticket.url || "(none)"}`,
        "   - body:",
        indentedBody,
      ].join("\n");
    })
    .join("\n\n");
}

export function buildSubagentsPromptArgs(
  config: Pick<CliConfig, "integrationBranch" | "skillsDir" | "verifyCommand" | "verifierModels">,
  ctx: SpecContext,
): Record<string, string> {
  return {
    SPEC_NUMBER: String(ctx.specNumber),
    SPEC_TITLE: ctx.specTitle,
    SPEC_BODY: ctx.specBody,
    INTEGRATION_BRANCH: config.integrationBranch,
    TICKET_ORDER_BLOCK: formatTopologicalTicketBlock(ctx.tickets),
    VERIFIER_NAMES: config.verifierModels.map((_, idx) => `verifier-${idx + 1}`).join(", "),
    SKILLS_DIR: config.skillsDir,
    VERIFY_COMMAND: config.verifyCommand,
  };
}

export interface SubagentsSessionRequest {
  readonly name: string;
  readonly cwd: string;
  readonly model: string;
  readonly agentOptions: CreateAgentOptions;
  readonly skillsDir: string;
  readonly subagentsDir: string;
  readonly maxIterations: number;
  readonly idleTimeoutSeconds: number;
  readonly promptFile: string;
  readonly promptArgs: Record<string, string>;
}

export interface SubagentsRunResult {
  readonly resume?: (prompt: string) => Promise<SubagentsRunResult>;
}

export interface SubagentsFinalizeRequest {
  readonly repoPath: string;
  readonly integrationBranch: string;
  readonly spec: SpecContext;
  readonly noPr: boolean;
  readonly allComplete: boolean;
}

export interface SubagentsRunnerDeps {
  readonly prepareBranch: (
    repoPath: string,
    integrationBranch: string,
    baseBranch: string,
    resumeTicket: boolean,
  ) => Promise<{ readonly baseSha: string }>;
  readonly materializeSubagents: (
    options: SubagentDefinitionOptions,
  ) => MaterializedSubagentDefinitions;
  readonly startSession: (request: SubagentsSessionRequest) => Promise<SubagentsRunResult>;
  readonly runGate: (request: DirectGateRequest) => Promise<string | null>;
  readonly finalize: (request: SubagentsFinalizeRequest) => Promise<void>;
}

export async function startSubagentsSandcastleSession(
  request: SubagentsSessionRequest,
): Promise<SubagentsRunResult> {
  return withTransientRetry(
    () =>
      run({
        name: request.name,
        cwd: request.cwd,
        agent: createAgent(request.model, request.agentOptions),
        sandbox: createSandbox(request.skillsDir, { subagentsDir: request.subagentsDir }),
        hooks: createSandboxHooks({ subagentsDir: request.subagentsDir }),
        branchStrategy: { type: "head" },
        maxIterations: request.maxIterations,
        idleTimeoutSeconds: request.idleTimeoutSeconds,
        promptFile: request.promptFile,
        promptArgs: request.promptArgs,
      }),
    { label: request.name },
  );
}

export function createSubagentsRunnerDeps(
  finalize: SubagentsRunnerDeps["finalize"],
): SubagentsRunnerDeps {
  return {
    prepareBranch: prepareDirectIntegrationBranch,
    materializeSubagents: (options) =>
      materializeSubagentDefinitions(buildSubagentDefinitions(options)),
    startSession: startSubagentsSandcastleSession,
    runGate: runDirectDeterministicGate,
    finalize,
  };
}

export interface RunSubagentsParams {
  readonly config: CliConfig;
  readonly ctx: SpecContext;
  readonly deps: SubagentsRunnerDeps;
  readonly onTelemetry?: (summary: TicketRunSummary) => void;
}

export async function runSubagentsSpec(params: RunSubagentsParams): Promise<void> {
  const { config, ctx: specCtx, deps, onTelemetry } = params;
  const selectedTicket =
    config.ticketNumber !== undefined
      ? specCtx.tickets.find((ticket) => ticket.number === config.ticketNumber)
      : undefined;
  if (config.ticketNumber !== undefined && selectedTicket === undefined) {
    throw new Error(
      `Ticket #${config.ticketNumber} is not a sub-issue of Spec #${specCtx.specNumber}.`,
    );
  }
  const ctx =
    selectedTicket !== undefined ? { ...specCtx, tickets: [selectedTicket] } : specCtx;
  const allComplete =
    selectedTicket === undefined || specCtx.isStandalone || specCtx.tickets.length === 1;
  const startedAt = Date.now();
  let status: "completed" | "failed" = "failed";
  let roundsExecuted = 0;
  let deterministicGateFailures = 0;
  let materialized: MaterializedSubagentDefinitions | undefined;

  console.log(`\n[subagents] Starting Spec #${ctx.specNumber}: ${ctx.specTitle}`);

  try {
    const { baseSha } = await deps.prepareBranch(
      config.repoPath,
      config.integrationBranch,
      config.baseBranch,
      config.resumeTicket,
    );

    materialized = deps.materializeSubagents({
      builderModel: config.builderModel,
      builderShellOnly: config.builderShellOnly,
      allowWeb: config.allowWeb,
      verifierModels: config.verifierModels,
      skillsDir: config.skillsDir,
    });

    let result = await deps.startSession({
      name: `spec-${ctx.specNumber}-subagents-r1`,
      cwd: config.repoPath,
      model: config.orchestratorModel,
      agentOptions: { orchestrator: true, allowWeb: config.allowWeb },
      skillsDir: config.skillsDir,
      subagentsDir: materialized.dir,
      maxIterations: config.builderMaxIterations,
      idleTimeoutSeconds: config.verifierIdleTimeoutSeconds,
      promptFile: path.join(PROMPTS_DIR, SUBAGENTS_PROMPT_FILENAME),
      promptArgs: buildSubagentsPromptArgs(config, ctx),
    });

    let lastFeedback: string | null = null;

    for (let round = 1; round <= config.maxRounds; round++) {
      roundsExecuted = round;

      if (round > 1) {
        const resume = result.resume;
        if (resume === undefined) {
          throw new Error(
            `Subagents session for Spec #${ctx.specNumber} cannot resume: RunResult.resume() is unavailable.`,
          );
        }
        const feedback = lastFeedback ?? "";
        console.log(
          `[subagents] Round ${round}/${config.maxRounds} - warm resume (${config.orchestratorModel})`,
        );
        result = await withTransientRetry(() => resume(feedback), {
          label: `spec #${ctx.specNumber} subagents resume r${round}`,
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
          spec: ctx,
          noPr: config.noPr,
          allComplete,
        });
        status = "completed";
        console.log(
          `[subagents] Spec #${ctx.specNumber} completed in ${round} round(s).`,
        );
        return;
      }

      deterministicGateFailures++;
      lastFeedback = boundGateFeedback(gateFailure);
      if (round < config.maxRounds) {
        console.log(
          `[subagents] Deterministic gate failed; warm-resuming Orchestrator (round ${round}/${config.maxRounds}).`,
        );
      }
    }

    throw new Error(
      `Subagents run for Spec #${ctx.specNumber} did not pass DeterministicGate within ${config.maxRounds} round(s).\nLast feedback:\n${lastFeedback ?? "(none)"}`,
    );
  } finally {
    try {
      materialized?.cleanup();
    } catch (err) {
      console.warn("[subagents] Failed to clean up subagent definitions:", err);
    }
    for (const ticket of ctx.tickets) {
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
}
