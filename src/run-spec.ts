import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Output, run } from "@ai-hero/sandcastle";
import { z } from "zod";
import { parseCliArgs, type CliConfig } from "./cli.js";
import { resolveExecutionMode } from "./mode-router.js";
import { createOpenCodeTriageAdapter } from "./triage.js";
import {
  createDirectRunnerDeps,
  runDirectTicket,
  type DirectFinalizeRequest,
} from "./direct-runner.js";
import {
  createSubagentsRunnerDeps,
  runSubagentsSpec,
  type SubagentsFinalizeRequest,
} from "./subagents-runner.js";
import { withTransientRetry } from "./retry.js";
import {
  DEFAULT_MAX_FINAL_REVIEW_ROUNDS,
  finalizeIntegrationBranch,
  type FinalVerificationOutcome,
} from "./finalization.js";
import {
  ensureDraftPr,
  formatClosesFooter,
  loadSpecGraph,
  markPrReady,
  updatePrBody,
  type SpecContext,
} from "./github.js";
import {
  buildRunSummary,
  makeSkippedTicketSummary,
  writeRunSummary,
  type FinalIntegrationReviewSummary,
  type PostFlightGateSummary,
  type RunStatus,
  type TicketRunSummary,
} from "./run-summary.js";
import {
  PLAYWRIGHT_CACHE_DIR,
  PROMPTS_DIR,
  createAgent,
  createSandbox,
  createSandboxHooks,
} from "./sandbox.js";
import { runDagScheduler } from "./scheduler.js";
import { loadSpecFile } from "./spec-file.js";
import {
  AsyncMutex,
  cleanupOrphanedRepoProcesses,
  execCmd,
  execShellCommand,
  mustExec,
} from "./shell.js";
import { runTicketPipeline } from "./ticket-pipeline.js";
import {
  captureVerificationEvidence,
  formatVerificationEvidence,
  persistVerificationCommandOutput,
  type PersistedVerificationEvidence,
} from "./verification-evidence.js";
import { runConsensusReview } from "./verifier.js";

export const REQUIRED_SKILLS = ["tdd", "codebase-design", "code-review", "pr"] as const;

export function formatMissingSkillsWarning(skillsDir: string): string | null {
  const missing = REQUIRED_SKILLS.filter(
    (skill) => !existsSync(path.join(skillsDir, skill, "SKILL.md")),
  );
  if (missing.length === 0) {
    return null;
  }
  return (
    `[pre-flight] Warning: missing required skill(s) in ${skillsDir}: ${missing.join(", ")}. ` +
    `Install them (e.g. \`npx skills add mattpocock/skills ${missing.map((s) => `--skill ${s}`).join(" ")}\`) ` +
    `or point \`skillsDir\` in sandcastle.config.json to your skills directory.`
  );
}

export function formatPlaywrightCacheWarning(
  cacheDir: string = PLAYWRIGHT_CACHE_DIR,
): string | null {
  if (existsSync(cacheDir)) {
    return null;
  }
  return (
    `[pre-flight] Warning: Playwright browser cache not found at ${cacheDir}. ` +
    `Playwright E2E tests inside the Seatbelt sandbox will fail without cached browsers. ` +
    `Run \`npx playwright install chromium\` on the host before starting.`
  );
}

const PackageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()).optional(),
});

function hasScript(repoPath: string, scriptName: string): boolean {
  try {
    const raw = readFileSync(path.join(repoPath, "package.json"), "utf8");
    const parsed = PackageJsonSchema.parse(JSON.parse(raw));
    return parsed.scripts?.[scriptName] !== undefined;
  } catch {
    return false;
  }
}

export async function runHostFinalVerification(
  repoPath: string,
  specNumber: number,
  verifyCommand: string,
): Promise<FinalVerificationOutcome> {
  const entries: PersistedVerificationEvidence[] = [];

  const verifyRes = await execShellCommand(verifyCommand, repoPath);
  const verifyEntry = persistVerificationCommandOutput(repoPath, {
    command: verifyCommand,
    logFileName: `spec-${specNumber}-verify.log`,
    exitCode: verifyRes.exitCode,
    stdout: verifyRes.stdout,
    stderr: verifyRes.stderr,
  });
  entries.push(verifyEntry);

  if (verifyRes.exitCode !== 0) {
    return {
      passed: false,
      summary: formatVerificationEvidence(entries),
      failureMessage: `Final \`${verifyCommand}\` failed (log: ${verifyEntry.relativeLogPath}):\n${verifyRes.stdout}\n${verifyRes.stderr}`,
    };
  }

  if (hasScript(repoPath, "test:e2e")) {
    const cleanedPids = await cleanupOrphanedRepoProcesses(repoPath);
    if (cleanedPids.length > 0) {
      console.log(
        `Cleaned up ${cleanedPids.length} lingering worktree/preview process(es) before E2E: ${cleanedPids.join(", ")}`,
      );
    }
    console.log("Running pnpm test:e2e on integration branch...");
    const e2eRes = await execCmd("pnpm", ["test:e2e"], repoPath);
    const e2eEntry = persistVerificationCommandOutput(repoPath, {
      command: "pnpm test:e2e",
      logFileName: `spec-${specNumber}-test-e2e.log`,
      exitCode: e2eRes.exitCode,
      stdout: e2eRes.stdout,
      stderr: e2eRes.stderr,
    });
    entries.push(e2eEntry);
    if (e2eRes.exitCode !== 0) {
      return {
        passed: false,
        summary: formatVerificationEvidence(entries),
        failureMessage: `Final pnpm test:e2e failed (log: ${e2eEntry.relativeLogPath}):\n${e2eRes.stdout}\n${e2eRes.stderr}`,
      };
    }
  }

  return {
    passed: true,
    summary: formatVerificationEvidence(entries),
  };
}

async function detectCompletedTicketsOnBranch(
  repoPath: string,
  tickets: SpecContext["tickets"],
  branchRef = "HEAD",
  baseBranch = "main",
): Promise<Set<number>> {
  const completed = new Set<number>(
    tickets.filter((t) => t.state === "CLOSED").map((t) => t.number),
  );
  const log = await execCmd("git", ["log", `${baseBranch}..${branchRef}`, "--format=%s"], repoPath);
  if (log.exitCode === 0) {
    for (const line of log.stdout.split("\n")) {
      const match = /^feat: complete ticket #(\d+)\b/.exec(line.trim());
      if (match?.[1] !== undefined) {
        completed.add(Number(match[1]));
      }
    }
  }
  return completed;
}

async function generateAndApplyPrBody(
  repoPath: string,
  verifierModel: string,
  integrationBranch: string,
  ctx: SpecContext,
  prUrl: string,
  completedTicketNumbers: readonly number[],
  specComplete: boolean,
  verificationSummary: string,
  skillsDir: string,
  verifyCommand: string,
  allowWeb: boolean,
): Promise<void> {
  const scopeDescription = ctx.isStandalone
    ? `standalone issue #${ctx.specNumber}`
    : specComplete
      ? `all ${ctx.tickets.length} tickets`
      : `ticket(s) ${completedTicketNumbers.map((n) => `#${n}`).join(", ")}`;

  console.log(`Generating PR body via pr skill (${verifierModel})...`);
  const result = await withTransientRetry(
    () =>
      run({
        name: `spec-${ctx.specNumber}-pr-body`,
        cwd: repoPath,
        agent: createAgent(verifierModel, { allowWeb }),
        sandbox: createSandbox(skillsDir),
        hooks: createSandboxHooks(),
        branchStrategy: { type: "head" },
        promptFile: path.join(PROMPTS_DIR, "pr-body-prompt.md"),
        promptArgs: {
          INTEGRATION_BRANCH: integrationBranch,
          SCOPE_DESCRIPTION: scopeDescription,
          SPEC_NUMBER: String(ctx.specNumber),
          SPEC_TITLE: ctx.specTitle,
          SPEC_BODY: ctx.specBody,
          VERIFICATION_SUMMARY: verificationSummary,
          SKILLS_DIR: skillsDir,
          VERIFY_COMMAND: verifyCommand,
        },
        output: Output.string({
          tag: "pr-body",
          maxRetries: 2,
        }),
      }),
    { label: `spec #${ctx.specNumber} pr-body` },
  );

  const closes = formatClosesFooter(ctx.specNumber, completedTicketNumbers, specComplete);
  const finalBody =
    closes.length > 0 ? `${result.output.trim()}\n\n${closes}` : result.output.trim();
  await updatePrBody(repoPath, ctx.repoSlug, prUrl, finalBody);
  console.log(`Updated PR body: ${prUrl}`);
}

export async function prepareIntegrationBranch(
  repoPath: string,
  branch: string,
  baseBranch: string,
): Promise<void> {
  const status = await mustExec(
    "git",
    ["status", "--porcelain", "--", ":!.sandcastle"],
    repoPath,
  );
  if (status.length > 0) {
    throw new Error(
      `Target repo ${repoPath} has uncommitted changes. Commit or stash first:\n${status}`,
    );
  }
  const exists = (await execCmd("git", ["rev-parse", "--verify", branch], repoPath)).exitCode === 0;
  if (exists) {
    await mustExec("git", ["checkout", branch], repoPath);
  } else {
    await mustExec("git", ["checkout", "-b", branch, baseBranch], repoPath);
  }
}

export interface DirectFinalizationState {
  applicable: boolean;
  rounds: number;
  approved: boolean;
  verificationPassed: boolean | null;
}

export interface DirectFinalizationDeps {
  readonly finalizeIntegrationBranch: typeof finalizeIntegrationBranch;
  readonly ensureDraftPr: typeof ensureDraftPr;
  readonly generateAndApplyPrBody: typeof generateAndApplyPrBody;
  readonly runHostFinalVerification: typeof runHostFinalVerification;
  readonly markPrReady: typeof markPrReady;
  readonly mustExec: typeof mustExec;
}

const defaultDirectFinalizationDeps: DirectFinalizationDeps = {
  finalizeIntegrationBranch,
  ensureDraftPr,
  generateAndApplyPrBody,
  runHostFinalVerification,
  markPrReady,
  mustExec,
};

interface WarmSessionFinalizeRequest {
  readonly repoPath: string;
  readonly integrationBranch: string;
  readonly spec: SpecContext;
  readonly noPr: boolean;
}

async function finalizeWarmSessionPr(params: {
  readonly request: WarmSessionFinalizeRequest;
  readonly config: CliConfig;
  readonly finalIntegrationState: DirectFinalizationState;
  readonly ticketNumbers: readonly number[];
  readonly allComplete: boolean;
  readonly skipMessage: string;
  readonly deps?: Partial<DirectFinalizationDeps>;
}): Promise<Awaited<ReturnType<typeof finalizeIntegrationBranch>>> {
  const { request, config, finalIntegrationState, ticketNumbers, allComplete, skipMessage } =
    params;
  const deps = { ...defaultDirectFinalizationDeps, ...params.deps };
  const ctx = request.spec;
  finalIntegrationState.applicable = true;
  finalIntegrationState.rounds = 0;

  const finalization = await deps.finalizeIntegrationBranch({
    isStandalone: true,
    noPr: request.noPr,
    deps: {
      runFinalReview: () => {
        throw new Error(skipMessage);
      },
      runFinalFix: () => {
        throw new Error(skipMessage);
      },
      getWorkingTreeStatus: () =>
        deps.mustExec("git", ["status", "--porcelain", "--", ":!.sandcastle"], request.repoPath),
      runFinalVerification: async () => {
        const outcome = await deps.runHostFinalVerification(
          request.repoPath,
          ctx.specNumber,
          config.verifyCommand,
        );
        finalIntegrationState.verificationPassed = outcome.passed;
        return outcome;
      },
      syncAndPushDraftPr: async () => {
        if (!config.resumeTicket) {
          await deps.mustExec(
            "git",
            ["push", "--force-with-lease", "origin", request.integrationBranch],
            request.repoPath,
          );
        }
        return deps.ensureDraftPr(
          request.repoPath,
          ctx,
          request.integrationBranch,
          ticketNumbers,
          allComplete,
        );
      },
      updatePrBodyWithEvidence: async (prUrl, verificationSummary) => {
        await deps.generateAndApplyPrBody(
          request.repoPath,
          config.prModel,
          request.integrationBranch,
          ctx,
          prUrl,
          ticketNumbers,
          allComplete,
          verificationSummary,
          config.skillsDir,
          config.verifyCommand,
          config.allowWeb,
        );
      },
      markPrReady: (prUrl) =>
        allComplete
          ? deps.markPrReady(request.repoPath, ctx.repoSlug, prUrl)
          : Promise.resolve(),
    },
  });
  finalIntegrationState.approved = finalization.approved;
  return finalization;
}

export async function finalizeDirectTicket(params: {
  readonly request: DirectFinalizeRequest;
  readonly config: CliConfig;
  readonly finalIntegrationState: DirectFinalizationState;
  readonly deps?: Partial<DirectFinalizationDeps>;
}): Promise<void> {
  const { request, config, finalIntegrationState } = params;
  const { ticket, spec: ctx } = request;
  const allComplete = ctx.isStandalone || ctx.tickets.length === 1;
  const finalization = await finalizeWarmSessionPr({
    request,
    config,
    finalIntegrationState,
    ticketNumbers: [ticket.number],
    allComplete,
    skipMessage: "Direct mode skips finalIntegrationReview.",
    deps: params.deps,
  });
  if (!config.noPr && finalization.prUrl !== null) {
    if (allComplete) {
      console.log(`\nTicket #${ticket.number} draft PR ready: ${finalization.prUrl}`);
    } else {
      console.log(
        `\nTicket #${ticket.number} complete! Draft PR stays draft: ${finalization.prUrl}`,
      );
    }
  } else {
    console.log(
      `\nTicket #${ticket.number} complete!${config.noPr ? " (no-PR mode)" : ""}`,
    );
  }
}

export async function finalizeSubagentsSpec(params: {
  readonly request: SubagentsFinalizeRequest;
  readonly config: CliConfig;
  readonly finalIntegrationState: DirectFinalizationState;
  readonly deps?: Partial<DirectFinalizationDeps>;
}): Promise<void> {
  const { request, config, finalIntegrationState } = params;
  const ctx = request.spec;
  const ticketNumbers = ctx.tickets.map((ticket) => ticket.number);
  const allComplete = request.allComplete;
  const finalization = await finalizeWarmSessionPr({
    request,
    config,
    finalIntegrationState,
    ticketNumbers,
    allComplete,
    skipMessage: "Subagents mode skips finalIntegrationReview.",
    deps: params.deps,
  });
  if (!config.noPr && finalization.prUrl !== null) {
    if (allComplete) {
      console.log(`\nSpec #${ctx.specNumber} complete! Draft PR ready: ${finalization.prUrl}`);
    } else {
      console.log(
        `\nTicket(s) ${ticketNumbers.map((number) => `#${number}`).join(", ")} complete! Draft PR stays draft: ${finalization.prUrl}`,
      );
    }
  } else {
    console.log(
      `\nSpec #${ctx.specNumber} complete!${config.noPr ? " (no-PR mode)" : ""}`,
    );
  }
}

async function main(): Promise<void> {
  const runStartedAt = Date.now();
  const config = parseCliArgs(process.argv.slice(2));
  const ctx =
    config.specFile !== null
      ? loadSpecFile(config.specFile)
      : await loadSpecGraph(config.repoPath, config.specNumber);

  console.log(
    `Spec #${ctx.specNumber}: ${ctx.specTitle}${ctx.isStandalone ? " (standalone issue)" : ""}`,
  );
  console.log(`Repo: ${ctx.repoSlug} (${config.repoPath})`);
  if (config.configPath !== null) {
    console.log(`Config: ${config.configPath}`);
  }

  const triageAdapter =
    config.triageModel !== null
      ? createOpenCodeTriageAdapter({
          model: config.triageModel,
          cwd: config.repoPath,
          skillsDir: config.skillsDir,
          allowWeb: config.allowWeb,
        })
      : null;
  const triageTicket =
    config.ticketNumber !== undefined
      ? ctx.tickets.find((ticket) => ticket.number === config.ticketNumber)
      : ctx.tickets.length === 1
        ? ctx.tickets[0]
        : undefined;
  const { executionMode, modeReason } = await resolveExecutionMode({
    mode: config.mode,
    tickets: ctx.tickets,
    ticketNumber: config.ticketNumber,
    triageEnabled: config.triageModel !== null && !config.dryRun,
    triageAdapter,
    triageInput:
      triageTicket !== undefined
        ? { issueTitle: triageTicket.title, issueBody: triageTicket.body }
        : undefined,
  });
  console.log(
    `Mode: ${executionMode} (${modeReason}) | Builder: ${config.builderModel}${config.builderShellOnly ? " (shell-only)" : " (full-tools)"} | Verifiers: ${config.verifierModels.join(", ")} (timeout ${config.verifierIdleTimeoutSeconds}s)`,
  );
  console.log(
    `Base: ${config.baseBranch} | Integration: ${config.integrationBranch} | Max rounds: ${config.maxRounds} | Builder iterations: ${config.builderMaxIterations} | Concurrency: ${config.concurrency}${config.resumeTicket ? " | Resume-ticket mode" : " | Fresh-ticket mode"}${config.noPr ? " | No-PR mode" : ""}`,
  );
  console.log(
    `Verify: ${config.verifyCommand} | Verifier web access: ${config.allowWeb ? "enabled" : "disabled"}`,
  );
  const skillsWarning = formatMissingSkillsWarning(config.skillsDir);
  if (skillsWarning !== null) {
    console.warn(skillsWarning);
  }
  const playwrightWarning = formatPlaywrightCacheWarning();
  if (playwrightWarning !== null) {
    console.warn(playwrightWarning);
  }
  console.log(`\nTask graph (${ctx.tickets.length} tickets):`);
  for (const t of ctx.tickets) {
    const blockers =
      t.blockedBy.length > 0
        ? `blocked by ${t.blockedBy.map((b) => `#${b}`).join(", ")}`
        : "READY";
    const marker = config.ticketNumber === t.number ? " <-- SELECTED" : "";
    console.log(`  #${t.number} [${t.state}] ${t.title} (${blockers})${marker}`);
  }

  const branchExists =
    (await execCmd("git", ["rev-parse", "--verify", config.integrationBranch], config.repoPath))
      .exitCode === 0;
  const preCompletedTickets = branchExists
    ? await detectCompletedTicketsOnBranch(
        config.repoPath,
        ctx.tickets,
        config.integrationBranch,
        config.baseBranch,
      )
    : new Set<number>(ctx.tickets.filter((t) => t.state === "CLOSED").map((t) => t.number));

  let selectedTicket = undefined;
  if (config.ticketNumber !== undefined) {
    selectedTicket = ctx.tickets.find((t) => t.number === config.ticketNumber);
    if (selectedTicket === undefined) {
      throw new Error(
        `Ticket #${config.ticketNumber} is not a sub-issue of Spec #${ctx.specNumber}.`,
      );
    }
    const openBlockers = selectedTicket.blockedBy.filter((blockerNum) => {
      if (preCompletedTickets.has(blockerNum)) {
        return false;
      }
      const blocker = ctx.tickets.find((t) => t.number === blockerNum);
      return blocker !== undefined && blocker.state !== "CLOSED";
    });
    if (openBlockers.length > 0) {
      throw new Error(
        `Ticket #${selectedTicket.number} is blocked by open ticket(s): ${openBlockers.map((b) => `#${b}`).join(", ")}`,
      );
    }
    console.log(
      `\nSingle-ticket mode: will run only #${selectedTicket.number}${config.noPr ? " (no-PR mode)" : " (Draft PR stays draft)"}.`,
    );
  }

  const directTicket =
    executionMode === "direct"
      ? (selectedTicket ?? (ctx.tickets.length === 1 ? ctx.tickets[0] : undefined))
      : undefined;

  if (config.dryRun) {
    console.log("\n--dry-run enabled; exiting without running agents.");
    return;
  }

  const ticketSummaries = new Map<number, TicketRunSummary>();
  for (const ticket of ctx.tickets) {
    ticketSummaries.set(ticket.number, makeSkippedTicketSummary(ticket));
  }
  const finalIntegrationState: {
    applicable: boolean;
    rounds: number;
    approved: boolean;
    verificationPassed: boolean | null;
  } = {
    applicable: false,
    rounds: 0,
    approved: false,
    verificationPassed: null,
  };
  let runStatus: RunStatus = "failed";
  let postFlightGateSummary: PostFlightGateSummary | null = null;
  const recordTicketTelemetry = (summary: TicketRunSummary): void => {
    ticketSummaries.set(summary.ticketNumber, summary);
  };

  try {
    if (executionMode === "direct") {
      if (directTicket === undefined) {
        throw new Error(
          "--mode direct requires a single-ticket Spec or an explicit --ticket <number>.",
        );
      }
      const ticket = directTicket;
      await runDirectTicket({
        config,
        ctx,
        ticket,
        deps: createDirectRunnerDeps((request) =>
          finalizeDirectTicket({ request, config, finalIntegrationState }),
        ),
        triageAdapter,
        onTelemetry: recordTicketTelemetry,
        onPostFlightGate: (summary) => {
          postFlightGateSummary = summary;
        },
      });
      runStatus = "success";
      return;
    }

    if (executionMode === "subagents") {
      await runSubagentsSpec({
        config,
        ctx,
        deps: createSubagentsRunnerDeps((request) =>
          finalizeSubagentsSpec({ request, config, finalIntegrationState }),
        ),
        onTelemetry: recordTicketTelemetry,
      });
      runStatus = "success";
      return;
    }

    await prepareIntegrationBranch(config.repoPath, config.integrationBranch, config.baseBranch);

    const hostRepoMutex = new AsyncMutex();
    const completedTickets = await detectCompletedTicketsOnBranch(
      config.repoPath,
      ctx.tickets,
      "HEAD",
      config.baseBranch,
    );
    let draftPrUrl: string | null = null;
    const syncDraftPr = async (mergedTicketNumber?: number): Promise<void> => {
      if (mergedTicketNumber !== undefined) {
        completedTickets.add(mergedTicketNumber);
      }
      if (config.noPr) {
        return;
      }
      const allComplete = ctx.tickets.every((t) => completedTickets.has(t.number));
      draftPrUrl ??= await ensureDraftPr(
        config.repoPath,
        ctx,
        config.integrationBranch,
        [...completedTickets],
        allComplete,
      );
    };

    if (selectedTicket !== undefined) {
      await runTicketPipeline(
        config,
        ctx,
        selectedTicket,
        hostRepoMutex,
        () => syncDraftPr(selectedTicket.number),
        recordTicketTelemetry,
      );
      const verifyRes = await execShellCommand(config.verifyCommand, config.repoPath);
      const verificationPassed = verifyRes.exitCode === 0;
      finalIntegrationState.applicable = true;
      finalIntegrationState.rounds = 0;
      finalIntegrationState.approved = verificationPassed;
      finalIntegrationState.verificationPassed = verificationPassed;
      const { formatted: verificationSummary } = captureVerificationEvidence(config.repoPath, [
        {
          command: config.verifyCommand,
          logFileName: `spec-${ctx.specNumber}-ticket-${selectedTicket.number}-verify.log`,
          exitCode: verifyRes.exitCode,
          stdout: verifyRes.stdout,
          stderr: verifyRes.stderr,
        },
      ]);
      if (!config.noPr) {
        await mustExec("git", ["push", "origin", config.integrationBranch], config.repoPath);
        if (draftPrUrl !== null) {
          const allComplete = ctx.tickets.every((t) => completedTickets.has(t.number));
          await generateAndApplyPrBody(
            config.repoPath,
            config.prModel,
            config.integrationBranch,
            ctx,
            draftPrUrl,
            [...completedTickets],
            allComplete,
            verificationSummary,
            config.skillsDir,
            config.verifyCommand,
            config.allowWeb,
          );
        }
      }
      console.log(
        `\nSingle ticket #${selectedTicket.number} complete!${config.noPr ? " (no-PR mode)" : ` Draft PR: ${draftPrUrl ?? "(none)"}`}`,
      );
      runStatus = "success";
      return;
    }

    if (completedTickets.size > 0) {
      const skipped = [...completedTickets]
        .sort((a, b) => a - b)
        .map((n) => `#${n}`)
        .join(", ");
      console.log(`\nResuming ${config.integrationBranch}: skipping already-completed ticket(s): ${skipped}`);
    }

    await runDagScheduler(
      ctx.tickets,
      config.concurrency,
      (ticket) =>
        runTicketPipeline(
          config,
          ctx,
          ticket,
          hostRepoMutex,
          () => syncDraftPr(ticket.number),
          recordTicketTelemetry,
        ),
      completedTickets,
    );

    if (ctx.isStandalone) {
      console.log(
        `\nStandalone issue #${ctx.specNumber} complete! Skipping redundant final review.`,
      );
    } else {
      console.log(
        `\nAll ${ctx.tickets.length} tickets complete! Starting bounded final review (max ${DEFAULT_MAX_FINAL_REVIEW_ROUNDS} rounds; ${config.verifierModels.join(", ")})...`,
      );
    }

    finalIntegrationState.applicable = true;
    const finalization = await finalizeIntegrationBranch({
      isStandalone: ctx.isStandalone,
      noPr: config.noPr,
      maxFinalReviewRounds: DEFAULT_MAX_FINAL_REVIEW_ROUNDS,
      deps: {
        runFinalReview: (round) => {
          finalIntegrationState.rounds = round;
          console.log(
            `\n[spec #${ctx.specNumber}] Final review round ${round}/${DEFAULT_MAX_FINAL_REVIEW_ROUNDS} (${config.verifierModels.join(", ")})...`,
          );
          return runConsensusReview({
            runPrefix: `spec-${ctx.specNumber}-final-review-r${round}`,
            logPrefix: `[spec #${ctx.specNumber}]`,
            reviewSubject: `final integration branch ${config.integrationBranch} for Spec #${ctx.specNumber} (${ctx.specTitle})`,
            cwd: config.repoPath,
            verifierModels: config.verifierModels,
            promptFile: path.join(PROMPTS_DIR, "final-review-prompt.md"),
            idleTimeoutSeconds: config.verifierIdleTimeoutSeconds,
            skillsDir: config.skillsDir,
            allowWeb: config.allowWeb,
            promptArgs: {
              INTEGRATION_BRANCH: config.integrationBranch,
              SPEC_NUMBER: String(ctx.specNumber),
              SPEC_TITLE: ctx.specTitle,
              SPEC_BODY: ctx.specBody,
              SKILLS_DIR: config.skillsDir,
              VERIFY_COMMAND: config.verifyCommand,
            },
          });
        },
        runFinalFix: async (round, issues) => {
          await withTransientRetry(
            () =>
              run({
                name: `spec-${ctx.specNumber}-final-fix-r${round}`,
                cwd: config.repoPath,
                agent: createAgent(config.builderModel, {
                  shellOnly: config.builderShellOnly,
                  allowWeb: config.allowWeb,
                }),
                sandbox: createSandbox(config.skillsDir),
                hooks: createSandboxHooks(),
                branchStrategy: { type: "head" },
                maxIterations: 3,
                idleTimeoutSeconds: config.verifierIdleTimeoutSeconds,
                promptFile: path.join(PROMPTS_DIR, "final-fix-prompt.md"),
                promptArgs: {
                  INTEGRATION_BRANCH: config.integrationBranch,
                  SPEC_NUMBER: String(ctx.specNumber),
                  SPEC_TITLE: ctx.specTitle,
                  ISSUES_BLOCK: issues.map((issue, idx) => `${idx + 1}. ${issue}`).join("\n"),
                  VERIFY_COMMAND: config.verifyCommand,
                },
              }),
            { label: `spec #${ctx.specNumber} final-fix r${round}` },
          );
        },
        getWorkingTreeStatus: () =>
          mustExec("git", ["status", "--porcelain", "--", ":!.sandcastle"], config.repoPath),
        runFinalVerification: async () => {
          const outcome = await runHostFinalVerification(
            config.repoPath,
            ctx.specNumber,
            config.verifyCommand,
          );
          finalIntegrationState.verificationPassed = outcome.passed;
          return outcome;
        },
        syncAndPushDraftPr: async () => {
          await syncDraftPr();
          await mustExec("git", ["push", "origin", config.integrationBranch], config.repoPath);
          return draftPrUrl;
        },
        updatePrBodyWithEvidence: async (prUrl, verificationSummary) => {
          const allComplete = ctx.tickets.every((t) => completedTickets.has(t.number));
          await generateAndApplyPrBody(
            config.repoPath,
            config.prModel,
            config.integrationBranch,
            ctx,
            prUrl,
            [...completedTickets],
            allComplete,
            verificationSummary,
            config.skillsDir,
            config.verifyCommand,
            config.allowWeb,
          );
        },
        markPrReady: (prUrl) => markPrReady(config.repoPath, ctx.repoSlug, prUrl),
      },
    });

    finalIntegrationState.rounds = finalization.roundsRun;
    finalIntegrationState.approved = finalization.approved;

    if (!finalization.approved) {
      const issuesList = finalization.remainingIssues
        .map((issue, idx) => `  ${idx + 1}. ${issue}`)
        .join("\n");
      const prNote =
        finalization.prUrl !== null ? ` PR kept as Draft: ${finalization.prUrl}` : "";
      console.error(
        `\nSpec #${ctx.specNumber} final ConsensusReview did not approve after ${finalization.roundsRun} round(s).${prNote}\nRemaining unresolved issues:\n${issuesList}`,
      );
      throw new Error(
        `Final ConsensusReview exhausted (${finalization.roundsRun} round(s)) with ${finalization.remainingIssues.length} unresolved issue(s).`,
      );
    }

    if (!config.noPr && finalization.prUrl !== null) {
      console.log(`\nSpec #${ctx.specNumber} complete! PR ready for review: ${finalization.prUrl}`);
    } else {
      console.log(`\nSpec #${ctx.specNumber} complete! (no-PR mode)`);
    }
    runStatus = "success";
  } finally {
    const finalIntegrationReview: FinalIntegrationReviewSummary | null =
      finalIntegrationState.applicable
        ? {
            rounds: finalIntegrationState.rounds,
            approved: finalIntegrationState.approved,
            verificationPassed: finalIntegrationState.verificationPassed,
          }
        : null;
    const summary = buildRunSummary({
      spec: {
        number: ctx.specNumber,
        title: ctx.specTitle,
        url: ctx.specUrl,
        repoSlug: ctx.repoSlug,
        isStandalone: ctx.isStandalone,
      },
      config: {
        builderModel: config.builderModel,
        verifierModels: config.verifierModels,
        verifyCommand: config.verifyCommand,
        allowWeb: config.allowWeb,
        concurrency: config.concurrency,
        maxRounds: config.maxRounds,
      },
      executionMode,
      modeReason,
      status: runStatus,
      durationMs: Date.now() - runStartedAt,
      tickets: [...ticketSummaries.values()],
      finalIntegrationReview,
      postFlightGate: postFlightGateSummary,
    });
    writeRunSummary(config.repoPath, summary);
  }
}

const isDirectEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  main().catch((err: unknown) => {
    console.error("\nOrchestrator failed:", err);
    process.exit(1);
  });
}
