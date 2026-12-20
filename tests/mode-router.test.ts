import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { TicketNode } from "../src/github.js";
import {
  effectiveTicketCount,
  evaluatePreFlightTriage,
  resolveExecutionMode,
} from "../src/mode-router.js";
import {
  PRE_FLIGHT_SIGNAL_NAMES,
  type PreFlightTriage,
  type PreFlightTriageInput,
  type TriageAdapter,
} from "../src/triage.js";

function makeTicket(number = 24): TicketNode {
  return {
    number,
    title: "Default auto router",
    body: "Implement pre-flight triage routing.",
    url: `https://github.com/example/repo/issues/${number}`,
    state: "OPEN",
    blockedBy: [],
  };
}

const triageInput: PreFlightTriageInput = {
  issueTitle: "Default auto router",
  issueBody: "Implement pre-flight triage routing.",
};

function makeTriage(overrides: Partial<PreFlightTriage> = {}): PreFlightTriage {
  return {
    signals: {
      multiSubsystem: false,
      greenfield: false,
      externalApiOrAuth: false,
      schemaOrMigration: false,
      concurrencyOrTimers: false,
      ambiguousAcceptanceCriteria: false,
    },
    confidence: "high",
    rationale: "Small localized change.",
    ...overrides,
  };
}

function makeAdapter(result: unknown): TriageAdapter {
  return {
    preFlight: vi.fn(async () => result),
    postFlight: vi.fn(async () => ({ riskFlags: {}, rationale: "unused" })),
  };
}

describe("mode router", () => {
  it("honors explicit modes and never auto-selects worktrees", async () => {
    const multiTickets = [makeTicket(1), makeTicket(2)];
    expect(
      await resolveExecutionMode({ mode: "direct", tickets: multiTickets, triageEnabled: false }),
    ).toEqual({ executionMode: "direct", modeReason: "configured mode: direct" });
    expect(
      await resolveExecutionMode({ mode: "subagents", tickets: multiTickets, triageEnabled: false }),
    ).toEqual({ executionMode: "subagents", modeReason: "configured mode: subagents" });
    expect(
      await resolveExecutionMode({ mode: "worktrees", tickets: multiTickets, triageEnabled: false }),
    ).toEqual({ executionMode: "worktrees", modeReason: "configured mode: worktrees" });
  });

  it("routes multi-ticket Specs directly to subagents without calling triage", async () => {
    const adapter = makeAdapter(makeTriage());
    const routed = await resolveExecutionMode({
      mode: "auto",
      tickets: [makeTicket(1), makeTicket(2)],
      triageEnabled: true,
      triageAdapter: adapter,
      triageInput,
    });

    expect(routed.executionMode).toBe("subagents");
    expect(routed.modeReason).toMatch(/multi-ticket/i);
    expect(adapter.preFlight).not.toHaveBeenCalled();
  });

  it("routes single-ticket and standalone Specs to direct when triage is disabled", async () => {
    const adapter = makeAdapter(makeTriage({ confidence: "low" }));
    for (const tickets of [[makeTicket(24)], [makeTicket(1), makeTicket(2)]]) {
      const routed = await resolveExecutionMode({
        mode: "auto",
        tickets,
        ticketNumber: tickets.length > 1 ? 2 : undefined,
        triageEnabled: false,
        triageAdapter: adapter,
        triageInput,
      });
      expect(routed.executionMode).toBe("direct");
      expect(adapter.preFlight).not.toHaveBeenCalled();
    }
  });

  it("treats --ticket on a multi-ticket Spec as a single effective ticket subject to triage", async () => {
    const tickets = [makeTicket(1), makeTicket(2)];
    expect(effectiveTicketCount(tickets, 2)).toBe(1);
    expect(effectiveTicketCount(tickets, undefined)).toBe(2);

    const adapter = makeAdapter(
      makeTriage({
        signals: { ...makeTriage().signals, schemaOrMigration: true, multiSubsystem: true },
      }),
    );
    const routed = await resolveExecutionMode({
      mode: "auto",
      tickets,
      ticketNumber: 2,
      triageEnabled: true,
      triageAdapter: adapter,
      triageInput,
    });
    expect(routed.executionMode).toBe("subagents");
    expect(adapter.preFlight).toHaveBeenCalledTimes(1);
  });

  it("routes to direct when pre-flight triage finds fewer than two signals and non-low confidence", async () => {
    const adapter = makeAdapter(
      makeTriage({
        signals: { ...makeTriage().signals, multiSubsystem: true },
        confidence: "medium",
      }),
    );
    const routed = await resolveExecutionMode({
      mode: "auto",
      tickets: [makeTicket(24)],
      triageEnabled: true,
      triageAdapter: adapter,
      triageInput,
    });
    expect(routed.executionMode).toBe("direct");
    expect(routed.modeReason).toMatch(/cleared pre-flight triage/i);
    expect(adapter.preFlight).toHaveBeenCalledWith(triageInput, { signal: expect.any(AbortSignal) });
  });

  it("routes to subagents when triage flags two or more complexity signals or low confidence", async () => {
    const twoSignals = makeAdapter(
      makeTriage({
        signals: {
          ...makeTriage().signals,
          externalApiOrAuth: true,
          ambiguousAcceptanceCriteria: true,
        },
      }),
    );
    const routedTwo = await resolveExecutionMode({
      mode: "auto",
      tickets: [makeTicket(24)],
      triageEnabled: true,
      triageAdapter: twoSignals,
      triageInput,
    });
    expect(routedTwo.executionMode).toBe("subagents");
    expect(routedTwo.modeReason).toContain("externalApiOrAuth");
    expect(routedTwo.modeReason).toContain("ambiguousAcceptanceCriteria");

    const lowConfidence = makeAdapter(makeTriage({ confidence: "low" }));
    const routedLow = await resolveExecutionMode({
      mode: "auto",
      tickets: [makeTicket(24)],
      triageEnabled: true,
      triageAdapter: lowConfidence,
      triageInput,
    });
    expect(routedLow.executionMode).toBe("subagents");
    expect(routedLow.modeReason).toMatch(/confidence low/i);
  });

  it("fails closed to subagents on triage error, timeout, or malformed payload", async () => {
    const errorAdapter: TriageAdapter = {
      preFlight: vi.fn(async () => {
        throw new Error("provider exploded");
      }),
      postFlight: vi.fn(async () => ({})),
    };
    const errored = await resolveExecutionMode({
      mode: "auto",
      tickets: [makeTicket(24)],
      triageEnabled: true,
      triageAdapter: errorAdapter,
      triageInput,
    });
    expect(errored.executionMode).toBe("subagents");
    expect(errored.modeReason).toMatch(/provider exploded/);

    const hangingAdapter: TriageAdapter = {
      preFlight: vi.fn(() => new Promise(() => {})),
      postFlight: vi.fn(async () => ({})),
    };
    const timedOut = await resolveExecutionMode({
      mode: "auto",
      tickets: [makeTicket(24)],
      triageEnabled: true,
      triageAdapter: hangingAdapter,
      triageInput,
      triageTimeoutMs: 5,
    });
    expect(timedOut.executionMode).toBe("subagents");
    expect(timedOut.modeReason).toMatch(/timed out/i);

    const malformed = await resolveExecutionMode({
      mode: "auto",
      tickets: [makeTicket(24)],
      triageEnabled: true,
      triageAdapter: makeAdapter({ signals: { multiSubsystem: true }, confidence: "high" }),
      triageInput,
    });
    expect(malformed.executionMode).toBe("subagents");
    expect(malformed.modeReason).toMatch(/parse error|failed closed/i);
  });

  it("evaluates the boundary between one and two complexity signals deterministically", () => {
    for (const signal of PRE_FLIGHT_SIGNAL_NAMES) {
      const signals = { ...makeTriage().signals, [signal]: true };
      expect(evaluatePreFlightTriage(makeTriage({ signals })).executionMode).toBe("direct");
      const second = PRE_FLIGHT_SIGNAL_NAMES.find((name) => name !== signal)!;
      expect(
        evaluatePreFlightTriage(
          makeTriage({ signals: { ...signals, [second]: true } }),
        ).executionMode,
      ).toBe("subagents");
    }
  });

  it("PBT: auto routing obeys ticket-count, signal-count, and confidence rules", async () => {
    const signalArb = fc.record({
      multiSubsystem: fc.boolean(),
      greenfield: fc.boolean(),
      externalApiOrAuth: fc.boolean(),
      schemaOrMigration: fc.boolean(),
      concurrencyOrTimers: fc.boolean(),
      ambiguousAcceptanceCriteria: fc.boolean(),
    });
    const confidenceArb = fc.constantFrom("high", "medium", "low" as const);

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        signalArb,
        confidenceArb,
        async (ticketCount, signals, confidence) => {
          const tickets = Array.from({ length: ticketCount }, (_, idx) => makeTicket(idx + 1));
          const adapter = makeAdapter(makeTriage({ signals, confidence }));
          const routed = await resolveExecutionMode({
            mode: "auto",
            tickets,
            triageEnabled: true,
            triageAdapter: adapter,
            triageInput,
          });
          if (ticketCount >= 2) {
            expect(routed.executionMode).toBe("subagents");
            expect(adapter.preFlight).not.toHaveBeenCalled();
            return;
          }
          const trueCount = Object.values(signals).filter(Boolean).length;
          const expected =
            trueCount >= 2 || confidence === "low" ? "subagents" : "direct";
          expect(routed.executionMode).toBe(expected);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("lets explicit modes override auto even when triage would escalate", async () => {
    const adapter = makeAdapter(makeTriage({ confidence: "low" }));
    for (const mode of ["direct", "subagents", "worktrees"] as const) {
      const routed = await resolveExecutionMode({
        mode,
        tickets: [makeTicket(24)],
        triageEnabled: true,
        triageAdapter: adapter,
        triageInput,
      });
      expect(routed.executionMode).toBe(mode);
    }
    expect(adapter.preFlight).not.toHaveBeenCalled();
  });

  it("routes a --ticket filtered Spec to direct when triage clears", async () => {
    const adapter = makeAdapter(makeTriage({ confidence: "high" }));
    const routed = await resolveExecutionMode({
      mode: "auto",
      tickets: [makeTicket(1), makeTicket(2)],
      ticketNumber: 2,
      triageEnabled: true,
      triageAdapter: adapter,
      triageInput,
    });
    expect(routed.executionMode).toBe("direct");
    expect(adapter.preFlight).toHaveBeenCalledTimes(1);
  });
});
