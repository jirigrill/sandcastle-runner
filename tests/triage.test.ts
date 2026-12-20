import { readFileSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { PROMPTS_DIR } from "../src/sandbox.js";
import {
  PostFlightTriageSchema,
  PRE_FLIGHT_SIGNAL_NAMES,
  PreFlightTriageSchema,
  POST_FLIGHT_RISK_FLAG_NAMES,
  invokeTriageAdapter,
} from "../src/triage.js";

describe("System 1 triage schemas", () => {
  it("accepts complete pre-flight complexity signal payloads", () => {
    const signals = Object.fromEntries(PRE_FLIGHT_SIGNAL_NAMES.map((name) => [name, false]));
    const parsed = PreFlightTriageSchema.parse({
      signals,
      confidence: "high",
      rationale: "Small change",
    });
    expect(parsed.confidence).toBe("high");
    expect(parsed.signals.multiSubsystem).toBe(false);
  });

  it("rejects missing, non-boolean, or invalid-confidence pre-flight payloads", () => {
    const signals = Object.fromEntries(PRE_FLIGHT_SIGNAL_NAMES.map((name) => [name, false]));
    expect(PreFlightTriageSchema.safeParse({ signals, confidence: "certain" }).success).toBe(false);
    expect(
      PreFlightTriageSchema.safeParse({ signals: { ...signals, greenfield: "yes" }, confidence: "high" })
        .success,
    ).toBe(false);
    expect(
      PreFlightTriageSchema.safeParse({
        signals: { ...signals, multiSubsystem: undefined },
        confidence: "high",
      }).success,
    ).toBe(false);
  });

  it("accepts complete post-flight risk flag payloads and rejects malformed ones", () => {
    const riskFlags = Object.fromEntries(POST_FLIGHT_RISK_FLAG_NAMES.map((name) => [name, false]));
    expect(
      PostFlightTriageSchema.safeParse({ riskFlags, rationale: "Looks localized" }).success,
    ).toBe(true);
    expect(
      PostFlightTriageSchema.safeParse({ riskFlags: { ...riskFlags, changesPublicContract: 1 } })
        .success,
    ).toBe(false);
    expect(PostFlightTriageSchema.safeParse({ riskFlags: {} }).success).toBe(false);
  });

  it("PBT: any complete boolean flag record with valid confidence parses", () => {
    const boolRecord = fc.record(
      Object.fromEntries(PRE_FLIGHT_SIGNAL_NAMES.map((name) => [name, fc.boolean()])) as Record<
        (typeof PRE_FLIGHT_SIGNAL_NAMES)[number],
        fc.Arbitrary<boolean>
      >,
    );
    fc.assert(
      fc.property(
        boolRecord,
        fc.constantFrom("high", "medium", "low" as const),
        (signals, confidence) => {
          expect(PreFlightTriageSchema.safeParse({ signals, confidence }).success).toBe(true);
        },
      ),
      { numRuns: 50 },
    );

    const riskRecord = fc.record(
      Object.fromEntries(POST_FLIGHT_RISK_FLAG_NAMES.map((name) => [name, fc.boolean()])) as Record<
        (typeof POST_FLIGHT_RISK_FLAG_NAMES)[number],
        fc.Arbitrary<boolean>
      >,
    );
    fc.assert(
      fc.property(riskRecord, (riskFlags) => {
        expect(PostFlightTriageSchema.safeParse({ riskFlags }).success).toBe(true);
      }),
      { numRuns: 50 },
    );
  });
});

describe("invokeTriageAdapter", () => {
  it("returns parsed data on success", async () => {
    const signals = Object.fromEntries(PRE_FLIGHT_SIGNAL_NAMES.map((name) => [name, false]));
    const result = await invokeTriageAdapter(
      async () => ({ signals, confidence: "medium" }),
      PreFlightTriageSchema,
      1000,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.confidence).toBe("medium");
    }
  });

  it("returns parse error without throwing on malformed data", async () => {
    const result = await invokeTriageAdapter(
      async () => ({ nope: true }),
      PreFlightTriageSchema,
      1000,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.timedOut).toBe(false);
      expect(result.reason).toMatch(/parse error/i);
    }
  });

  it("aborts and times out hanging adapters, clearing its timer", async () => {
    let receivedSignal: AbortSignal | undefined;
    const result = await invokeTriageAdapter(
      (signal) => {
        receivedSignal = signal;
        return new Promise(() => {});
      },
      PreFlightTriageSchema,
      5,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.timedOut).toBe(true);
      expect(result.reason).toMatch(/timed out/i);
    }
    expect(receivedSignal?.aborted).toBe(true);
  });

  it("surfaces adapter errors as fail-closed results", async () => {
    const fn = vi.fn(async () => {
      throw new Error("network down");
    });
    const result = await invokeTriageAdapter(fn, PreFlightTriageSchema, 1000);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("network down");
      expect(result.timedOut).toBe(false);
    }
  });
});
describe("System 1 triage prompts", () => {
  it("contains the structured output tags and placeholders consumed by the adapter", () => {
    const preflight = readFileSync(
      path.join(PROMPTS_DIR, "triage-preflight-prompt.md"),
      "utf8",
    );
    expect(preflight).toContain("<triage>");
    expect(preflight).toContain("{{ISSUE_TITLE}}");
    expect(preflight).toContain("{{ISSUE_BODY}}");
    for (const signal of PRE_FLIGHT_SIGNAL_NAMES) {
      expect(preflight).toContain(signal);
    }

    const postflight = readFileSync(
      path.join(PROMPTS_DIR, "triage-postflight-prompt.md"),
      "utf8",
    );
    expect(postflight).toContain("<postflight>");
    expect(postflight).toContain("{{ISSUE_TITLE}}");
    expect(postflight).toContain("{{ISSUE_BODY}}");
    expect(postflight).toContain("{{DIFF}}");
    for (const flag of POST_FLIGHT_RISK_FLAG_NAMES) {
      expect(postflight).toContain(flag);
    }
  });
});
