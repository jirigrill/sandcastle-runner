import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ExecutionMode } from "./config.js";
import { SANDCASTLE_LOGS_SUBDIR } from "./verification-evidence.js";

export const RUN_SUMMARY_FILENAME = "run-summary.json";

export type TicketRunStatus = "completed" | "merged" | "failed" | "skipped";
export type RunStatus = "success" | "failed";

export interface RunSummarySpec {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly repoSlug: string;
  readonly isStandalone: boolean;
}

export interface RunSummaryConfigSnapshot {
  readonly builderModel: string;
  readonly verifierModels: readonly string[];
  readonly verifyCommand: string;
  readonly allowWeb: boolean;
  readonly concurrency: number;
  readonly maxRounds: number;
}

export interface ConsensusReviewSummary {
  readonly phase1Approvals: number;
  readonly phase2Debates: number;
  readonly phase3Syntheses: number;
}

export interface TicketRunSummary {
  readonly ticketNumber: number;
  readonly title: string;
  readonly status: TicketRunStatus;
  readonly durationMs: number;
  readonly roundsExecuted: number;
  readonly deterministicGateFailures: number;
  readonly consensusReview: ConsensusReviewSummary;
}

export interface FinalIntegrationReviewSummary {
  readonly rounds: number;
  readonly approved: boolean;
  readonly verificationPassed: boolean | null;
}

export interface PostFlightGateSummary {
  readonly escalated: boolean;
  readonly reason: string | null;
  readonly riskFlags?: readonly string[];
  readonly shadowVote?: "ship" | "escalate" | null;
  readonly verifierApproved?: boolean | null;
}

export interface RunSummary {
  readonly spec: RunSummarySpec;
  readonly config: RunSummaryConfigSnapshot;
  readonly executionMode: ExecutionMode;
  readonly modeReason: string;
  readonly status: RunStatus;
  readonly durationMs: number;
  readonly tickets: readonly TicketRunSummary[];
  readonly finalIntegrationReview: FinalIntegrationReviewSummary | null;
  readonly postFlightGate?: PostFlightGateSummary;
}

export interface BuildRunSummaryParams {
  readonly spec: RunSummarySpec;
  readonly config: RunSummaryConfigSnapshot;
  readonly executionMode?: ExecutionMode;
  readonly modeReason?: string;
  readonly status: RunStatus;
  readonly durationMs: number;
  readonly tickets: readonly TicketRunSummary[];
  readonly finalIntegrationReview?: FinalIntegrationReviewSummary | null;
  readonly postFlightGate?: PostFlightGateSummary | null;
}

function normalizeDurationMs(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export function buildRunSummary(params: BuildRunSummaryParams): RunSummary {
  const tickets = [...params.tickets]
    .map((ticket): TicketRunSummary => ({
      ticketNumber: ticket.ticketNumber,
      title: ticket.title,
      status: ticket.status,
      durationMs: normalizeDurationMs(ticket.durationMs),
      roundsExecuted: ticket.roundsExecuted,
      deterministicGateFailures: ticket.deterministicGateFailures,
      consensusReview: {
        phase1Approvals: ticket.consensusReview.phase1Approvals,
        phase2Debates: ticket.consensusReview.phase2Debates,
        phase3Syntheses: ticket.consensusReview.phase3Syntheses,
      },
    }))
    .sort((a, b) => a.ticketNumber - b.ticketNumber);

  const postFlightGate =
    params.postFlightGate === undefined || params.postFlightGate === null
      ? undefined
      : {
          ...params.postFlightGate,
          ...(params.postFlightGate.riskFlags !== undefined
            ? { riskFlags: [...params.postFlightGate.riskFlags] }
            : {}),
        };

  return {
    spec: { ...params.spec },
    config: {
      ...params.config,
      verifierModels: [...params.config.verifierModels],
    },
    executionMode: params.executionMode ?? "worktrees",
    modeReason: params.modeReason ?? "default worktrees mode",
    status: params.status,
    durationMs: normalizeDurationMs(params.durationMs),
    tickets,
    finalIntegrationReview: params.finalIntegrationReview ?? null,
    ...(postFlightGate !== undefined ? { postFlightGate } : {}),
  };
}

export function formatRunSummary(summary: RunSummary): string {
  return `${JSON.stringify(summary, null, 2)}\n`;
}

export function writeRunSummary(repoPath: string, summary: RunSummary): string {
  const logsDir = path.join(repoPath, SANDCASTLE_LOGS_SUBDIR);
  mkdirSync(logsDir, { recursive: true });
  const summaryPath = path.join(logsDir, RUN_SUMMARY_FILENAME);
  writeFileSync(summaryPath, formatRunSummary(summary), "utf8");
  return summaryPath;
}

export function makeSkippedTicketSummary(ticket: {
  readonly number: number;
  readonly title: string;
}): TicketRunSummary {
  return {
    ticketNumber: ticket.number,
    title: ticket.title,
    status: "skipped",
    durationMs: 0,
    roundsExecuted: 0,
    deterministicGateFailures: 0,
    consensusReview: {
      phase1Approvals: 0,
      phase2Debates: 0,
      phase3Syntheses: 0,
    },
  };
}
