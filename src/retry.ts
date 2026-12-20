const TRANSIENT_ERROR_PATTERNS: readonly RegExp[] = [
  /\bECONNRESET\b/i,
  /\bETIMEDOUT\b/i,
  /\bECONNREFUSED\b/i,
  /\bEPIPE\b/i,
  /\bENOTFOUND\b/i,
  /\bEAI_AGAIN\b/i,
  /\bUND_ERR_SOCKET\b/i,
  /socket hang up/i,
  /socket connection was closed unexpectedly/i,
  /fetch failed/i,
  /Transport:/i,
  /\b(?:429|502|503|504)\b/,
  /rate[- ]?limit/i,
  /overloaded/i,
];

const DEFAULT_BACKOFF_MS = [5_000, 15_000, 30_000] as const;

export function isTransientAgentError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return TRANSIENT_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

export interface TransientRetryOptions {
  readonly label: string;
  readonly backoffMs?: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function withTransientRetry<T>(
  fn: () => Promise<T>,
  options: TransientRetryOptions,
): Promise<T> {
  const backoffMs = options.backoffMs ?? DEFAULT_BACKOFF_MS;
  const sleep = options.sleep ?? defaultSleep;
  const maxAttempts = backoffMs.length + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxAttempts || !isTransientAgentError(err)) {
        throw err;
      }
      const delayMs = backoffMs[attempt - 1] ?? 5_000;
      const summary = err instanceof Error ? err.message.split("\n")[0] : String(err);
      console.warn(
        `[retry] Transient error in ${options.label} (attempt ${attempt}/${maxAttempts}): ${summary}. Retrying in ${Math.round(delayMs / 1000)}s...`,
      );
      await sleep(delayMs);
    }
  }

  throw new Error(`withTransientRetry exhausted attempts for ${options.label}`);
}
