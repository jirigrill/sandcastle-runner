import path from "node:path";
import {
  DEFAULT_RUNNER_CONFIG,
  ModelSpecSchema,
  expandHomePath,
  loadConfigFile,
} from "./config.js";

export interface CliConfig {
  readonly repoPath: string;
  readonly configPath: string | null;
  readonly specNumber: number;
  readonly ticketNumber: number | undefined;
  readonly baseBranch: string;
  readonly integrationBranch: string;
  readonly builderModel: string;
  readonly verifierModels: readonly string[];
  readonly prModel: string;
  readonly maxRounds: number;
  readonly builderMaxIterations: number;
  readonly concurrency: number;
  readonly verifierIdleTimeoutSeconds: number;
  readonly skillsDir: string;
  readonly dryRun: boolean;
  readonly builderShellOnly: boolean;
  readonly noPr: boolean;
  readonly resumeTicket: boolean;
}

const USAGE =
  "Usage: pnpm run:spec -- --repo <path> --spec <issue-number> [--ticket <issue-number>] " +
  "[--config <path>] [--base-branch <branch>] [--integration <branch>] [--builder <ModelSpec>] " +
  "[--verifiers <ModelSpec,ModelSpec>] [--pr-model <ModelSpec>] [--max-rounds 4] [--builder-iterations 5] [--concurrency 3] " +
  "[--verifier-timeout 1200] [--skills-dir <path>] [--builder-full-tools] [--fresh] [--no-pr] [--dry-run]\n" +
  "ModelSpec format: provider/model[#effort] (e.g. opencode-go/deepseek-v4.1-flash#high; omit #<effort> for provider default)";

function parseModelSpec(raw: string, flagName: string): string {
  const parsed = ModelSpecSchema.safeParse(raw);
  if (!parsed.success) {
    const reason = parsed.error.issues[0]?.message ?? "Invalid ModelSpec";
    throw new Error(`Invalid value for --${flagName} ("${raw}"): ${reason}\n${USAGE}`);
  }
  return parsed.data;
}

function parseModelList(raw: string | undefined, fallback: readonly string[]): readonly string[] {
  if (raw === undefined) {
    return fallback;
  }
  if (raw.length === 0) {
    throw new Error(`--verifiers must contain at least one ModelSpec.\n${USAGE}`);
  }
  return raw.split(",").map((entry) => parseModelSpec(entry, "verifiers"));
}

function parsePositiveInt(raw: string | undefined, fallback: number, flagName: string): number {
  if (raw === undefined) {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid integer for --${flagName}: "${raw}"`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Flag --${flagName} must be >= 1, got ${raw}`);
  }
  return value;
}

export function parseCliArgs(argv: readonly string[]): CliConfig {
  const flags = new Map<string, string>();
  let dryRun = false;
  let builderShellOnlyOverride: boolean | undefined;
  let noPrOverride: boolean | undefined;
  let resumeTicketOverride: boolean | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined || arg === "--") {
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--builder-full-tools") {
      builderShellOnlyOverride = false;
      continue;
    }
    if (arg === "--no-pr") {
      noPrOverride = true;
      continue;
    }
    if (arg === "--fresh") {
      resumeTicketOverride = false;
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new Error(`Unexpected positional argument: "${arg}"\n${USAGE}`);
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`Missing value for flag ${arg}\n${USAGE}`);
    }
    flags.set(arg.slice(2), next);
    i++;
  }

  const specRaw = flags.get("spec");
  if (specRaw === undefined) {
    throw new Error(`Missing required --spec flag.\n${USAGE}`);
  }
  const specNumber = parsePositiveInt(specRaw, 0, "spec");
  const ticketRaw = flags.get("ticket");
  const ticketNumber =
    ticketRaw !== undefined ? parsePositiveInt(ticketRaw, 0, "ticket") : undefined;

  const repoPath = path.resolve(flags.get("repo") ?? process.cwd());
  const { config: fileCfg, sourcePath: configPath } = loadConfigFile(repoPath, flags.get("config"));

  const rawSkillsDir = flags.get("skills-dir") ?? fileCfg.skillsDir;
  const builderFlag = flags.get("builder");
  const prModelFlag = flags.get("pr-model");

  return {
    repoPath,
    configPath,
    specNumber,
    ticketNumber,
    baseBranch: flags.get("base-branch") ?? fileCfg.baseBranch ?? DEFAULT_RUNNER_CONFIG.baseBranch,
    integrationBranch: flags.get("integration") ?? `integration/spec-${specNumber}`,
    builderModel:
      builderFlag !== undefined
        ? parseModelSpec(builderFlag, "builder")
        : (fileCfg.builderModel ?? DEFAULT_RUNNER_CONFIG.builderModel),
    verifierModels: parseModelList(
      flags.get("verifiers") ?? flags.get("verifier"),
      fileCfg.verifierModels ?? DEFAULT_RUNNER_CONFIG.verifierModels,
    ),
    prModel:
      prModelFlag !== undefined
        ? parseModelSpec(prModelFlag, "pr-model")
        : (fileCfg.prModel ?? DEFAULT_RUNNER_CONFIG.prModel),
    maxRounds: parsePositiveInt(
      flags.get("max-rounds"),
      fileCfg.maxRounds ?? DEFAULT_RUNNER_CONFIG.maxRounds,
      "max-rounds",
    ),
    builderMaxIterations: parsePositiveInt(
      flags.get("builder-iterations"),
      fileCfg.builderMaxIterations ?? DEFAULT_RUNNER_CONFIG.builderMaxIterations,
      "builder-iterations",
    ),
    concurrency: parsePositiveInt(
      flags.get("concurrency"),
      fileCfg.concurrency ?? DEFAULT_RUNNER_CONFIG.concurrency,
      "concurrency",
    ),
    verifierIdleTimeoutSeconds: parsePositiveInt(
      flags.get("verifier-timeout"),
      fileCfg.verifierIdleTimeoutSeconds ?? DEFAULT_RUNNER_CONFIG.verifierIdleTimeoutSeconds,
      "verifier-timeout",
    ),
    skillsDir:
      rawSkillsDir !== undefined ? expandHomePath(rawSkillsDir) : DEFAULT_RUNNER_CONFIG.skillsDir,
    dryRun,
    builderShellOnly:
      builderShellOnlyOverride ?? fileCfg.builderShellOnly ?? DEFAULT_RUNNER_CONFIG.builderShellOnly,
    noPr: noPrOverride ?? fileCfg.noPr ?? DEFAULT_RUNNER_CONFIG.noPr,
    resumeTicket:
      resumeTicketOverride ?? fileCfg.resumeTicket ?? DEFAULT_RUNNER_CONFIG.resumeTicket,
  };
}
