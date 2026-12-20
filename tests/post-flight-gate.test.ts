import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import {
  evaluateLayer1Triggers,
  evaluatePostFlightGate,
  isSensitivePath,
} from "../src/post-flight-gate.js";
import {
  POST_FLIGHT_RISK_FLAG_NAMES,
  type PostFlightTriageInput,
  type TriageAdapter,
} from "../src/triage.js";

const issue = {
  title: "Fix small bug",
  body: "Fix the small bug in the feature.",
};

function makeRiskFlags(overrides: Record<string, boolean> = {}) {
  return Object.fromEntries(
    POST_FLIGHT_RISK_FLAG_NAMES.map((name) => [name, overrides[name] ?? false]),
  );
}

function makePostFlightAdapter(result: unknown): TriageAdapter {
  return {
    preFlight: vi.fn(async () => ({})),
    postFlight: vi.fn(async () => result),
  };
}

const baseGateParams = {
  diffStats: { changedLines: 10, changedFiles: 1 },
  changedFiles: ["src/feature.ts"],
  diff: "diff --git a/src/feature.ts b/src/feature.ts\n+fixed",
  issue,
  deterministicGateRetries: 0,
  escalateDiffLines: 150,
  escalateDiffFiles: 5,
  triageEnabled: true,
  triageShadow: false,
  timeoutMs: 1000,
};

describe("Layer 1 deterministic hard-escalation", () => {
  it("passes diffs within thresholds and with at most one deterministic gate retry", () => {
    expect(
      evaluateLayer1Triggers({
        diffStats: { changedLines: 150, changedFiles: 5 },
        changedFiles: ["src/feature.ts"],
        deterministicGateRetries: 1,
        escalateDiffLines: 150,
        escalateDiffFiles: 5,
      }),
    ).toEqual({ escalated: false, reason: null });
  });

  it("escalates on changed lines or files exceeding thresholds", () => {
    const lines = evaluateLayer1Triggers({
      diffStats: { changedLines: 151, changedFiles: 1 },
      changedFiles: ["src/feature.ts"],
      deterministicGateRetries: 0,
      escalateDiffLines: 150,
      escalateDiffFiles: 5,
    });
    expect(lines.escalated).toBe(true);
    expect(lines.reason).toMatch(/changed lines 151 > 150/i);

    const files = evaluateLayer1Triggers({
      diffStats: { changedLines: 10, changedFiles: 6 },
      changedFiles: ["a", "b", "c", "d", "e", "f"],
      deterministicGateRetries: 0,
      escalateDiffLines: 150,
      escalateDiffFiles: 5,
    });
    expect(files.escalated).toBe(true);
    expect(files.reason).toMatch(/changed files 6 > 5/i);
  });

  it("escalates when more than one deterministic gate retry round occurred", () => {
    expect(
      evaluateLayer1Triggers({
        diffStats: { changedLines: 10, changedFiles: 1 },
        changedFiles: ["src/feature.ts"],
        deterministicGateRetries: 2,
        escalateDiffLines: 150,
        escalateDiffFiles: 5,
      }),
    ).toEqual({
      escalated: true,
      reason: expect.stringMatching(/deterministic gate retries 2 > 1/i),
    });
  });

  it("fails closed when diff stats are unavailable", () => {
    const result = evaluateLayer1Triggers({
      diffStats: null,
      changedFiles: [],
      deterministicGateRetries: 0,
      escalateDiffLines: 150,
      escalateDiffFiles: 5,
    });
    expect(result.escalated).toBe(true);
    expect(result.reason).toMatch(/diff stats/i);
  });

  it("escalates on every sensitive and guardrail path category", () => {
    const sensitive = [
      "src/auth/session.ts",
      "src/security/guard.ts",
      "src/crypto/hash.ts",
      "src/billing/invoice.ts",
      "src/permissions/check.ts",
      "migrations/001_add_users.sql",
      "src/sandbox.ts",
      ".github/workflows/ci.yml",
      "eslint.config.mjs",
      ".eslintrc.json",
      "tsconfig.json",
      "tsconfig.build.json",
      "vitest.config.ts",
      "package.json",
      "pnpm-lock.yaml",
      "package-lock.json",
      "yarn.lock",
    ];
    for (const file of sensitive) {
      expect(isSensitivePath(file)).toBe(true);
      const result = evaluateLayer1Triggers({
        diffStats: { changedLines: 1, changedFiles: 1 },
        changedFiles: [file],
        deterministicGateRetries: 0,
        escalateDiffLines: 150,
        escalateDiffFiles: 5,
      });
      expect(result.escalated).toBe(true);
      expect(result.reason).toContain(file);
    }

    expect(isSensitivePath("src/feature.ts")).toBe(false);
    expect(isSensitivePath("src/author.ts")).toBe(false);
    expect(isSensitivePath("docs/readme.md")).toBe(false);
  });
});

describe("Layer 2 fail-closed System 1 risk checklist", () => {
  it("feeds only raw diff and issue text and ships when every risk flag is false", async () => {
    const adapter = makePostFlightAdapter({ riskFlags: makeRiskFlags(), rationale: "Localized" });
    const decision = await evaluatePostFlightGate({
      ...baseGateParams,
      triageAdapter: adapter,
    });

    expect(decision).toEqual({
      escalated: false,
      reason: null,
      riskFlags: [],
      shadowVote: "ship",
      shouldRunVerifier: false,
      layer: 2,
    });
    expect(adapter.postFlight).toHaveBeenCalledTimes(1);
    const callInput = vi.mocked(adapter.postFlight).mock.calls[0]![0] as PostFlightTriageInput;
    expect(callInput).toEqual({
      issueTitle: issue.title,
      issueBody: issue.body,
      diff: baseGateParams.diff,
    });
    expect(Object.keys(callInput).sort()).toEqual(["diff", "issueBody", "issueTitle"]);
  });

  it("escalates on any true risk flag and reports the flag names", async () => {
    const adapter = makePostFlightAdapter({
      riskFlags: makeRiskFlags({ changesErrorHandlingOrRetries: true }),
    });
    const decision = await evaluatePostFlightGate({ ...baseGateParams, triageAdapter: adapter });
    expect(decision.escalated).toBe(true);
    expect(decision.shouldRunVerifier).toBe(true);
    expect(decision.riskFlags).toEqual(["changesErrorHandlingOrRetries"]);
    expect(decision.shadowVote).toBe("escalate");
    expect(decision.reason).toContain("changesErrorHandlingOrRetries");
  });

  it("fails closed on parse errors, adapter errors, and timeouts", async () => {
    const malformed = await evaluatePostFlightGate({
      ...baseGateParams,
      triageAdapter: makePostFlightAdapter({ riskFlags: { changesPublicContract: true } }),
    });
    expect(malformed.escalated).toBe(true);
    expect(malformed.shouldRunVerifier).toBe(true);
    expect(malformed.shadowVote).toBe("escalate");
    expect(malformed.reason).toMatch(/parse error|failed closed/i);

    const throwing: TriageAdapter = {
      preFlight: vi.fn(async () => ({})),
      postFlight: vi.fn(async () => {
        throw new Error("provider unavailable");
      }),
    };
    const errored = await evaluatePostFlightGate({ ...baseGateParams, triageAdapter: throwing });
    expect(errored.escalated).toBe(true);
    expect(errored.reason).toContain("provider unavailable");

    const hanging: TriageAdapter = {
      preFlight: vi.fn(async () => ({})),
      postFlight: vi.fn(() => new Promise(() => {})),
    };
    const timedOut = await evaluatePostFlightGate({
      ...baseGateParams,
      triageAdapter: hanging,
      timeoutMs: 5,
    });
    expect(timedOut.escalated).toBe(true);
    expect(timedOut.reason).toMatch(/timed out/i);
  });

  it("skips Layer 2 when Layer 1 escalates", async () => {
    const adapter = makePostFlightAdapter({ riskFlags: makeRiskFlags() });
    const decision = await evaluatePostFlightGate({
      ...baseGateParams,
      diffStats: { changedLines: 200, changedFiles: 1 },
      triageAdapter: adapter,
    });
    expect(decision.layer).toBe(1);
    expect(decision.escalated).toBe(true);
    expect(decision.shouldRunVerifier).toBe(true);
    expect(decision.shadowVote).toBeNull();
    expect(adapter.postFlight).not.toHaveBeenCalled();
  });

  it("skips Layer 2 when triage is disabled and follows shadow mode for verification", async () => {
    const adapter = makePostFlightAdapter({ riskFlags: makeRiskFlags() });
    const shadow = await evaluatePostFlightGate({
      ...baseGateParams,
      triageEnabled: false,
      triageShadow: true,
      triageAdapter: adapter,
    });
    expect(shadow).toEqual({
      escalated: false,
      reason: null,
      riskFlags: [],
      shadowVote: null,
      shouldRunVerifier: true,
      layer: null,
    });

    const nonShadow = await evaluatePostFlightGate({
      ...baseGateParams,
      triageEnabled: false,
      triageShadow: false,
      triageAdapter: adapter,
    });
    expect(nonShadow.shouldRunVerifier).toBe(false);
    expect(adapter.postFlight).not.toHaveBeenCalled();
  });
});

describe("PostFlightGate shadow mode", () => {
  it("logs Layer 2 ship vote but still runs System 2 Verifier in shadow mode", async () => {
    const adapter = makePostFlightAdapter({ riskFlags: makeRiskFlags() });
    const decision = await evaluatePostFlightGate({
      ...baseGateParams,
      triageShadow: true,
      triageAdapter: adapter,
    });
    expect(decision).toEqual({
      escalated: false,
      reason: null,
      riskFlags: [],
      shadowVote: "ship",
      shouldRunVerifier: true,
      layer: 2,
    });
  });

  it("runs System 2 Verifier on Layer 2 escalate regardless of shadow mode", async () => {
    const adapter = makePostFlightAdapter({
      riskFlags: makeRiskFlags({ scopeCreepOrUnrequestedRefactor: true }),
    });
    const decision = await evaluatePostFlightGate({
      ...baseGateParams,
      triageShadow: true,
      triageAdapter: adapter,
    });
    expect(decision.escalated).toBe(true);
    expect(decision.shadowVote).toBe("escalate");
    expect(decision.shouldRunVerifier).toBe(true);
    expect(decision.riskFlags).toEqual(["scopeCreepOrUnrequestedRefactor"]);
  });
});

describe("PostFlightGate properties", () => {
  it("PBT: Layer 2 escalation and verifier invocation match boolean flags and shadow mode", async () => {
    const flagsArb = fc.record(
      Object.fromEntries(POST_FLIGHT_RISK_FLAG_NAMES.map((name) => [name, fc.boolean()])) as Record<
        (typeof POST_FLIGHT_RISK_FLAG_NAMES)[number],
        fc.Arbitrary<boolean>
      >,
    );
    await fc.assert(
      fc.asyncProperty(flagsArb, fc.boolean(), async (riskFlags, triageShadow) => {
        const adapter = makePostFlightAdapter({ riskFlags });
        const decision = await evaluatePostFlightGate({
          ...baseGateParams,
          triageShadow,
          triageAdapter: adapter,
        });
        const trueFlags = POST_FLIGHT_RISK_FLAG_NAMES.filter((name) => riskFlags[name]);
        expect(decision.escalated).toBe(trueFlags.length > 0);
        expect(decision.riskFlags).toEqual(trueFlags);
        expect(decision.shadowVote).toBe(trueFlags.length > 0 ? "escalate" : "ship");
        expect(decision.shouldRunVerifier).toBe(trueFlags.length > 0 || triageShadow);
        expect(decision.layer).toBe(2);
      }),
      { numRuns: 50 },
    );
  });

  it("PBT: Layer 1 trigger matches the deterministic threshold formula", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 1, max: 300 }),
        fc.integer({ min: 1, max: 20 }),
        fc.boolean(),
        (changedLines, changedFiles, retries, maxLines, maxFiles, sensitive) => {
          const changedFilesList = Array.from({ length: changedFiles }, (_, idx) =>
            sensitive && idx === 0 ? "src/auth/session.ts" : `src/file-${idx}.ts`,
          );
          const result = evaluateLayer1Triggers({
            diffStats: { changedLines, changedFiles },
            changedFiles: changedFilesList,
            deterministicGateRetries: retries,
            escalateDiffLines: maxLines,
            escalateDiffFiles: maxFiles,
          });
          const expected =
            changedLines > maxLines ||
            changedFiles > maxFiles ||
            retries > 1 ||
            (sensitive && changedFiles > 0);
          expect(result.escalated).toBe(expected);
        },
      ),
      { numRuns: 100 },
    );
  });
});
