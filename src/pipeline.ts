import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { CliConfig } from "./cli.js";
import type { ActiveVerifyMode, VerifierMode } from "./config.js";
import {
  type ExecResult, type PreparedBranch, detectCompletedTickets, execCmd, execShell,
  getDiffStat, mustExec, parseDiffStatChangedLines, prepareBranch, pushBranch, runDeterministicGate,
} from "./git.js";
import {
  type VerifyLens, type VerifyRoundContext, formatVerifyRoundScope, getVerifyReviewFocus, loadPrompt,
} from "./prompts.js";
import { type AgentRunner, type BuilderSession, createSandcastleRunner } from "./runner.js";
import {
  type RunSummary, type TicketRunSummary, type VerifyLensSummary, type VerifyPhaseSummary, buildRunSummary,
} from "./run-summary.js";
import { type SpecContext, type TicketNode, formatClosesFooter, selectTargetTickets } from "./spec.js";

export interface PipelineDeps {
  readonly runner: AgentRunner;
  readonly prepareBranch: (repo: string, branch: string, base: string, fresh: boolean) => Promise<PreparedBranch>;
  readonly detectCompletedTickets: (repo: string, baseSha: string, nums: readonly number[]) => Promise<Set<number>>;
  readonly getHeadSha: (repo: string) => Promise<string>;
  readonly runGate: (repo: string, branch: string, preSha: string, cmd: string) => Promise<string | null>;
  readonly execShell: (cmd: string, cwd: string) => Promise<ExecResult>;
  readonly execCmd: (cmd: string, args: readonly string[], cwd: string) => Promise<ExecResult>;
  readonly hasE2eScript: (repo: string) => boolean;
  readonly pushBranch: (repo: string, branch: string, forceWithLease: boolean) => Promise<void>;
  readonly getDiffStat: (repo: string, baseSha: string) => Promise<string>;
  readonly getCommitsOnBranch: (repo: string, baseSha: string) => Promise<string>;
  readonly log: (msg: string) => void;
}

interface PipelineContext {
  readonly config: CliConfig;
  readonly spec: SpecContext;
  readonly branch: string;
  readonly baseSha: string;
  readonly deps: PipelineDeps;
}

const PackageJsonSchema = z.object({
  scripts: z.object({ "test:e2e": z.string().optional() }).optional(),
});

function defaultHasE2eScript(repoPath: string): boolean {
  const pkgPath = path.join(repoPath, "package.json");
  if (!existsSync(pkgPath)) return false;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(pkgPath, "utf8"));
  } catch {
    return false;
  }
  const parsed = PackageJsonSchema.safeParse(raw);
  return parsed.success && (parsed.data.scripts?.["test:e2e"]?.trim().length ?? 0) > 0;
}

function defaultDeps(config: CliConfig): PipelineDeps {
  return {
    runner: createSandcastleRunner({
      cwd: config.repoPath, builderModel: config.builderModel, verifierModel: config.verifierModel,
      idleTimeoutSeconds: config.idleTimeoutSeconds, allowWeb: config.allowWeb,
      builderShellOnly: config.builderShellOnly, skillsDir: config.skillsDir,
    }),
    prepareBranch, detectCompletedTickets, runGate: runDeterministicGate, execShell, execCmd,
    hasE2eScript: defaultHasE2eScript, pushBranch, getDiffStat, log: (msg) => console.log(msg),
    getHeadSha: (repo) => mustExec("git", ["rev-parse", "HEAD"], repo),
    getCommitsOnBranch: (repo, baseSha) => mustExec("git", ["log", "--oneline", `${baseSha}..HEAD`], repo),
  };
}

async function runGateWithRetries(
  ctx: PipelineContext, preSha: string, session: BuilderSession,
): Promise<{ session: BuilderSession; retries: number; error: string | null }> {
  const { config, branch, deps } = ctx;
  let cur = session;
  for (let retries = 0; ; retries++) {
    const err = await deps.runGate(config.repoPath, branch, preSha, config.verifyCommand);
    if (err === null) return { session: cur, retries, error: null };
    if (retries >= config.maxGateRetries) return { session: cur, retries, error: err };
    deps.log(`Gate failed (retry ${retries + 1}/${config.maxGateRetries}); warm-resuming Builder...`);
    cur = await deps.runner.resumeBuilder(cur, `${err}\n\nFix the gate failure, run \`${config.verifyCommand}\`, and commit cleanly on \`${branch}\`.`);
  }
}

async function runBuildPhase(
  ctx: PipelineContext, targetTickets: readonly TicketNode[],
  completed: ReadonlySet<number>, summaries: TicketRunSummary[],
): Promise<BuilderSession | null> {
  const { config, spec, branch, deps } = ctx;
  let session: BuilderSession | null = null;
  for (const ticket of targetTickets) {
    if (ticket.state === "CLOSED" || completed.has(ticket.number)) {
      summaries.push({ ticketNumber: ticket.number, title: ticket.title, status: "skipped", durationMs: 0, gateRetries: 0 });
      continue;
    }
    const t0 = Date.now();
    const preSha = await deps.getHeadSha(config.repoPath);
    const prompt = loadPrompt("build-ticket", {
      TICKET_NUMBER: String(ticket.number), TICKET_TITLE: ticket.title, TICKET_URL: ticket.url || "(offline)",
      TICKET_BODY: ticket.body, SPEC_NUMBER: String(spec.specNumber), SPEC_TITLE: spec.specTitle,
      SPEC_URL: spec.specUrl || "(offline)", SPEC_BODY: spec.specBody, INTEGRATION_BRANCH: branch,
      BASE_BRANCH: config.baseBranch, VERIFY_COMMAND: config.verifyCommand, SKILLS_DIR: config.skillsDir,
      SESSION_MODE_NOTE: session === null
        ? "You are starting a fresh Builder session for the first remaining ticket."
        : "You are resuming the warm Builder session for the next ticket in topological order.",
    });
    session = session === null
      ? await deps.runner.startBuilder(`build-${ticket.number}`, prompt)
      : await deps.runner.resumeBuilder(session, prompt);
    const gate = await runGateWithRetries(ctx, preSha, session);
    session = gate.session;
    if (gate.error !== null) {
      summaries.push({ ticketNumber: ticket.number, title: ticket.title, status: "failed", durationMs: Date.now() - t0, gateRetries: gate.retries });
      throw new Error(`Ticket #${ticket.number} exhausted ${config.maxGateRetries} gate retries: ${gate.error}`);
    }
    summaries.push({ ticketNumber: ticket.number, title: ticket.title, status: "completed", durationMs: Date.now() - t0, gateRetries: gate.retries });
  }
  return session;
}

export const PARALLEL_DIFF_LINE_THRESHOLD = 1_000;

interface VerifyModeConfig {
  readonly lenses: readonly VerifyLens[];
  readonly formatRunName: (round: number, lens: VerifyLens) => string;
  readonly formatIssue: (lens: VerifyLens, issue: string) => string;
  readonly formatSummary: (results: readonly { readonly lens: VerifyLens; readonly summary: string }[]) => string;
}

const VERIFY_MODE_CONFIG: Record<ActiveVerifyMode, VerifyModeConfig> = {
  single: {
    lenses: ["single"],
    formatRunName: (round) => `verify-round-${round}`,
    formatIssue: (_lens, issue) => issue,
    formatSummary: (results) => results[0]?.summary ?? "",
  },
  parallel: {
    lenses: ["correctness", "quality"],
    formatRunName: (round, lens) => `verify-round-${round}-${lens}`,
    formatIssue: (lens, issue) => `[${lens}] ${issue}`,
    formatSummary: (results) => results.map(({ lens, summary }) => `[${lens}] ${summary}`).join("\n"),
  },
};

function resolveVerifyMode(
  verifierMode: VerifierMode,
  ticketCount: number,
  diffStat: string,
): ActiveVerifyMode {
  if (verifierMode === "single" || verifierMode === "parallel") return verifierMode;
  return ticketCount > 1 || parseDiffStatChangedLines(diffStat) > PARALLEL_DIFF_LINE_THRESHOLD
    ? "parallel"
    : "single";
}

async function runVerifyPhase(
  ctx: PipelineContext, targetTickets: readonly TicketNode[], initialSession: BuilderSession | null,
): Promise<{ verifyPhase: VerifyPhaseSummary; error: string | null }> {
  const { config, spec, branch, baseSha, deps } = ctx;
  let session = initialSession;
  const ticketsSummary = targetTickets.map((t) => `### Ticket #${t.number}: ${t.title}\n${t.body}`).join("\n\n");
  let activeMode: ActiveVerifyMode | null = null;
  let priorRoundContext: VerifyRoundContext | null = null;

  for (let round = 1; round <= config.maxVerifyRounds; round++) {
    const [commits, diffStat] = await Promise.all([
      deps.getCommitsOnBranch(config.repoPath, baseSha), deps.getDiffStat(config.repoPath, baseSha),
    ]);
    // Resolve once from Round 1's diffStat so a fix shrinking the diff across the threshold does not flip modes mid-verify.
    activeMode ??= resolveVerifyMode(config.verifierMode, targetTickets.length, diffStat);
    const modeConfig = VERIFY_MODE_CONFIG[activeMode];
    const baseVars = {
      SPEC_NUMBER: String(spec.specNumber), SPEC_TITLE: spec.specTitle, SPEC_BODY: spec.specBody,
      TICKETS_SUMMARY: ticketsSummary, INTEGRATION_BRANCH: branch, BASE_BRANCH: config.baseBranch,
      COMMITS: commits, DIFF_STAT: diffStat, SKILLS_DIR: config.skillsDir,
      ROUND_SCOPE: formatVerifyRoundScope(round, config.maxVerifyRounds, config.baseBranch, priorRoundContext),
    };

    const lensResults = await Promise.all(
      modeConfig.lenses.map(async (lens) => {
        const runName = modeConfig.formatRunName(round, lens);
        const prompt = loadPrompt("verify-integration", {
          ...baseVars,
          REVIEW_FOCUS: getVerifyReviewFocus(lens),
        });
        const verdict = await deps.runner.runVerifier(runName, prompt);
        const approved = verdict.approved && verdict.issues.length === 0;
        const rawIssues = approved
          ? []
          : verdict.issues.length > 0
            ? verdict.issues
            : [verdict.summary || "Verifier rejected without issues."];
        return { lens, verdict, approved, rawIssues };
      }),
    );

    const lenses: VerifyLensSummary[] = lensResults.map(({ lens, approved, rawIssues }) => ({
      name: lens,
      approved,
      blockingIssuesCount: rawIssues.length,
    }));

    if (lensResults.every((r) => r.approved)) {
      return {
        verifyPhase: {
          rounds: round,
          approved: true,
          blockingIssuesRemaining: 0,
          mode: activeMode,
          lenses,
        },
        error: null,
      };
    }

    const seenIssues = new Set<string>();
    const mergedIssues: string[] = [];
    for (const { lens, rawIssues } of lensResults) {
      for (const raw of rawIssues) {
        const key = raw.trim().toLowerCase();
        if (seenIssues.has(key)) continue;
        seenIssues.add(key);
        mergedIssues.push(modeConfig.formatIssue(lens, raw));
      }
    }

    const failedVerifyPhase: VerifyPhaseSummary = {
      rounds: round,
      approved: false,
      blockingIssuesRemaining: mergedIssues.length,
      mode: activeMode,
      lenses,
    };
    if (round >= config.maxVerifyRounds) {
      return {
        verifyPhase: failedVerifyPhase,
        error: `Verify phase exhausted after ${round} round(s) with ${mergedIssues.length} blocking issue(s).`,
      };
    }

    const reviewSummary = modeConfig.formatSummary(
      lensResults.map(({ lens, verdict }) => ({ lens, summary: verdict.summary })),
    );
    const preFixSha = await deps.getHeadSha(config.repoPath);
    const fixPrompt = loadPrompt("fix-review", {
      VERIFY_ROUND: String(round), MAX_VERIFY_ROUNDS: String(config.maxVerifyRounds),
      INTEGRATION_BRANCH: branch, VERIFY_COMMAND: config.verifyCommand,
      REVIEW_SUMMARY: reviewSummary, ISSUES_LIST: mergedIssues.map((i, idx) => `${idx + 1}. ${i}`).join("\n"),
    });
    session = session === null
      ? await deps.runner.startBuilder(`fix-round-${round}`, fixPrompt)
      : await deps.runner.resumeBuilder(session, fixPrompt);
    const gate = await runGateWithRetries(ctx, preFixSha, session);
    session = gate.session;
    if (gate.error !== null) {
      return { verifyPhase: failedVerifyPhase, error: `Fix round ${round} exhausted gate retries: ${gate.error}` };
    }
    priorRoundContext = { preFixSha, issues: mergedIssues };
  }

  throw new Error("Verify phase failed.");
}

async function mustGh(deps: PipelineDeps, args: readonly string[], cwd: string): Promise<string> {
  const res = await deps.execCmd("gh", args, cwd);
  if (res.exitCode !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed:\n${res.stderr || res.stdout}`);
  return res.stdout.trim();
}

async function ensurePrUrl(ctx: PipelineContext): Promise<string> {
  const { config, spec, branch, deps } = ctx;
  const viewRes = await deps.execCmd("gh", ["pr", "view", branch, "--json", "url", "--jq", ".url"], config.repoPath);
  const existing = viewRes.exitCode === 0 ? viewRes.stdout.trim() : "";
  if (existing) return existing;
  return mustGh(
    deps,
    ["pr", "create", "--draft", "--base", config.baseBranch, "--head", branch, "--title", `feat: ${spec.specTitle} (#${spec.specNumber})`, "--body", "WIP"],
    config.repoPath,
  );
}

async function runFinalizePhase(ctx: PipelineContext, completedTicketNums: readonly number[]): Promise<string | null> {
  const { config, spec, branch, baseSha, deps } = ctx;
  const verifyRes = await deps.execShell(config.verifyCommand, config.repoPath);
  if (verifyRes.exitCode !== 0) throw new Error(`Final verification \`${config.verifyCommand}\` failed:\n${verifyRes.stderr || verifyRes.stdout}`);
  const summaryLines = [`- \`${config.verifyCommand}\`: PASS`];
  if (deps.hasE2eScript(config.repoPath)) {
    const e2eRes = await deps.execShell("pnpm test:e2e", config.repoPath);
    if (e2eRes.exitCode !== 0) throw new Error(`Final E2E verification \`pnpm test:e2e\` failed:\n${e2eRes.stderr || e2eRes.stdout}`);
    summaryLines.push("- `pnpm test:e2e`: PASS");
  }
  if (config.noPr || config.specFile !== null) return null;

  await deps.pushBranch(config.repoPath, branch, config.fresh);
  const prUrl = await ensurePrUrl(ctx);
  const [commits, diffStat] = await Promise.all([deps.getCommitsOnBranch(config.repoPath, baseSha), deps.getDiffStat(config.repoPath, baseSha)]);
  const specComplete = config.ticketNumber === undefined || spec.isStandalone || spec.tickets.length <= 1;
  const body = await deps.runner.runPrBody("pr-body", loadPrompt("pr-body", {
    INTEGRATION_BRANCH: branch, BASE_BRANCH: config.baseBranch, SCOPE_DESCRIPTION: specComplete ? "all tickets" : `ticket #${config.ticketNumber}`,
    SPEC_NUMBER: String(spec.specNumber), SPEC_TITLE: spec.specTitle, SPEC_BODY: spec.specBody,
    COMMITS: commits, DIFF_STAT: diffStat, VERIFICATION_SUMMARY: summaryLines.join("\n"),
    VERIFY_COMMAND: config.verifyCommand, SKILLS_DIR: config.skillsDir,
  }));
  const footer = formatClosesFooter(spec.specNumber, completedTicketNums, specComplete);
  await mustGh(deps, ["pr", "edit", prUrl, "--body", footer ? `${body.trim()}\n\n${footer}` : body.trim()], config.repoPath);
  if (specComplete) await mustGh(deps, ["pr", "ready", prUrl], config.repoPath);
  return prUrl;
}

export async function runPipeline(config: CliConfig, spec: SpecContext, overrides: Partial<PipelineDeps> = {}): Promise<RunSummary> {
  const deps: PipelineDeps = { ...defaultDeps(config), ...overrides };
  const startedAt = Date.now();
  const tickets: TicketRunSummary[] = [];
  let verifyPhase: VerifyPhaseSummary | null = null;
  let prUrl: string | null = null;
  let error: string | null = null;

  try {
    const targetTickets = selectTargetTickets(spec, config.ticketNumber);
    const { branch, baseSha } = await deps.prepareBranch(config.repoPath, config.integrationBranch, config.baseBranch, config.fresh);
    const ctx: PipelineContext = { config, spec, branch, baseSha, deps };
    const completed = await deps.detectCompletedTickets(config.repoPath, baseSha, targetTickets.map((t) => t.number));
    const session = await runBuildPhase(ctx, targetTickets, completed, tickets);
    const verify = await runVerifyPhase(ctx, targetTickets, session);
    verifyPhase = verify.verifyPhase;
    if (verify.error !== null) throw new Error(verify.error);
    const prTicketNums = [
      ...targetTickets.filter((t) => completed.has(t.number) && t.state !== "CLOSED").map((t) => t.number),
      ...tickets.filter((t) => t.status === "completed").map((t) => t.ticketNumber),
    ];
    prUrl = await runFinalizePhase(ctx, prTicketNums);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  return buildRunSummary({
    spec: { number: spec.specNumber, title: spec.specTitle, url: spec.specUrl, repoSlug: spec.repoSlug, isStandalone: spec.isStandalone },
    config: {
      builderModel: config.builderModel, verifierModel: config.verifierModel, verifierMode: config.verifierMode,
      verifyCommand: config.verifyCommand, allowWeb: config.allowWeb, maxVerifyRounds: config.maxVerifyRounds, maxGateRetries: config.maxGateRetries,
    },
    status: error === null ? "success" : "failed",
    durationMs: Date.now() - startedAt,
    error, prUrl, tickets, verifyPhase,
  });
}
