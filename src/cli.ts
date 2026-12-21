import path from "node:path";
import {
  DEFAULT_RUNNER_CONFIG,
  ModelSpecSchema,
  type RunnerDefaults,
  type VerifierMode,
  VerifierModeSchema,
  expandHomePath,
  loadConfigFile,
} from "./config.js";
import { loadSpecFile } from "./spec.js";

export interface CliConfig extends RunnerDefaults {
  readonly repoPath: string;
  readonly configPath: string | null;
  readonly specNumber: number;
  readonly specFile: string | null;
  readonly ticketNumber: number | undefined;
  readonly integrationBranch: string;
  readonly noPr: boolean;
  readonly dryRun: boolean;
  readonly fresh: boolean;
}

const VALUE_FLAGS = new Set([
  "repo", "spec", "issue", "spec-file", "ticket", "builder", "verifier", "verifier-mode", "verify-command", "base-branch", "config",
]);
const BOOL_FLAGS = new Set(["no-pr", "dry-run", "fresh"]);

const USAGE =
  "Usage: pnpm run:spec -- --repo <path> (--spec <N> | --issue <N> | --spec-file <path>) " +
  "[--ticket <N>] [--builder <ModelSpec>] [--verifier <ModelSpec>] [--verifier-mode <auto|single|parallel>] " +
  "[--verify-command <cmd>] [--base-branch <branch>] [--no-pr] [--dry-run] [--fresh] [--config <path>]";

function parseModelSpec(raw: string, flagName: string): string {
  const parsed = ModelSpecSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid value for --${flagName} ("${raw}"): ${parsed.error.issues[0]?.message ?? "Invalid ModelSpec"}\n${USAGE}`);
  }
  return parsed.data;
}

function parseVerifierMode(raw: string): VerifierMode {
  const parsed = VerifierModeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid value for --verifier-mode ("${raw}"): expected auto, single, or parallel\n${USAGE}`);
  }
  return parsed.data;
}

function parsePositiveInt(raw: string, flagName: string): number {
  if (!/^\d+$/.test(raw)) throw new Error(`Invalid integer for --${flagName}: "${raw}"\n${USAGE}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Flag --${flagName} must be >= 1, got ${raw}\n${USAGE}`);
  return value;
}

function requireNonEmpty(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw new Error(`${label} must be non-empty.\n${USAGE}`);
  return trimmed;
}

function parseRawArgs(argv: readonly string[]): { values: Map<string, string>; bools: Set<string> } {
  const values = new Map<string, string>();
  const bools = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined || arg === "--") continue;
    if (!arg.startsWith("--")) throw new Error(`Unexpected positional argument: "${arg}"\n${USAGE}`);
    const name = arg.slice(2);
    if (BOOL_FLAGS.has(name)) {
      bools.add(name);
      continue;
    }
    if (!VALUE_FLAGS.has(name)) throw new Error(`Unknown flag: ${arg}\n${USAGE}`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) throw new Error(`Missing value for flag ${arg}\n${USAGE}`);
    values.set(name, next);
    i++;
  }
  return { values, bools };
}

function resolveTarget(values: Map<string, string>): { specNumber: number; specFile: string | null } {
  const [specRaw, issueRaw, specFileRaw] = [values.get("spec"), values.get("issue"), values.get("spec-file")];
  const provided = [specRaw, issueRaw, specFileRaw].filter((v) => v !== undefined).length;
  if (provided === 0) throw new Error(`Missing required --spec, --issue, or --spec-file flag.\n${USAGE}`);
  if (provided > 1) throw new Error(`--spec, --issue, and --spec-file are mutually exclusive.\n${USAGE}`);
  if (specRaw !== undefined) return { specNumber: parsePositiveInt(specRaw, "spec"), specFile: null };
  if (issueRaw !== undefined) return { specNumber: parsePositiveInt(issueRaw, "issue"), specFile: null };
  const resolved = expandHomePath(specFileRaw!);
  return { specNumber: loadSpecFile(resolved).specNumber, specFile: resolved };
}

function mergeConfigDefaults(fileCfg: Partial<RunnerDefaults>): RunnerDefaults {
  return {
    ...DEFAULT_RUNNER_CONFIG,
    ...fileCfg,
    skillsDir:
      fileCfg.skillsDir !== undefined
        ? expandHomePath(fileCfg.skillsDir)
        : DEFAULT_RUNNER_CONFIG.skillsDir,
  };
}

export function parseCliArgs(argv: readonly string[]): CliConfig {
  const { values, bools } = parseRawArgs(argv);
  const { specNumber, specFile } = resolveTarget(values);
  const repoPath = path.resolve(values.get("repo") ?? process.cwd());
  const { config: fileCfg, sourcePath: configPath } = loadConfigFile(repoPath, values.get("config"));
  const base = mergeConfigDefaults(fileCfg);
  const [ticketRaw, builderRaw, verifierRaw, verifierModeRaw, verifyCmdRaw, baseBranchRaw] = [
    values.get("ticket"), values.get("builder"), values.get("verifier"), values.get("verifier-mode"), values.get("verify-command"), values.get("base-branch"),
  ];

  return {
    ...base,
    repoPath,
    configPath,
    specNumber,
    specFile,
    ticketNumber: ticketRaw !== undefined ? parsePositiveInt(ticketRaw, "ticket") : undefined,
    baseBranch: requireNonEmpty(baseBranchRaw ?? base.baseBranch, baseBranchRaw !== undefined ? "--base-branch" : "baseBranch"),
    integrationBranch: `integration/spec-${specNumber}`,
    builderModel: builderRaw !== undefined ? parseModelSpec(builderRaw, "builder") : base.builderModel,
    verifierModel: verifierRaw !== undefined ? parseModelSpec(verifierRaw, "verifier") : base.verifierModel,
    verifierMode: verifierModeRaw !== undefined ? parseVerifierMode(verifierModeRaw) : base.verifierMode,
    verifyCommand: requireNonEmpty(verifyCmdRaw ?? base.verifyCommand, verifyCmdRaw !== undefined ? "--verify-command" : "verifyCommand"),
    noPr: specFile !== null ? true : bools.has("no-pr"),
    dryRun: bools.has("dry-run"),
    fresh: bools.has("fresh"),
  };
}
