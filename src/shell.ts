import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

interface NodeExecError {
  readonly stdout?: unknown;
  readonly stderr?: unknown;
  readonly code?: unknown;
}

function isNodeExecError(value: unknown): value is NodeExecError {
  return typeof value === "object" && value !== null;
}

/** Single-quote a value safely for POSIX sh commands. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export async function execCmd(
  cmd: string,
  args: readonly string[],
  cwd: string,
): Promise<ExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, [...args], {
      cwd,
      maxBuffer: 20 * 1024 * 1024,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    if (isNodeExecError(err)) {
      const stdout = typeof err.stdout === "string" ? err.stdout : "";
      const stderr =
        typeof err.stderr === "string"
          ? err.stderr
          : err instanceof Error
            ? err.message
            : String(err);
      const exitCode = typeof err.code === "number" ? err.code : 1;
      return { stdout, stderr, exitCode };
    }
    return { stdout: "", stderr: String(err), exitCode: 1 };
  }
}

export async function execShellCommand(command: string, cwd: string): Promise<ExecResult> {
  return execCmd("sh", ["-lc", command], cwd);
}

export async function mustExec(
  cmd: string,
  args: readonly string[],
  cwd: string,
): Promise<string> {
  const res = await execCmd(cmd, args, cwd);
  if (res.exitCode !== 0) {
    throw new Error(
      `Command failed (${cmd} ${args.join(" ")}):\n${res.stderr || res.stdout}`,
    );
  }
  return res.stdout.trim();
}

export async function isAheadOf(cwd: string, baseSha: string): Promise<boolean> {
  const res = await execCmd("git", ["rev-list", "--count", `${baseSha}..HEAD`], cwd);
  return res.exitCode === 0 && Number(res.stdout.trim()) > 0;
}

const VITE_PREVIEW_RE = /\bvite\b.*\bpreview\b/;

export function findOrphanedRepoProcessPids(
  psOutput: string,
  repoPath: string,
  excludePids: ReadonlySet<number> = new Set([process.pid, process.ppid]),
): number[] {
  const resolvedRepo = path.resolve(repoPath);
  const worktreePrefix = path.join(resolvedRepo, ".sandcastle", "worktrees");
  const matched: number[] = [];

  for (const rawLine of psOutput.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(rawLine);
    if (match?.[1] === undefined || match[2] === undefined) {
      continue;
    }
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid <= 1 || excludePids.has(pid)) {
      continue;
    }
    const cmd = match[2];
    if (cmd.includes(worktreePrefix) || (cmd.includes(resolvedRepo) && VITE_PREVIEW_RE.test(cmd))) {
      matched.push(pid);
    }
  }

  return matched;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function cleanupOrphanedRepoProcesses(repoPath: string): Promise<number[]> {
  const psRes = await execCmd("ps", ["-axo", "pid=,command="], repoPath);
  if (psRes.exitCode !== 0) {
    return [];
  }

  const candidatePaths = new Set<string>([path.resolve(repoPath)]);
  try {
    candidatePaths.add(realpathSync(repoPath));
  } catch {
    // Ignore if repoPath cannot be resolved via realpathSync
  }

  const pids = new Set<number>();
  for (const candidate of candidatePaths) {
    for (const pid of findOrphanedRepoProcessPids(psRes.stdout, candidate)) {
      pids.add(pid);
    }
  }

  if (pids.size === 0) {
    return [];
  }

  const signaled: number[] = [];
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
      signaled.push(pid);
    } catch {
      // Process already exited or cannot be signaled
    }
  }

  if (signaled.length > 0) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    for (const pid of signaled) {
      if (isPidAlive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Process already exited
        }
      }
    }
  }

  return signaled;
}

export class AsyncMutex {
  private chain: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.chain;
    let release: () => void = () => {};
    this.chain = prev.then(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
