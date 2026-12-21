import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { DEFAULT_VERIFY_COMMAND } from "./config.js";

const execFileAsync = promisify(execFile);

export const MAX_GATE_FEEDBACK_BYTES = 8_192;
export const GATE_FAILURE_LOG_REL = ".sandcastle/logs/deterministic-gate-failure.log";

export interface ExecResult { readonly stdout: string; readonly stderr: string; readonly exitCode: number; }
export interface PreparedBranch { readonly branch: string; readonly baseSha: string; readonly headSha: string; }

export async function execCmd(cmd: string, args: readonly string[], cwd: string): Promise<ExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, [...args], { cwd, maxBuffer: 20 * 1024 * 1024 });
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    if (typeof err === "object" && err !== null) {
      const e = err as { stdout?: unknown; stderr?: unknown; code?: unknown };
      const stdout = typeof e.stdout === "string" ? e.stdout : "";
      const stderr = typeof e.stderr === "string" ? e.stderr : err instanceof Error ? err.message : String(err);
      return { stdout, stderr, exitCode: typeof e.code === "number" ? e.code : 1 };
    }
    return { stdout: "", stderr: String(err), exitCode: 1 };
  }
}

export async function execShell(command: string, cwd: string): Promise<ExecResult> {
  return execCmd("sh", ["-lc", command], cwd);
}

export async function mustExec(cmd: string, args: readonly string[], cwd: string): Promise<string> {
  const res = await execCmd(cmd, args, cwd);
  if (res.exitCode !== 0) throw new Error(`Command failed (${cmd} ${args.join(" ")}):\n${res.stderr || res.stdout}`);
  return res.stdout.trim();
}

export function isDirtyStatusIgnoringSandcastle(porcelain: string): string {
  return porcelain
    .split("\n")
    .filter((line) => {
      if (line.trim().length === 0) return false;
      const file = line.slice(3).trim();
      return file !== ".sandcastle" && !file.startsWith(".sandcastle/");
    })
    .join("\n");
}

export function parseCompletedTicketNumbers(commitSubjects: readonly string[], ticketNumbers: readonly number[]): Set<number> {
  const joined = commitSubjects.join("\n");
  return new Set(ticketNumbers.filter((n) => new RegExp(`#${n}(?!\\d)`).test(joined)));
}

export function parseDiffStatChangedLines(diffStat: string): number {
  const lines = diffStat
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!/^\d+\s+files?\s+changed\b/.test(line)) continue;
    const insertions = Number(line.match(/(\d+)\s+insertions?\(\+\)/)?.[1] ?? 0);
    const deletions = Number(line.match(/(\d+)\s+deletions?\(-\)/)?.[1] ?? 0);
    return insertions + deletions;
  }
  return 0;
}

export async function prepareBranch(
  repoPath: string,
  integrationBranch: string,
  baseBranch: string,
  fresh: boolean,
): Promise<PreparedBranch> {
  const dirty = isDirtyStatusIgnoringSandcastle(await mustExec("git", ["status", "--porcelain"], repoPath));
  if (dirty.length > 0) throw new Error(`Working tree is not clean:\n${dirty}`);

  const baseSha = await mustExec("git", ["rev-parse", baseBranch], repoPath);
  const exists = (await execCmd("git", ["rev-parse", "--verify", `refs/heads/${integrationBranch}`], repoPath)).exitCode === 0;
  if (exists && !fresh) {
    await mustExec("git", ["checkout", integrationBranch], repoPath);
  } else {
    await mustExec("git", ["checkout", exists ? "-B" : "-b", integrationBranch, baseBranch], repoPath);
  }
  return { branch: integrationBranch, baseSha, headSha: await mustExec("git", ["rev-parse", "HEAD"], repoPath) };
}

export async function detectCompletedTickets(repoPath: string, baseSha: string, ticketNumbers: readonly number[]): Promise<Set<number>> {
  const res = await execCmd("git", ["log", "--format=%s", `${baseSha}..HEAD`], repoPath);
  if (res.exitCode !== 0 || res.stdout.trim().length === 0) return new Set();
  return parseCompletedTicketNumbers(res.stdout.trim().split("\n"), ticketNumbers);
}

function formatBoundedGateFailure(command: string, stdout: string, stderr: string, repoPath: string): string {
  const combined = [stdout, stderr].filter((p) => p.length > 0).join("\n");
  const fullLogPath = path.join(repoPath, GATE_FAILURE_LOG_REL);
  mkdirSync(path.dirname(fullLogPath), { recursive: true });
  writeFileSync(fullLogPath, combined, "utf8");

  const fullMsg = `Deterministic gate \`${command}\` failed:\n\`\`\`\n${combined}\n\`\`\``;
  if (Buffer.byteLength(fullMsg, "utf8") <= MAX_GATE_FEEDBACK_BYTES) return fullMsg;

  const prefix = `Deterministic gate \`${command}\` failed (truncated; full log at \`${GATE_FAILURE_LOG_REL}\`):\n\`\`\`\n`;
  const suffix = "\n```";
  const budget = Math.max(0, MAX_GATE_FEEDBACK_BYTES - Buffer.byteLength(prefix + suffix, "utf8"));
  const buf = Buffer.from(combined, "utf8");
  return `${prefix}${buf.subarray(Math.max(0, buf.length - budget)).toString("utf8")}${suffix}`;
}

export async function runDeterministicGate(
  repoPath: string,
  branch: string,
  preTicketSha: string,
  verifyCommand: string = DEFAULT_VERIFY_COMMAND,
): Promise<string | null> {
  const dirty = isDirtyStatusIgnoringSandcastle(await mustExec("git", ["status", "--porcelain"], repoPath));
  if (dirty.length > 0) {
    return `Working tree is not clean. Commit all changes on \`${branch}\`:\n\`\`\`\n${dirty}\n\`\`\``;
  }
  const ahead = Number(await mustExec("git", ["rev-list", "--count", `${preTicketSha}..HEAD`], repoPath));
  if (!Number.isFinite(ahead) || ahead < 1) {
    return `No new commits on \`${branch}\` ahead of \`${preTicketSha}\`. Commit your changes.`;
  }
  const changed = (await mustExec("git", ["diff", "--name-only", `${preTicketSha}..HEAD`], repoPath)).split("\n").map((l) => l.trim());
  if (changed.includes("pnpm-lock.yaml")) {
    const install = await execCmd("pnpm", ["install", "--ignore-scripts"], repoPath);
    if (install.exitCode !== 0) return formatBoundedGateFailure("pnpm install --ignore-scripts", install.stdout, install.stderr, repoPath);
  }
  const verify = await execShell(verifyCommand, repoPath);
  return verify.exitCode === 0 ? null : formatBoundedGateFailure(verifyCommand, verify.stdout, verify.stderr, repoPath);
}

export type ExecCmdFn = (cmd: string, args: readonly string[], cwd: string) => Promise<ExecResult>;

export async function pushBranch(
  repoPath: string,
  branch: string,
  forceWithLease = false,
  exec: ExecCmdFn = execCmd,
): Promise<void> {
  const args = forceWithLease ? ["push", "-u", "--force-with-lease", "origin", branch] : ["push", "-u", "origin", branch];
  const res = await exec("git", args, repoPath);
  if (res.exitCode !== 0) throw new Error(`Command failed (git ${args.join(" ")}):\n${res.stderr || res.stdout}`);
}

export async function getDiffStat(repoPath: string, baseSha: string): Promise<string> {
  return mustExec("git", ["diff", "--stat", `${baseSha}..HEAD`], repoPath);
}
