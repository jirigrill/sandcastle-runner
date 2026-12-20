import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { type CliConfig, parseCliArgs } from "./cli.js";
import { type PipelineDeps, runPipeline } from "./pipeline.js";
import { type RunSummary, writeRunSummary } from "./run-summary.js";
import { type SpecContext, loadSpec, selectTargetTickets } from "./spec.js";

export interface RunSpecDeps {
  readonly loadSpecFn?: typeof loadSpec;
  readonly runPipelineFn?: (config: CliConfig, spec: SpecContext, overrides?: Partial<PipelineDeps>) => Promise<RunSummary>;
  readonly writeSummaryFn?: typeof writeRunSummary;
  readonly acquireWakeLock?: () => () => void;
  readonly log?: (msg: string) => void;
}

export function acquireCaffeinate(
  platform: NodeJS.Platform = process.platform,
  pid: number = process.pid,
  spawnFn: typeof spawn = spawn,
): () => void {
  if (platform !== "darwin") return () => undefined;
  const child = spawnFn("caffeinate", ["-i", "-w", String(pid)], { stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
  return () => {
    if (!child.killed) child.kill();
  };
}

function formatDryRunPlan(config: CliConfig, spec: SpecContext): string {
  const tickets = selectTargetTickets(spec, config.ticketNumber);
  const lines = [
    `[dry-run] Spec #${spec.specNumber}: ${spec.specTitle} (${spec.repoSlug})`,
    `[dry-run] Branch: ${config.integrationBranch} (base: ${config.baseBranch}, fresh: ${String(config.fresh)}, noPr: ${String(config.noPr)})`,
    `[dry-run] Models: builder=${config.builderModel}, verifier=${config.verifierModel}`,
    `[dry-run] Verify: ${config.verifyCommand}`,
    `[dry-run] Tickets (${tickets.length}):`,
    ...tickets.map((t, i) => `  ${i + 1}. #${t.number} [${t.state}] ${t.title}`),
  ];
  return lines.join("\n");
}

export async function runSpecCli(argv: readonly string[], deps: RunSpecDeps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const loadSpecFn = deps.loadSpecFn ?? loadSpec;
  const runPipelineFn = deps.runPipelineFn ?? runPipeline;
  const writeSummaryFn = deps.writeSummaryFn ?? writeRunSummary;

  const config = parseCliArgs(argv);
  const spec = await loadSpecFn(config.repoPath, config.specNumber, config.specFile);

  if (config.dryRun) {
    log(formatDryRunPlan(config, spec));
    return 0;
  }

  const releaseWakeLock = (deps.acquireWakeLock ?? acquireCaffeinate)();
  try {
    const summary = await runPipelineFn(config, spec);
    const summaryPath = writeSummaryFn(config.repoPath, summary);
    log(`Run summary written to ${summaryPath} (status=${summary.status}).`);
    if (summary.prUrl) log(`PR: ${summary.prUrl}`);
    if (summary.error) console.error(`Run failed: ${summary.error}`);
    return summary.status === "success" ? 0 : 1;
  } finally {
    releaseWakeLock();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runSpecCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
