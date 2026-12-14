import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Output, run } from "@ai-hero/sandcastle";
import { z } from "zod";
import { parseCliArgs } from "./cli.js";
import {
  ensureDraftPr,
  formatClosesFooter,
  loadSpecGraph,
  markPrReady,
  updatePrBody,
  type SpecContext,
} from "./github.js";
import {
  PLAYWRIGHT_CACHE_DIR,
  PROMPTS_DIR,
  createAgent,
  createSandbox,
  createSandboxHooks,
} from "./sandbox.js";
import { runDagScheduler } from "./scheduler.js";
import { AsyncMutex, cleanupOrphanedRepoProcesses, execCmd, mustExec } from "./shell.js";
import { runTicketPipeline } from "./ticket-pipeline.js";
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
  verifyOutput: string,
  skillsDir: string,
): Promise<void> {
  const scopeDescription = ctx.isStandalone
    ? `standalone issue #${ctx.specNumber}`
    : specComplete
      ? `all ${ctx.tickets.length} tickets`
      : `ticket(s) ${completedTicketNumbers.map((n) => `#${n}`).join(", ")}`;

  console.log(`Generating PR body via pr skill (${verifierModel})...`);
  const result = await run({
    name: `spec-${ctx.specNumber}-pr-body`,
    cwd: repoPath,
    agent: createAgent(verifierModel),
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
      VERIFY_OUTPUT: verifyOutput.trim().slice(-4000),
      SKILLS_DIR: skillsDir,
    },
    output: Output.string({
      tag: "pr-body",
      maxRetries: 2,
    }),
  });

  const closes = formatClosesFooter(ctx.specNumber, completedTicketNumbers, specComplete);
  const finalBody =
    closes.length > 0 ? `${result.output.trim()}\n\n${closes}` : result.output.trim();
  await updatePrBody(repoPath, ctx.repoSlug, prUrl, finalBody);
  console.log(`Updated PR body: ${prUrl}`);
}

async function prepareIntegrationBranch(
  repoPath: string,
  branch: string,
  baseBranch: string,
): Promise<void> {
  const status = await mustExec("git", ["status", "--porcelain"], repoPath);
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

async function main(): Promise<void> {
  const config = parseCliArgs(process.argv.slice(2));
  const ctx = await loadSpecGraph(config.repoPath, config.specNumber);

  console.log(
    `Spec #${ctx.specNumber}: ${ctx.specTitle}${ctx.isStandalone ? " (standalone issue)" : ""}`,
  );
  console.log(`Repo: ${ctx.repoSlug} (${config.repoPath})`);
  if (config.configPath !== null) {
    console.log(`Config: ${config.configPath}`);
  }
  console.log(
    `Builder: ${config.builderModel}${config.builderShellOnly ? " (shell-only)" : " (full-tools)"} | Verifiers: ${config.verifierModels.join(", ")} (timeout ${config.verifierIdleTimeoutSeconds}s)`,
  );
  console.log(
    `Base: ${config.baseBranch} | Integration: ${config.integrationBranch} | Max rounds: ${config.maxRounds} | Builder iterations: ${config.builderMaxIterations} | Concurrency: ${config.concurrency}${config.resumeTicket ? " | Resume-ticket mode" : " | Fresh-ticket mode"}${config.noPr ? " | No-PR mode" : ""}`,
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

  if (config.dryRun) {
    console.log("\n--dry-run enabled; exiting without running agents.");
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
    await runTicketPipeline(config, ctx, selectedTicket, hostRepoMutex, () =>
      syncDraftPr(selectedTicket.number),
    );
    const verifyRes = await execCmd("pnpm", ["verify"], config.repoPath);
    const verifyOut = `${verifyRes.stdout}\n${verifyRes.stderr}`;
    if (!config.noPr) {
      await mustExec("git", ["push", "origin", config.integrationBranch], config.repoPath);
      if (draftPrUrl !== null) {
        const allComplete = ctx.tickets.every((t) => completedTickets.has(t.number));
        await generateAndApplyPrBody(
          config.repoPath,
          config.verifierModels[0]!,
          config.integrationBranch,
          ctx,
          draftPrUrl,
          [...completedTickets],
          allComplete,
          verifyOut,
          config.skillsDir,
        );
      }
    }
    console.log(
      `\nSingle ticket #${selectedTicket.number} complete!${config.noPr ? " (no-PR mode)" : ` Draft PR: ${draftPrUrl ?? "(none)"}`}`,
    );
    return;
  }

  if (completedTickets.size > 0) {
    const skipped = [...completedTickets].sort((a, b) => a - b).map((n) => `#${n}`).join(", ");
    console.log(`\nResuming ${config.integrationBranch}: skipping already-completed ticket(s): ${skipped}`);
  }

  await runDagScheduler(
    ctx.tickets,
    config.concurrency,
    (ticket) => runTicketPipeline(config, ctx, ticket, hostRepoMutex, () => syncDraftPr(ticket.number)),
    completedTickets,
  );

  if (ctx.isStandalone) {
    console.log(
      `\nStandalone issue #${ctx.specNumber} complete! Skipping redundant final review.`,
    );
  } else {
    // Final full-branch review on integration branch
    console.log(
      `\nAll ${ctx.tickets.length} tickets complete! Running final review (${config.verifierModels.join(", ")})...`,
    );
    const finalVerdict = await runConsensusReview({
      runPrefix: `spec-${ctx.specNumber}-final-review`,
      logPrefix: `[spec #${ctx.specNumber}]`,
      reviewSubject: `final integration branch ${config.integrationBranch} for Spec #${ctx.specNumber} (${ctx.specTitle})`,
      cwd: config.repoPath,
      verifierModels: config.verifierModels,
      promptFile: path.join(PROMPTS_DIR, "final-review-prompt.md"),
      idleTimeoutSeconds: config.verifierIdleTimeoutSeconds,
      skillsDir: config.skillsDir,
      promptArgs: {
        INTEGRATION_BRANCH: config.integrationBranch,
        SPEC_NUMBER: String(ctx.specNumber),
        SPEC_TITLE: ctx.specTitle,
        SPEC_BODY: ctx.specBody,
        SKILLS_DIR: config.skillsDir,
      },
    });

    if (!finalVerdict.approved && finalVerdict.issues.length > 0) {
      console.log(
        `Final review raised ${finalVerdict.issues.length} issue(s); running final Builder fix pass...`,
      );
      await run({
        name: `spec-${ctx.specNumber}-final-fix`,
        cwd: config.repoPath,
        agent: createAgent(config.builderModel, { shellOnly: config.builderShellOnly }),
        sandbox: createSandbox(config.skillsDir),
        hooks: createSandboxHooks(),
        branchStrategy: { type: "head" },
        maxIterations: 3,
        promptFile: path.join(PROMPTS_DIR, "final-fix-prompt.md"),
        promptArgs: {
          INTEGRATION_BRANCH: config.integrationBranch,
          SPEC_NUMBER: String(ctx.specNumber),
          SPEC_TITLE: ctx.specTitle,
          ISSUES_BLOCK: finalVerdict.issues.map((i, idx) => `${idx + 1}. ${i}`).join("\n"),
        },
      });
      const postFixStatus = await mustExec("git", ["status", "--porcelain"], config.repoPath);
      if (postFixStatus.length > 0) {
        throw new Error(`Final fix pass left uncommitted changes:\n${postFixStatus}`);
      }
    }
  }

  const finalVerify = await execCmd("pnpm", ["verify"], config.repoPath);
  if (finalVerify.exitCode !== 0) {
    throw new Error(`Final pnpm verify failed:\n${finalVerify.stdout}\n${finalVerify.stderr}`);
  }
  let verifyOut = `${finalVerify.stdout}\n${finalVerify.stderr}`;
  if (hasScript(config.repoPath, "test:e2e")) {
    const cleanedPids = await cleanupOrphanedRepoProcesses(config.repoPath);
    if (cleanedPids.length > 0) {
      console.log(
        `Cleaned up ${cleanedPids.length} lingering worktree/preview process(es) before E2E: ${cleanedPids.join(", ")}`,
      );
    }
    console.log("Running pnpm test:e2e on integration branch...");
    const e2eOut = await mustExec("pnpm", ["test:e2e"], config.repoPath);
    verifyOut = `${verifyOut}\n\n$ pnpm test:e2e\n${e2eOut}`;
  }

  if (!config.noPr) {
    await syncDraftPr();
    await mustExec("git", ["push", "origin", config.integrationBranch], config.repoPath);
    if (draftPrUrl !== null) {
      const allComplete = ctx.tickets.every((t) => completedTickets.has(t.number));
      await generateAndApplyPrBody(
        config.repoPath,
        config.verifierModels[0]!,
        config.integrationBranch,
        ctx,
        draftPrUrl,
        [...completedTickets],
        allComplete,
        verifyOut,
        config.skillsDir,
      );
      await markPrReady(config.repoPath, ctx.repoSlug, draftPrUrl);
      console.log(`\nSpec #${ctx.specNumber} complete! PR ready for review: ${draftPrUrl}`);
    }
  } else {
    console.log(`\nSpec #${ctx.specNumber} complete! (no-PR mode)`);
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
