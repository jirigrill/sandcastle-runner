import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SANDCASTLE_LOGS_SUBDIR = ".sandcastle/logs";
export const RUN_SUMMARY_FILENAME = "run-summary.json";

export type RunStatus = "success" | "failed";
export type TicketRunStatus = "completed" | "failed" | "skipped";

export interface RunSummarySpec {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly repoSlug: string;
  readonly isStandalone: boolean;
}
export interface RunSummaryConfigSnapshot {
  readonly builderModel: string;
  readonly verifierModel: string;
  readonly verifyCommand: string;
  readonly allowWeb: boolean;
  readonly maxVerifyRounds: number;
  readonly maxGateRetries: number;
}
export interface TicketRunSummary {
  readonly ticketNumber: number;
  readonly title: string;
  readonly status: TicketRunStatus;
  readonly durationMs: number;
  readonly gateRetries: number;
}
export interface VerifyPhaseSummary {
  readonly rounds: number;
  readonly approved: boolean;
  readonly blockingIssuesRemaining: number;
}
export interface RunSummary {
  readonly spec: RunSummarySpec;
  readonly config: RunSummaryConfigSnapshot;
  readonly status: RunStatus;
  readonly durationMs: number;
  readonly error: string | null;
  readonly prUrl: string | null;
  readonly tickets: readonly TicketRunSummary[];
  readonly verifyPhase: VerifyPhaseSummary | null;
}
export interface BuildRunSummaryParams extends Omit<RunSummary, "error" | "prUrl" | "verifyPhase"> {
  readonly error?: string | null;
  readonly prUrl?: string | null;
  readonly verifyPhase?: VerifyPhaseSummary | null;
}

const normalizeDurationMs = (value: number): number =>
  Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

export function buildRunSummary(params: BuildRunSummaryParams): RunSummary {
  return {
    spec: { ...params.spec },
    config: { ...params.config },
    status: params.status,
    durationMs: normalizeDurationMs(params.durationMs),
    error: params.error ?? null,
    prUrl: params.prUrl ?? null,
    tickets: params.tickets
      .map((t): TicketRunSummary => ({ ...t, durationMs: normalizeDurationMs(t.durationMs) }))
      .sort((a, b) => a.ticketNumber - b.ticketNumber),
    verifyPhase: params.verifyPhase ? { ...params.verifyPhase } : null,
  };
}

export function writeRunSummary(repoPath: string, summary: RunSummary): string {
  const logsDir = path.join(repoPath, SANDCASTLE_LOGS_SUBDIR);
  mkdirSync(logsDir, { recursive: true });
  const outPath = path.join(logsDir, RUN_SUMMARY_FILENAME);
  writeFileSync(outPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  return outPath;
}
