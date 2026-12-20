import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { DEFAULT_VERIFIER_IDLE_TIMEOUT_SECONDS } from "./verifier.js";

export const CONFIG_FILENAME = "sandcastle.config.json";
export const RUNNER_ROOT = path.resolve(import.meta.dirname, "..");
export const DEFAULT_VERIFY_COMMAND = "pnpm verify";

export const RunnerModeSchema = z.enum(["auto", "direct", "subagents", "worktrees"]);
export type RunnerMode = z.infer<typeof RunnerModeSchema>;

export const EXECUTION_MODES = ["direct", "subagents", "worktrees"] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export interface ResolvedExecutionMode {
  readonly executionMode: ExecutionMode;
  readonly modeReason: string;
}

export function resolveExecutionMode(mode: RunnerMode): ResolvedExecutionMode {
  if (mode === "direct") {
    return { executionMode: "direct", modeReason: "configured mode: direct" };
  }
  if (mode === "subagents") {
    return { executionMode: "subagents", modeReason: "configured mode: subagents" };
  }
  if (mode === "worktrees") {
    return { executionMode: "worktrees", modeReason: "configured mode: worktrees" };
  }
  return {
    executionMode: "worktrees",
    modeReason: `configured mode "${mode}" is not yet routed; using worktrees`,
  };
}

const MODEL_SPEC_PATTERN = /^[^\s/#]+(?:\/[^\s/#]+)+(?:#[^\s#]+)?$/;

export const ModelSpecSchema = z
  .string()
  .regex(
    MODEL_SPEC_PATTERN,
    "Invalid ModelSpec: expected provider/model or provider/model#<effort> with no whitespace",
  );

export const SandcastleConfigFileSchema = z
  .object({
    mode: RunnerModeSchema.optional(),
    baseBranch: z.string().min(1).optional(),
    builderModel: ModelSpecSchema.optional(),
    orchestratorModel: ModelSpecSchema.optional(),
    verifierModels: z.array(ModelSpecSchema).min(1).optional(),
    prModel: ModelSpecSchema.optional(),
    maxRounds: z.number().int().positive().optional(),
    builderMaxIterations: z.number().int().positive().optional(),
    concurrency: z.number().int().positive().optional(),
    verifierIdleTimeoutSeconds: z.number().int().positive().optional(),
    builderShellOnly: z.boolean().optional(),
    resumeTicket: z.boolean().optional(),
    noPr: z.boolean().optional(),
    verifyCommand: z
      .string()
      .refine((value) => value.trim().length > 0, "verifyCommand must be non-empty")
      .optional(),
    allowWeb: z.boolean().optional(),
    fastVerify: z.boolean().optional(),
    skillsDir: z.string().min(1).optional(),
  })
  .strict();

export type SandcastleConfigFile = z.infer<typeof SandcastleConfigFileSchema>;

export interface RunnerDefaults {
  readonly mode: RunnerMode;
  readonly baseBranch: string;
  readonly builderModel: string;
  readonly orchestratorModel?: string;
  readonly verifierModels: readonly string[];
  readonly prModel: string;
  readonly maxRounds: number;
  readonly builderMaxIterations: number;
  readonly concurrency: number;
  readonly verifierIdleTimeoutSeconds: number;
  readonly builderShellOnly: boolean;
  readonly resumeTicket: boolean;
  readonly noPr: boolean;
  readonly verifyCommand: string;
  readonly allowWeb: boolean;
  readonly fastVerify: boolean;
  readonly skillsDir: string;
}

export const DEFAULT_RUNNER_CONFIG: RunnerDefaults = {
  mode: "worktrees",
  baseBranch: "main",
  builderModel: "opencode-go/deepseek-v4.1-flash#high",
  verifierModels: ["opencode-go/hy4-flash#high", "opencode-go/qwen3.8-flash#xhigh"],
  prModel: "opencode-go/qwen3.8-flash#xhigh",
  maxRounds: 4,
  builderMaxIterations: 5,
  concurrency: 3,
  verifierIdleTimeoutSeconds: DEFAULT_VERIFIER_IDLE_TIMEOUT_SECONDS,
  builderShellOnly: true,
  resumeTicket: true,
  noPr: false,
  verifyCommand: DEFAULT_VERIFY_COMMAND,
  allowWeb: true,
  fastVerify: false,
  skillsDir: path.join(homedir(), ".agents/skills"),
};

export function expandHomePath(rawPath: string): string {
  if (rawPath === "~") {
    return homedir();
  }
  if (rawPath.startsWith("~/")) {
    return path.join(homedir(), rawPath.slice(2));
  }
  return path.resolve(rawPath);
}

export interface LoadedConfigFile {
  readonly config: SandcastleConfigFile;
  readonly sourcePath: string | null;
}

export function loadConfigFile(
  repoPath: string,
  explicitConfigPath?: string,
): LoadedConfigFile {
  let targetPath: string | null = null;

  if (explicitConfigPath !== undefined) {
    targetPath = expandHomePath(explicitConfigPath);
    if (!existsSync(targetPath)) {
      throw new Error(`Config file not found: ${targetPath}`);
    }
  } else {
    const repoConfig = path.join(repoPath, CONFIG_FILENAME);
    const runnerConfig = path.join(RUNNER_ROOT, CONFIG_FILENAME);
    if (existsSync(repoConfig)) {
      targetPath = repoConfig;
    } else if (existsSync(runnerConfig)) {
      targetPath = runnerConfig;
    }
  }

  if (targetPath === null) {
    return { config: {}, sourcePath: null };
  }

  const raw = readFileSync(targetPath, "utf8");
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in config file ${targetPath}: ${msg}`, { cause: err });
  }

  const parsed = SandcastleConfigFileSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error(
      `Invalid config in ${targetPath}:\n${parsed.error.issues
        .map((issue) => `- ${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("\n")}`,
    );
  }

  return { config: parsed.data, sourcePath: targetPath };
}
