import type { ResolvedExecutionMode, RunnerMode } from "./config.js";
import type { TicketNode } from "./github.js";
import {
  PRE_FLIGHT_SIGNAL_NAMES,
  PreFlightTriageSchema,
  invokeTriageAdapter,
  type PreFlightTriage,
  type PreFlightTriageInput,
  type TriageAdapter,
} from "./triage.js";

export interface RouteExecutionModeParams {
  readonly mode: RunnerMode;
  readonly tickets: readonly TicketNode[];
  readonly ticketNumber?: number;
  readonly triageEnabled: boolean;
  readonly triageAdapter?: TriageAdapter | null;
  readonly triageInput?: PreFlightTriageInput;
  readonly triageTimeoutMs?: number;
}

export function effectiveTicketCount(
  tickets: readonly TicketNode[],
  ticketNumber?: number,
): number {
  if (ticketNumber !== undefined) {
    return tickets.filter((ticket) => ticket.number === ticketNumber).length;
  }
  return tickets.length;
}

export function evaluatePreFlightTriage(result: PreFlightTriage): ResolvedExecutionMode {
  const trueSignals = PRE_FLIGHT_SIGNAL_NAMES.filter((name) => result.signals[name]);
  if (trueSignals.length >= 2) {
    return {
      executionMode: "subagents",
      modeReason: `auto: pre-flight triage flagged ${trueSignals.length} complexity signals (${trueSignals.join(", ")}); routing to subagents`,
    };
  }
  if (result.confidence === "low") {
    return {
      executionMode: "subagents",
      modeReason: "auto: pre-flight triage confidence low; routing to subagents",
    };
  }
  return {
    executionMode: "direct",
    modeReason: `auto: single-ticket task cleared pre-flight triage (confidence ${result.confidence})`,
  };
}

export async function resolveExecutionMode(
  params: RouteExecutionModeParams,
): Promise<ResolvedExecutionMode> {
  const { mode, tickets, ticketNumber, triageEnabled, triageAdapter, triageInput } = params;

  if (mode === "direct") {
    return { executionMode: "direct", modeReason: "configured mode: direct" };
  }
  if (mode === "subagents") {
    return { executionMode: "subagents", modeReason: "configured mode: subagents" };
  }
  if (mode === "worktrees") {
    return { executionMode: "worktrees", modeReason: "configured mode: worktrees" };
  }

  const ticketCount = effectiveTicketCount(tickets, ticketNumber);
  if (ticketCount >= 2) {
    return {
      executionMode: "subagents",
      modeReason: `auto: multi-ticket Spec (${ticketCount} tickets) routed to subagents`,
    };
  }

  if (!triageEnabled) {
    return {
      executionMode: "direct",
      modeReason: "auto: single-ticket task routed to direct (pre-flight triage disabled)",
    };
  }

  if (triageAdapter === undefined || triageAdapter === null || triageInput === undefined) {
    return {
      executionMode: "subagents",
      modeReason:
        "auto: pre-flight triage unavailable; failing closed to subagents",
    };
  }

  const result = await invokeTriageAdapter(
    (signal) => triageAdapter.preFlight(triageInput, { signal }),
    PreFlightTriageSchema,
    params.triageTimeoutMs,
  );

  if (!result.ok) {
    return {
      executionMode: "subagents",
      modeReason: `auto: pre-flight triage failed closed (${result.reason}); routing to subagents`,
    };
  }

  return evaluatePreFlightTriage(result.value);
}
