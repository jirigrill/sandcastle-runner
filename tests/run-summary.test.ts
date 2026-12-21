import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  RUN_SUMMARY_FILENAME,
  SANDCASTLE_LOGS_SUBDIR,
  type VerifyLensSummary,
  buildRunSummary,
  writeRunSummary,
} from "../src/run-summary.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sandcastle-summary-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const BASE_SPEC = {
  number: 30,
  title: "Thin v2",
  url: "https://github.com/owner/repo/issues/30",
  repoSlug: "owner/repo",
  isStandalone: false,
} as const;

const BASE_CONFIG = {
  builderModel: "opencode-go/deepseek-v4.1-flash#high",
  verifierModel: "opencode-go/qwen3.8-flash#xhigh",
  verifierMode: "auto",
  verifyCommand: "pnpm verify",
  allowWeb: true,
  maxVerifyRounds: 3,
  maxGateRetries: 3,
} as const;

describe("run-summary", () => {
  it("builds and writes a sorted success RunSummary to .sandcastle/logs/run-summary.json", () => {
    const repo = makeTempDir();
    const summary = buildRunSummary({
      spec: BASE_SPEC,
      config: BASE_CONFIG,
      status: "success",
      durationMs: 12_345.6,
      prUrl: "https://github.com/owner/repo/pull/99",
      tickets: [
        { ticketNumber: 32, title: "Pipeline", status: "completed", durationMs: 5000.2, gateRetries: 1 },
        { ticketNumber: 31, title: "Core", status: "completed", durationMs: 4000.8, gateRetries: 0 },
      ],
      verifyPhase: {
        rounds: 1,
        approved: true,
        blockingIssuesRemaining: 0,
        mode: "single",
        lenses: [{ name: "single", approved: true, blockingIssuesCount: 0 }],
      },
    });

    const outPath = writeRunSummary(repo, summary);
    expect(outPath).toBe(path.join(repo, SANDCASTLE_LOGS_SUBDIR, RUN_SUMMARY_FILENAME));
    const raw = readFileSync(outPath, "utf8");
    expect(raw.endsWith("\n")).toBe(true);

    const parsed = JSON.parse(raw);
    expect(parsed.status).toBe("success");
    expect(parsed.durationMs).toBe(12_346);
    expect(parsed.error).toBeNull();
    expect(parsed.prUrl).toBe("https://github.com/owner/repo/pull/99");
    expect(parsed.config.verifierMode).toBe("auto");
    expect(parsed.tickets.map((t: { ticketNumber: number }) => t.ticketNumber)).toEqual([31, 32]);
    expect(parsed.verifyPhase).toEqual({
      rounds: 1,
      approved: true,
      blockingIssuesRemaining: 0,
      mode: "single",
      lenses: [{ name: "single", approved: true, blockingIssuesCount: 0 }],
    });
  });

  it("defensively clones verifyPhase.lenses and preserves parallel per-lens telemetry (PBT)", () => {
    const lensArb = fc.record({
      name: fc.constantFrom("single" as const, "correctness" as const, "quality" as const),
      approved: fc.boolean(),
      blockingIssuesCount: fc.nat({ max: 20 }),
    });

    fc.assert(
      fc.property(
        fc.constantFrom("auto" as const, "single" as const, "parallel" as const),
        fc.constantFrom("single" as const, "parallel" as const),
        fc.array(lensArb, { minLength: 1, maxLength: 3 }),
        (verifierMode, mode, lenses) => {
          const inputLenses: VerifyLensSummary[] = lenses.map((l) => ({ ...l }));
          const expected = lenses.map((l) => ({ ...l }));
          const summary = buildRunSummary({
            spec: BASE_SPEC,
            config: { ...BASE_CONFIG, verifierMode },
            status: "success",
            durationMs: 100,
            tickets: [],
            verifyPhase: {
              rounds: 1,
              approved: expected.every((l) => l.approved),
              blockingIssuesRemaining: expected.reduce((acc, l) => acc + l.blockingIssuesCount, 0),
              mode,
              lenses: inputLenses,
            },
          });

          // Mutate caller-owned array and first element after building summary
          inputLenses.push({ name: "quality", approved: false, blockingIssuesCount: 99 });
          if (inputLenses[0]) {
            (inputLenses[0] as { blockingIssuesCount: number }).blockingIssuesCount = 999;
          }

          expect(summary.config.verifierMode).toBe(verifierMode);
          expect(summary.verifyPhase?.mode).toBe(mode);
          expect(summary.verifyPhase?.lenses).toEqual(expected);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("emits a failure RunSummary with normalized durations and null verifyPhase when aborted", () => {
    const repo = makeTempDir();
    const summary = buildRunSummary({
      spec: BASE_SPEC,
      config: BASE_CONFIG,
      status: "failed",
      durationMs: -50,
      error: "DeterministicGate failed after 3 retries",
      tickets: [
        { ticketNumber: 31, title: "Core", status: "failed", durationMs: Number.NaN, gateRetries: 3 },
        { ticketNumber: 32, title: "Pipeline", status: "skipped", durationMs: 0, gateRetries: 0 },
      ],
    });

    const outPath = writeRunSummary(repo, summary);
    const parsed = JSON.parse(readFileSync(outPath, "utf8"));
    expect(parsed.status).toBe("failed");
    expect(parsed.durationMs).toBe(0);
    expect(parsed.error).toBe("DeterministicGate failed after 3 retries");
    expect(parsed.prUrl).toBeNull();
    expect(parsed.verifyPhase).toBeNull();
    expect(parsed.tickets[0].durationMs).toBe(0);
  });
});
