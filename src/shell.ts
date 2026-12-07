import { execFile } from "node:child_process";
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
