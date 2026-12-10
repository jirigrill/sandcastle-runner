import path from "node:path";

export interface CliConfig {
  readonly repoPath: string;
  readonly specNumber: number;
  readonly ticketNumber: number | undefined;
  readonly integrationBranch: string;
  readonly builderModel: string;
  readonly verifierModels: readonly string[];
  readonly maxRounds: number;
  readonly builderMaxIterations: number;
  readonly concurrency: number;
  readonly dryRun: boolean;
  readonly builderShellOnly: boolean;
  readonly noPr: boolean;
  readonly resumeTicket: boolean;
}

const USAGE =
  "Usage: pnpm run:spec -- --repo <path> --spec <issue-number> [--ticket <issue-number>] " +
  "[--integration <branch>] [--builder <model>] [--verifiers <m1,m2>] " +
  "[--max-rounds 4] [--builder-iterations 5] [--concurrency 3] [--builder-shell-only] [--resume-ticket] [--no-pr] [--dry-run]";

const DEFAULT_VERIFIER_MODELS = [
  "opencode-go/hy4-flash",
  "opencode-go/qwen3.8-flash",
] as const;

function parseModelList(raw: string | undefined, fallback: readonly string[]): readonly string[] {
  if (raw === undefined) {
    return fallback;
  }
  const models = raw
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m.length > 0);
  if (models.length === 0) {
    throw new Error(`--verifiers must contain at least one model.\n${USAGE}`);
  }
  return models;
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
  let builderShellOnly = false;
  let noPr = false;
  let resumeTicket = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined || arg === "--") {
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--builder-shell-only") {
      builderShellOnly = true;
      continue;
    }
    if (arg === "--no-pr") {
      noPr = true;
      continue;
    }
    if (arg === "--resume-ticket") {
      resumeTicket = true;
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

  return {
    repoPath: path.resolve(flags.get("repo") ?? process.cwd()),
    specNumber,
    ticketNumber,
    integrationBranch: flags.get("integration") ?? `integration/spec-${specNumber}`,
    builderModel: flags.get("builder") ?? "opencode-go/deepseek-v4.1-flash",
    verifierModels: parseModelList(
      flags.get("verifiers") ?? flags.get("verifier"),
      DEFAULT_VERIFIER_MODELS,
    ),
    maxRounds: parsePositiveInt(flags.get("max-rounds"), 4, "max-rounds"),
    builderMaxIterations: parsePositiveInt(
      flags.get("builder-iterations"),
      5,
      "builder-iterations",
    ),
    concurrency: parsePositiveInt(flags.get("concurrency"), 3, "concurrency"),
    dryRun,
    builderShellOnly,
    noPr,
    resumeTicket,
  };
}
