import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";

export const CONFIG_FILENAME = "sandcastle.config.json";
export const RUNNER_ROOT = path.resolve(import.meta.dirname, "..");
export const DEFAULT_VERIFY_COMMAND = "pnpm verify";

const MODEL_SPEC_RE = /^[^\s/#]+(?:\/[^\s/#]+)+(?:#[^\s#]+)?$/;

export const ModelSpecSchema = z
  .string()
  .regex(MODEL_SPEC_RE, "Invalid ModelSpec: expected provider/model or provider/model#<effort>");

export const VerifierModeSchema = z.enum(["auto", "single", "parallel"]);
export type VerifierMode = z.infer<typeof VerifierModeSchema>;
export type ActiveVerifyMode = Exclude<VerifierMode, "auto">;

export const SandcastleConfigFileSchema = z
  .object({
    baseBranch: z.string().min(1).optional(),
    builderModel: ModelSpecSchema.optional(),
    verifierModel: ModelSpecSchema.optional(),
    verifierMode: VerifierModeSchema.optional(),
    verifyCommand: z.string().refine((v) => v.trim().length > 0, "verifyCommand must be non-empty").optional(),
    maxVerifyRounds: z.number().int().positive().optional(),
    maxGateRetries: z.number().int().positive().optional(),
    idleTimeoutSeconds: z.number().int().positive().optional(),
    allowWeb: z.boolean().optional(),
    builderShellOnly: z.boolean().optional(),
    skillsDir: z.string().min(1).optional(),
  })
  .strict();

export type SandcastleConfigFile = z.infer<typeof SandcastleConfigFileSchema>;
export type RunnerDefaults = Required<SandcastleConfigFile>;

export const DEFAULT_RUNNER_CONFIG: RunnerDefaults = {
  baseBranch: "main",
  builderModel: "opencode-go/deepseek-v4.1-flash#high",
  verifierModel: "opencode-go/qwen3.8-flash#xhigh",
  verifierMode: "auto",
  verifyCommand: DEFAULT_VERIFY_COMMAND,
  maxVerifyRounds: 3,
  maxGateRetries: 3,
  idleTimeoutSeconds: 1200,
  allowWeb: true,
  builderShellOnly: true,
  skillsDir: path.join(homedir(), ".agents/skills"),
};

export function expandHomePath(rawPath: string): string {
  if (rawPath === "~") return homedir();
  if (rawPath.startsWith("~/")) return path.join(homedir(), rawPath.slice(2));
  return path.resolve(rawPath);
}

export interface LoadedConfigFile {
  readonly config: SandcastleConfigFile;
  readonly sourcePath: string | null;
}

function resolveConfigPath(repoPath: string, explicitPath?: string): string | null {
  if (explicitPath !== undefined) {
    const target = expandHomePath(explicitPath);
    if (!existsSync(target)) throw new Error(`Config file not found: ${target}`);
    return target;
  }
  const repoCfg = path.join(repoPath, CONFIG_FILENAME);
  if (existsSync(repoCfg)) return repoCfg;
  const runnerCfg = path.join(RUNNER_ROOT, CONFIG_FILENAME);
  return existsSync(runnerCfg) ? runnerCfg : null;
}

export function loadConfigFile(repoPath: string, explicitConfigPath?: string): LoadedConfigFile {
  const targetPath = resolveConfigPath(repoPath, explicitConfigPath);
  if (targetPath === null) return { config: {}, sourcePath: null };

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(readFileSync(targetPath, "utf8"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in config file ${targetPath}: ${msg}`, { cause: err });
  }

  const parsed = SandcastleConfigFileSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `- ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`Invalid config in ${targetPath}:\n${details}`);
  }
  return { config: parsed.data, sourcePath: targetPath };
}
