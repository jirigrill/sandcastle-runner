import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  captureVerificationEvidence,
  DEFAULT_VERIFICATION_TAIL_LINES,
  type VerificationCommandResult,
} from "../src/verification-evidence.js";

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "sandcastle-verify-evidence-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("captureVerificationEvidence", () => {
  it("persists small command outputs verbatim into separate files under .sandcastle/logs and formats status, path, and tail", () => {
    const repoPath = makeTempRepo();
    const results: VerificationCommandResult[] = [
      {
        command: "pnpm verify",
        logFileName: "spec-14-verify.log",
        exitCode: 0,
        stdout: "typecheck ok\nlint ok\n27 passed (27)\n",
        stderr: "",
      },
      {
        command: "pnpm test:e2e",
        logFileName: "spec-14-test-e2e.log",
        exitCode: 0,
        stdout: "Running 12 tests using 4 workers\n12 passed (4.2s)\n",
        stderr: "",
      },
    ];

    const { entries, formatted } = captureVerificationEvidence(repoPath, results);

    expect(entries).toHaveLength(2);
    expect(entries[0]?.relativeLogPath).toBe(path.join(".sandcastle", "logs", "spec-14-verify.log"));
    expect(entries[1]?.relativeLogPath).toBe(
      path.join(".sandcastle", "logs", "spec-14-test-e2e.log"),
    );

    expect(readFileSync(entries[0]!.logPath, "utf8")).toBe(
      "typecheck ok\nlint ok\n27 passed (27)\n",
    );
    expect(readFileSync(entries[1]!.logPath, "utf8")).toBe(
      "Running 12 tests using 4 workers\n12 passed (4.2s)\n",
    );

    expect(formatted).toContain("pnpm verify");
    expect(formatted).toContain("Exit code: 0");
    expect(formatted).toContain(".sandcastle/logs/spec-14-verify.log");
    expect(formatted).toContain("27 passed (27)");

    expect(formatted).toContain("pnpm test:e2e");
    expect(formatted).toContain(".sandcastle/logs/spec-14-test-e2e.log");
    expect(formatted).toContain("12 passed (4.2s)");
  });

  it("keeps each command's trailing summary lines independent when outputs exceed 1,000 lines", () => {
    const repoPath = makeTempRepo();
    const verifyLines = [
      ...Array.from({ length: 1200 }, (_, i) => `verify line ${i + 1}`),
      "VERIFY_FINAL_TOTAL: 142 passed (142)",
    ];
    const e2eLines = [
      ...Array.from({ length: 1500 }, (_, i) => `e2e verbose step ${i + 1}`),
      "E2E_FINAL_TOTAL: 48 passed (18.4s)",
    ];

    const verifyRaw = `${verifyLines.join("\n")}\n`;
    const e2eRaw = `${e2eLines.join("\n")}\n`;

    const { entries, formatted } = captureVerificationEvidence(repoPath, [
      {
        command: "pnpm verify",
        logFileName: "spec-14-verify.log",
        exitCode: 0,
        stdout: verifyRaw,
        stderr: "",
      },
      {
        command: "pnpm test:e2e",
        logFileName: "spec-14-test-e2e.log",
        exitCode: 1,
        stdout: e2eRaw,
        stderr: "E2E_STDERR_MARKER: 1 flaky spec\n",
      },
    ]);

    expect(readFileSync(entries[0]!.logPath, "utf8")).toBe(verifyRaw);
    expect(readFileSync(entries[1]!.logPath, "utf8")).toBe(
      `${e2eRaw}E2E_STDERR_MARKER: 1 flaky spec\n`,
    );

    expect(entries[0]!.truncated).toBe(true);
    expect(entries[1]!.truncated).toBe(true);
    expect(DEFAULT_VERIFICATION_TAIL_LINES).toBeGreaterThanOrEqual(25);
    expect(DEFAULT_VERIFICATION_TAIL_LINES).toBeLessThanOrEqual(30);

    // Neither command crowds out the other's trailing summary lines
    expect(formatted).toContain("VERIFY_FINAL_TOTAL: 142 passed (142)");
    expect(formatted).toContain("E2E_FINAL_TOTAL: 48 passed (18.4s)");
    expect(formatted).toContain("E2E_STDERR_MARKER: 1 flaky spec");
    expect(formatted).toContain("Exit code: 1");

    // Early lines are omitted from the bounded prompt tail
    expect(formatted).not.toContain("verify line 1\n");
    expect(formatted).not.toContain("e2e verbose step 1\n");
  });

  it("preserves full verbatim logs and independent trailing lines across arbitrary multi-command outputs", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 35 }),
        fc.array(fc.stringMatching(/^[a-z0-9 _:-]{1,30}$/), { minLength: 1, maxLength: 80 }),
        fc.array(fc.stringMatching(/^[a-z0-9 _:-]{1,30}$/), { minLength: 1, maxLength: 80 }),
        fc.integer({ min: 0, max: 2 }),
        fc.integer({ min: 0, max: 2 }),
        (tailLines, verifyLines, e2eLines, verifyCode, e2eCode) => {
          const repoPath = makeTempRepo();
          const verifyMarker = `VERIFY_END_${verifyLines.length}`;
          const e2eMarker = `E2E_END_${e2eLines.length}`;
          const verifyOut = `${[...verifyLines, verifyMarker].join("\n")}\n`;
          const e2eOut = `${[...e2eLines, e2eMarker].join("\r\n")}\r\n`;

          const { entries, formatted } = captureVerificationEvidence(
            repoPath,
            [
              {
                command: "pnpm verify",
                logFileName: "verify.log",
                exitCode: verifyCode,
                stdout: verifyOut,
                stderr: "",
              },
              {
                command: "pnpm test:e2e",
                logFileName: "e2e.log",
                exitCode: e2eCode,
                stdout: e2eOut,
                stderr: "",
              },
            ],
            { tailLines },
          );

          expect(readFileSync(entries[0]!.logPath, "utf8")).toBe(verifyOut);
          expect(readFileSync(entries[1]!.logPath, "utf8")).toBe(e2eOut);
          expect(entries[0]!.tailLines.split("\n").length).toBeLessThanOrEqual(tailLines);
          expect(entries[1]!.tailLines.split("\n").length).toBeLessThanOrEqual(tailLines);
          expect(formatted).toContain(verifyMarker);
          expect(formatted).toContain(e2eMarker);
          expect(formatted).toContain(`Exit code: ${verifyCode}`);
          expect(formatted).toContain(`Exit code: ${e2eCode}`);
        },
      ),
      { numRuns: 25 },
    );
  });
});
