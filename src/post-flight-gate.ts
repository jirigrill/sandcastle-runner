import path from "node:path";
import { execCmd } from "./shell.js";
import { readTicketDiffStats } from "./ticket-pipeline.js";
import {
  POST_FLIGHT_RISK_FLAG_NAMES,
  PostFlightTriageSchema,
  invokeTriageAdapter,
  type PostFlightTriageInput,
  type TriageAdapter,
} from "./triage.js";
import type { DiffStats } from "./verifier.js";

export type PostFlightVote = "ship" | "escalate";

const SENSITIVE_SEGMENT_RE =
  /(^|[/_.-])(auth|oauth|security|crypto|billing|permissions?|migrations?|sandbox)([/_.-]|$)/i;
const GUARDRAIL_BASENAME_RE =
  /^(?:eslint\.config\.[cm]?[jt]s|\.eslintrc(?:\.[a-z0-9]+)?|tsconfig(?:\.[a-z0-9-]+)?\.json|vitest\.config\.[cm]?[jt]s)$/i;
const LOCKFILE_BASENAMES = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "npm-shrinkwrap.json",
  "pnpm-workspace.yaml",
]);

export function isSensitivePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  if (normalized.startsWith(".github/workflows/")) {
    return true;
  }
  const base = path.posix.basename(normalized);
  if (LOCKFILE_BASENAMES.has(base) || GUARDRAIL_BASENAME_RE.test(base)) {
    return true;
  }
  return SENSITIVE_SEGMENT_RE.test(normalized);
}

export interface Layer1TriggerParams {
  readonly diffStats: DiffStats | null;
  readonly changedFiles: readonly string[];
  readonly deterministicGateRetries: number;
  readonly escalateDiffLines: number;
  readonly escalateDiffFiles: number;
}

export interface Layer1TriggerResult {
  readonly escalated: boolean;
  readonly reason: string | null;
}

export function evaluateLayer1Triggers(params: Layer1TriggerParams): Layer1TriggerResult {
  if (params.diffStats === null) {
    return { escalated: true, reason: "Layer 1: unable to read diff stats" };
  }

  const reasons: string[] = [];
  if (params.diffStats.changedLines > params.escalateDiffLines) {
    reasons.push(
      `changed lines ${params.diffStats.changedLines} > ${params.escalateDiffLines}`,
    );
  }
  if (params.diffStats.changedFiles > params.escalateDiffFiles) {
    reasons.push(
      `changed files ${params.diffStats.changedFiles} > ${params.escalateDiffFiles}`,
    );
  }
  const sensitiveFiles = params.changedFiles.filter(isSensitivePath);
  if (sensitiveFiles.length > 0) {
    reasons.push(`sensitive/guardrail paths touched: ${sensitiveFiles.join(", ")}`);
  }
  if (params.deterministicGateRetries > 1) {
    reasons.push(
      `deterministic gate retries ${params.deterministicGateRetries} > 1`,
    );
  }

  if (reasons.length === 0) {
    return { escalated: false, reason: null };
  }
  return { escalated: true, reason: `Layer 1: ${reasons.join("; ")}` };
}

export interface Layer2RiskChecklistParams {
  readonly diff: string;
  readonly issue: { readonly title: string; readonly body: string };
  readonly triageAdapter: TriageAdapter;
  readonly timeoutMs?: number;
}

export interface Layer2RiskChecklistResult {
  readonly escalated: boolean;
  readonly reason: string | null;
  readonly riskFlags: readonly string[];
  readonly vote: PostFlightVote;
}

export async function evaluateLayer2RiskChecklist(
  params: Layer2RiskChecklistParams,
): Promise<Layer2RiskChecklistResult> {
  const input: PostFlightTriageInput = {
    issueTitle: params.issue.title,
    issueBody: params.issue.body,
    diff: params.diff,
  };
  const result = await invokeTriageAdapter(
    (signal) => params.triageAdapter.postFlight(input, { signal }),
    PostFlightTriageSchema,
    params.timeoutMs,
  );

  if (!result.ok) {
    return {
      escalated: true,
      reason: `Layer 2 triage failed closed: ${result.reason}`,
      riskFlags: [],
      vote: "escalate",
    };
  }

  const riskFlags = POST_FLIGHT_RISK_FLAG_NAMES.filter(
    (name) => result.value.riskFlags[name],
  );
  const vote: PostFlightVote = riskFlags.length > 0 ? "escalate" : "ship";
  return {
    escalated: vote === "escalate",
    reason: vote === "escalate" ? `Layer 2 risk flags: ${riskFlags.join(", ")}` : null,
    riskFlags,
    vote,
  };
}

export interface EvaluatePostFlightGateParams {
  readonly diffStats: DiffStats | null;
  readonly changedFiles: readonly string[];
  readonly diff: string | null;
  readonly issue: { readonly title: string; readonly body: string };
  readonly deterministicGateRetries: number;
  readonly escalateDiffLines: number;
  readonly escalateDiffFiles: number;
  readonly triageEnabled: boolean;
  readonly triageShadow: boolean;
  readonly triageAdapter: TriageAdapter | null;
  readonly timeoutMs?: number;
}

export interface PostFlightGateDecision {
  readonly escalated: boolean;
  readonly reason: string | null;
  readonly riskFlags: readonly string[];
  readonly shadowVote: PostFlightVote | null;
  readonly shouldRunVerifier: boolean;
  readonly layer: 1 | 2 | null;
}

export async function evaluatePostFlightGate(
  params: EvaluatePostFlightGateParams,
): Promise<PostFlightGateDecision> {
  const layer1 = evaluateLayer1Triggers({
    diffStats: params.diffStats,
    changedFiles: params.changedFiles,
    deterministicGateRetries: params.deterministicGateRetries,
    escalateDiffLines: params.escalateDiffLines,
    escalateDiffFiles: params.escalateDiffFiles,
  });
  if (layer1.escalated) {
    return {
      escalated: true,
      reason: layer1.reason,
      riskFlags: [],
      shadowVote: null,
      shouldRunVerifier: true,
      layer: 1,
    };
  }

  if (!params.triageEnabled) {
    return {
      escalated: false,
      reason: null,
      riskFlags: [],
      shadowVote: null,
      shouldRunVerifier: params.triageShadow,
      layer: null,
    };
  }

  if (params.triageAdapter === null) {
    return {
      escalated: true,
      reason: "Layer 2 triage failed closed: triage adapter unavailable",
      riskFlags: [],
      shadowVote: "escalate",
      shouldRunVerifier: true,
      layer: 2,
    };
  }

  if (params.diff === null) {
    return {
      escalated: true,
      reason: "Layer 2 triage failed closed: unable to read unified diff",
      riskFlags: [],
      shadowVote: "escalate",
      shouldRunVerifier: true,
      layer: 2,
    };
  }

  const layer2 = await evaluateLayer2RiskChecklist({
    diff: params.diff,
    issue: params.issue,
    triageAdapter: params.triageAdapter,
    timeoutMs: params.timeoutMs,
  });

  return {
    escalated: layer2.escalated,
    reason: layer2.reason,
    riskFlags: layer2.riskFlags,
    shadowVote: layer2.vote,
    shouldRunVerifier: layer2.escalated || params.triageShadow,
    layer: 2,
  };
}

export interface PostFlightDiffInputs {
  readonly diffStats: DiffStats | null;
  readonly changedFiles: readonly string[];
  readonly diff: string | null;
}

export async function readPostFlightDiffInputs(
  repoPath: string,
  baseSha: string,
): Promise<PostFlightDiffInputs> {
  const [diffStats, namesRes, diffRes] = await Promise.all([
    readTicketDiffStats(repoPath, baseSha),
    execCmd("git", ["diff", "--name-only", `${baseSha}..HEAD`], repoPath),
    execCmd("git", ["diff", `${baseSha}..HEAD`], repoPath),
  ]);
  const changedFiles =
    namesRes.exitCode === 0
      ? namesRes.stdout
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
      : [];
  return {
    diffStats,
    changedFiles,
    diff: diffRes.exitCode === 0 ? diffRes.stdout : null,
  };
}
