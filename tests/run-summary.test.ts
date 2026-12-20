import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  RUN_SUMMARY_FILENAME,
  SANDCASTLE_LOGS_SUBDIR,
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
      verifyPhase: { rounds: 1, approved: true, blockingIssuesRemaining: 0 },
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
    expect(parsed.tickets.map((t: { ticketNumber: number }) => t.ticketNumber)).toEqual([31, 32]);
    expect(parsed.verifyPhase).toEqual({ rounds: 1, approved: true, blockingIssuesRemaining: 0 });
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
