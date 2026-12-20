import path from "node:path";
import { Output, run } from "@ai-hero/sandcastle";
import { z } from "zod";
import {
  PROMPTS_DIR,
  createAgent,
  createSandbox,
  createSandboxHooks,
} from "./sandbox.js";

export const TRIAGE_TIMEOUT_MS = 60_000;

export const PRE_FLIGHT_SIGNAL_NAMES = [
  "multiSubsystem",
  "greenfield",
  "externalApiOrAuth",
  "schemaOrMigration",
  "concurrencyOrTimers",
  "ambiguousAcceptanceCriteria",
] as const;

export type PreFlightSignalName = (typeof PRE_FLIGHT_SIGNAL_NAMES)[number];

export const PreFlightTriageSchema = z.object({
  signals: z.object({
    multiSubsystem: z.boolean(),
    greenfield: z.boolean(),
    externalApiOrAuth: z.boolean(),
    schemaOrMigration: z.boolean(),
    concurrencyOrTimers: z.boolean(),
    ambiguousAcceptanceCriteria: z.boolean(),
  }),
  confidence: z.enum(["high", "medium", "low"]),
  rationale: z.string().optional(),
});

export type PreFlightTriage = z.infer<typeof PreFlightTriageSchema>;

export const POST_FLIGHT_RISK_FLAG_NAMES = [
  "changesPublicContract",
  "modifiesConcurrencyOrState",
  "changesErrorHandlingOrRetries",
  "scopeCreepOrUnrequestedRefactor",
  "acceptanceCriteriaUncertain",
] as const;

export type PostFlightRiskFlagName = (typeof POST_FLIGHT_RISK_FLAG_NAMES)[number];

export const PostFlightTriageSchema = z.object({
  riskFlags: z.object({
    changesPublicContract: z.boolean(),
    modifiesConcurrencyOrState: z.boolean(),
    changesErrorHandlingOrRetries: z.boolean(),
    scopeCreepOrUnrequestedRefactor: z.boolean(),
    acceptanceCriteriaUncertain: z.boolean(),
  }),
  rationale: z.string().optional(),
});

export type PostFlightTriage = z.infer<typeof PostFlightTriageSchema>;

export interface PreFlightTriageInput {
  readonly issueTitle: string;
  readonly issueBody: string;
}

export interface PostFlightTriageInput extends PreFlightTriageInput {
  readonly diff: string;
}

export interface TriageCallOptions {
  readonly signal?: AbortSignal;
}

export interface TriageAdapter {
  preFlight(input: PreFlightTriageInput, options?: TriageCallOptions): Promise<unknown>;
  postFlight(input: PostFlightTriageInput, options?: TriageCallOptions): Promise<unknown>;
}

export type TriageInvocationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string; readonly timedOut: boolean };

export async function invokeTriageAdapter<T>(
  call: (signal: AbortSignal) => Promise<unknown>,
  schema: z.ZodType<T>,
  timeoutMs: number = TRIAGE_TIMEOUT_MS,
): Promise<TriageInvocationResult<T>> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        const timeoutError = new Error(`triage timed out after ${timeoutMs}ms`);
        controller.abort(timeoutError);
        reject(timeoutError);
      }, timeoutMs);
    });

    const raw = await Promise.race([call(controller.signal), timeoutPromise]);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      return { ok: false, reason: `triage parse error: ${details}`, timedOut: false };
    }
    return { ok: true, value: parsed.data };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, reason, timedOut };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export interface OpenCodeTriageAdapterOptions {
  readonly model: string;
  readonly cwd: string;
  readonly skillsDir?: string;
  readonly allowWeb?: boolean;
  readonly idleTimeoutSeconds?: number;
}

async function runStructuredTriage<S extends z.ZodType>(
  options: OpenCodeTriageAdapterOptions,
  params: {
    readonly name: string;
    readonly tag: string;
    readonly promptFile: string;
    readonly promptArgs: Record<string, string>;
    readonly schema: S;
    readonly signal?: AbortSignal;
  },
): Promise<unknown> {
  const res = await run({
    name: params.name,
    cwd: options.cwd,
    agent: createAgent(options.model, {
      allowWeb: options.allowWeb === true,
      disableSubagents: true,
      readOnly: true,
    }),
    sandbox: createSandbox(options.skillsDir),
    hooks: createSandboxHooks(),
    branchStrategy: { type: "head" },
    maxIterations: 1,
    idleTimeoutSeconds: options.idleTimeoutSeconds ?? 60,
    signal: params.signal,
    promptFile: params.promptFile,
    promptArgs: params.promptArgs,
    output: Output.object({
      tag: params.tag,
      schema: params.schema,
      maxRetries: 1,
    }),
  });
  return res.output;
}

export function createOpenCodeTriageAdapter(
  options: OpenCodeTriageAdapterOptions,
): TriageAdapter {
  return {
    async preFlight(input, callOptions) {
      return runStructuredTriage(options, {
        name: "triage-preflight",
        tag: "triage",
        promptFile: path.join(PROMPTS_DIR, "triage-preflight-prompt.md"),
        promptArgs: {
          ISSUE_TITLE: input.issueTitle,
          ISSUE_BODY: input.issueBody,
        },
        schema: PreFlightTriageSchema,
        signal: callOptions?.signal,
      });
    },
    async postFlight(input, callOptions) {
      return runStructuredTriage(options, {
        name: "triage-postflight",
        tag: "postflight",
        promptFile: path.join(PROMPTS_DIR, "triage-postflight-prompt.md"),
        promptArgs: {
          ISSUE_TITLE: input.issueTitle,
          ISSUE_BODY: input.issueBody,
          DIFF: input.diff,
        },
        schema: PostFlightTriageSchema,
        signal: callOptions?.signal,
      });
    },
  };
}
