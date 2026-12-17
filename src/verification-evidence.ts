import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const DEFAULT_VERIFICATION_TAIL_LINES = 30;
export const SANDCASTLE_LOGS_SUBDIR = path.join(".sandcastle", "logs");

export interface VerificationCommandResult {
  readonly command: string;
  readonly logFileName: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface PersistedVerificationEvidence {
  readonly command: string;
  readonly exitCode: number;
  readonly logPath: string;
  readonly relativeLogPath: string;
  readonly totalLines: number;
  readonly tailLines: string;
  readonly truncated: boolean;
}

export interface CaptureVerificationEvidenceOptions {
  readonly tailLines?: number;
}

export interface CapturedVerificationEvidence {
  readonly entries: readonly PersistedVerificationEvidence[];
  readonly formatted: string;
}

function combineCommandOutput(stdout: string, stderr: string): string {
  if (stdout.length === 0) {
    return stderr;
  }
  if (stderr.length === 0) {
    return stdout;
  }
  return stdout.endsWith("\n") ? `${stdout}${stderr}` : `${stdout}\n${stderr}`;
}

function extractTailLines(
  rawOutput: string,
  maxLines: number,
): { totalLines: number; tailLines: string; truncated: boolean } {
  const normalized = rawOutput.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  const totalLines = lines.length;
  const truncated = totalLines > maxLines;
  const selected = truncated ? lines.slice(-maxLines) : lines;
  return {
    totalLines,
    tailLines: selected.join("\n"),
    truncated,
  };
}

export function persistVerificationCommandOutput(
  repoPath: string,
  result: VerificationCommandResult,
  options?: CaptureVerificationEvidenceOptions,
): PersistedVerificationEvidence {
  const maxLines = options?.tailLines ?? DEFAULT_VERIFICATION_TAIL_LINES;
  const logsDir = path.join(repoPath, SANDCASTLE_LOGS_SUBDIR);
  mkdirSync(logsDir, { recursive: true });

  const logPath = path.join(logsDir, result.logFileName);
  const relativeLogPath = path.join(SANDCASTLE_LOGS_SUBDIR, result.logFileName);
  const rawOutput = combineCommandOutput(result.stdout, result.stderr);

  writeFileSync(logPath, rawOutput, "utf8");

  const { totalLines, tailLines, truncated } = extractTailLines(rawOutput, maxLines);

  return {
    command: result.command,
    exitCode: result.exitCode,
    logPath,
    relativeLogPath,
    totalLines,
    tailLines,
    truncated,
  };
}

export function formatVerificationEvidence(
  entries: readonly PersistedVerificationEvidence[],
): string {
  if (entries.length === 0) {
    return "(no verification commands ran)";
  }

  return entries
    .map((entry) => {
      const statusLabel = entry.exitCode === 0 ? "PASS" : "FAIL";
      const displayPath = entry.relativeLogPath.split(path.sep).join("/");
      const lineSummary = entry.truncated
        ? `${entry.totalLines} lines; showing last ${entry.tailLines.split("\n").length} lines`
        : `${entry.totalLines} lines`;
      const body = entry.tailLines.length > 0 ? entry.tailLines : "(no output)";

      return [
        `### \`${entry.command}\``,
        `- Exit code: ${entry.exitCode} (${statusLabel})`,
        `- Full log: \`${displayPath}\` (${lineSummary})`,
        "",
        "```text",
        body,
        "```",
      ].join("\n");
    })
    .join("\n\n");
}

export function captureVerificationEvidence(
  repoPath: string,
  results: readonly VerificationCommandResult[],
  options?: CaptureVerificationEvidenceOptions,
): CapturedVerificationEvidence {
  const entries = results.map((result) =>
    persistVerificationCommandOutput(repoPath, result, options),
  );
  return {
    entries,
    formatted: formatVerificationEvidence(entries),
  };
}
