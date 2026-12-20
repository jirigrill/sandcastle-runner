import path from "node:path";
import {
  DEFAULT_RUNNER_CONFIG,
  ModelSpecSchema,
  RunnerModeSchema,
  expandHomePath,
  loadConfigFile,
  type RunnerMode,
} from "./config.js";
import { loadSpecFile } from "./spec-file.js";

export interface CliConfig {
  readonly repoPath: string;
  readonly configPath: string | null;
  readonly specNumber: number;
  readonly specFile: string | null;
  readonly ticketNumber: number | undefined;
  readonly mode: RunnerMode;
  readonly baseBranch: string;
  readonly integrationBranch: string;
  readonly builderModel: string;
  readonly orchestratorModel: string;
  readonly triageModel: string | null;
  readonly triageShadow: boolean;
  readonly escalateDiffLines: number;
  readonly escalateDiffFiles: number;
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
  readonly verifyCommand: string;
  readonly allowWeb: boolean;
  readonly fastVerify: boolean;
}

const USAGE =
  "Usage: pnpm run:spec -- --repo <path> (--spec <issue-number> | --spec-file <path>) [--ticket <issue-number>] " +
  "[--mode auto|direct|subagents|worktrees] [--strict] [--config <path>] [--base-branch <branch>] [--integration <branch>] [--builder <ModelSpec>] " +
  "[--orchestrator <ModelSpec>] [--triage-model <ModelSpec>] [--no-triage] [--triage-shadow] [--no-triage-shadow] [--verifiers <ModelSpec,ModelSpec>] [--pr-model <ModelSpec>] [--max-rounds 4] [--builder-iterations 5] [--concurrency 3] " +
  "[--verifier-timeout 1200] [--skills-dir <path>] [--verify-command <sh-command>] [--builder-full-tools] [--no-web] [--fast] [--fresh] [--no-pr] [--dry-run]\n" +
  "ModelSpec format: provider/model[#effort] (e.g. opencode-go/deepseek-v4.1-flash#high; omit #<effort> for provider default)";

function parseModeFlag(raw: string): RunnerMode {
  const parsed = RunnerModeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid value for --mode ("${raw}"): expected auto, direct, subagents, or worktrees.\n${USAGE}`,
    );
  }
  return parsed.data;
}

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

function normalizeVerifyCommand(raw: string, sourceLabel: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error(`${sourceLabel} must be a non-empty verification command.\n${USAGE}`);
  }
  return trimmed;
}

export function parseCliArgs(argv: readonly string[]): CliConfig {
  const flags = new Map<string, string>();
  let dryRun = false;
  let builderShellOnlyOverride: boolean | undefined;
  let noPrOverride: boolean | undefined;
  let resumeTicketOverride: boolean | undefined;
  let allowWebOverride: boolean | undefined;
  let strictMode = false;
  let fastVerifyOverride: boolean | undefined;
  let triageDisabled = false;
  let triageShadowOverride: boolean | undefined;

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
    if (arg === "--no-web") {
      allowWebOverride = false;
      continue;
    }
    if (arg === "--strict") {
      strictMode = true;
      continue;
    }
    if (arg === "--fast") {
      fastVerifyOverride = true;
      continue;
    }
    if (arg === "--no-triage") {
      triageDisabled = true;
      continue;
    }
    if (arg === "--triage-shadow") {
      triageShadowOverride = true;
      continue;
    }
    if (arg === "--no-triage-shadow") {
      triageShadowOverride = false;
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
  const specFileRaw = flags.get("spec-file");
  if (specRaw !== undefined && specFileRaw !== undefined) {
    throw new Error(
      `--spec and --spec-file are mutually exclusive; provide exactly one.\n${USAGE}`,
    );
  }
  if (specRaw === undefined && specFileRaw === undefined) {
    throw new Error(
      `Missing required --spec or --spec-file flag; provide exactly one.\n${USAGE}`,
    );
  }

  let specNumber: number;
  let specFile: string | null = null;
  if (specRaw !== undefined) {
    specNumber = parsePositiveInt(specRaw, 0, "spec");
  } else {
    const resolvedSpecFile = expandHomePath(specFileRaw!);
    specNumber = loadSpecFile(resolvedSpecFile).specNumber;
    specFile = resolvedSpecFile;
  }

  const ticketRaw = flags.get("ticket");
  const ticketNumber =
    ticketRaw !== undefined ? parsePositiveInt(ticketRaw, 0, "ticket") : undefined;

  const repoPath = path.resolve(flags.get("repo") ?? process.cwd());
  const { config: fileCfg, sourcePath: configPath } = loadConfigFile(repoPath, flags.get("config"));

  const rawSkillsDir = flags.get("skills-dir") ?? fileCfg.skillsDir;
  const builderFlag = flags.get("builder");
  const orchestratorFlag = flags.get("orchestrator");
  const triageModelFlag = flags.get("triage-model");
  const prModelFlag = flags.get("pr-model");
  const verifyCommandFlag = flags.get("verify-command");
  const rawVerifyCommand =
    verifyCommandFlag ?? fileCfg.verifyCommand ?? DEFAULT_RUNNER_CONFIG.verifyCommand;
  const verifyCommand = normalizeVerifyCommand(
    rawVerifyCommand,
    verifyCommandFlag !== undefined ? "--verify-command" : "verifyCommand",
  );

  const modeFlagRaw = flags.get("mode");
  const modeFlag = modeFlagRaw !== undefined ? parseModeFlag(modeFlagRaw) : undefined;
  if (strictMode && modeFlag !== undefined && modeFlag !== "worktrees") {
    throw new Error(
      `--strict is an alias for --mode worktrees and cannot be combined with --mode ${modeFlag}.\n${USAGE}`,
    );
  }
  const mode: RunnerMode =
    strictMode ? "worktrees" : (modeFlag ?? fileCfg.mode ?? DEFAULT_RUNNER_CONFIG.mode);

  const builderModel =
    builderFlag !== undefined
      ? parseModelSpec(builderFlag, "builder")
      : (fileCfg.builderModel ?? DEFAULT_RUNNER_CONFIG.builderModel);

  const resolvedTriageModel =
    triageModelFlag !== undefined
      ? parseModelSpec(triageModelFlag, "triage-model")
      : (fileCfg.triageModel ?? DEFAULT_RUNNER_CONFIG.triageModel);

  return {
    repoPath,
    configPath,
    specNumber,
    specFile,
    ticketNumber,
    mode,
    baseBranch: flags.get("base-branch") ?? fileCfg.baseBranch ?? DEFAULT_RUNNER_CONFIG.baseBranch,
    integrationBranch: flags.get("integration") ?? `integration/spec-${specNumber}`,
    builderModel,
    orchestratorModel:
      orchestratorFlag !== undefined
        ? parseModelSpec(orchestratorFlag, "orchestrator")
        : (fileCfg.orchestratorModel ?? builderModel),
    triageModel: triageDisabled ? null : resolvedTriageModel,
    triageShadow:
      triageShadowOverride ??
      fileCfg.triageShadow ??
      DEFAULT_RUNNER_CONFIG.triageShadow,
    escalateDiffLines:
      fileCfg.escalateDiffLines ?? DEFAULT_RUNNER_CONFIG.escalateDiffLines,
    escalateDiffFiles:
      fileCfg.escalateDiffFiles ?? DEFAULT_RUNNER_CONFIG.escalateDiffFiles,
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
    noPr: specFile !== null ? true : (noPrOverride ?? fileCfg.noPr ?? DEFAULT_RUNNER_CONFIG.noPr),
    resumeTicket:
      resumeTicketOverride ?? fileCfg.resumeTicket ?? DEFAULT_RUNNER_CONFIG.resumeTicket,
    verifyCommand,
    allowWeb: allowWebOverride ?? fileCfg.allowWeb ?? DEFAULT_RUNNER_CONFIG.allowWeb,
    fastVerify:
      fastVerifyOverride ?? fileCfg.fastVerify ?? DEFAULT_RUNNER_CONFIG.fastVerify,
  };
}
