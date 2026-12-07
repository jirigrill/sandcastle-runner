import { readFileSync } from "node:fs";
import path from "node:path";
import { Output, run } from "@ai-hero/sandcastle";
import { z } from "zod";
import { parseCliArgs } from "./cli.js";
import { ensureDraftPr, loadSpecGraph, markPrReady } from "./github.js";
import {
  PROMPTS_DIR,
  SKILLS_DIR,
  createAgent,
  createSandbox,
  createSandboxHooks,
} from "./sandbox.js";
import { runDagScheduler } from "./scheduler.js";
import { AsyncMutex, execCmd, mustExec } from "./shell.js";
import { ReviewSchema, runTicketPipeline } from "./ticket-pipeline.js";

const PackageJsonSchema = z.object({
  scripts: z.record(z.string()).optional(),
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

async function prepareIntegrationBranch(repoPath: string, branch: string): Promise<void> {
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
    await mustExec("git", ["checkout", "-b", branch, "main"], repoPath);
  }
}

async function main(): Promise<void> {
  const config = parseCliArgs(process.argv.slice(2));
  const ctx = await loadSpecGraph(config.repoPath, config.specNumber);

  console.log(`Spec #${ctx.specNumber}: ${ctx.specTitle}`);
  console.log(`Repo: ${ctx.repoSlug} (${config.repoPath})`);
  console.log(`Builder: ${config.builderModel} | Verifier: ${config.verifierModel}`);
  console.log(
    `Integration: ${config.integrationBranch} | Max rounds: ${config.maxRounds} | Builder iterations: ${config.builderMaxIterations} | Concurrency: ${config.concurrency}`,
  );
  console.log(`\nTask graph (${ctx.tickets.length} tickets):`);
  for (const t of ctx.tickets) {
    const blockers =
      t.blockedBy.length > 0
        ? `blocked by ${t.blockedBy.map((b) => `#${b}`).join(", ")}`
        : "READY";
    const marker = config.ticketNumber === t.number ? " <-- SELECTED" : "";
    console.log(`  #${t.number} [${t.state}] ${t.title} (${blockers})${marker}`);
  }

  let selectedTicket = undefined;
  if (config.ticketNumber !== undefined) {
    selectedTicket = ctx.tickets.find((t) => t.number === config.ticketNumber);
    if (selectedTicket === undefined) {
      throw new Error(
        `Ticket #${config.ticketNumber} is not a sub-issue of Spec #${ctx.specNumber}.`,
      );
    }
    const openBlockers = selectedTicket.blockedBy.filter((blockerNum) => {
      const blocker = ctx.tickets.find((t) => t.number === blockerNum);
      return blocker !== undefined && blocker.state !== "CLOSED";
    });
    if (openBlockers.length > 0) {
      throw new Error(
        `Ticket #${selectedTicket.number} is blocked by open ticket(s): ${openBlockers.map((b) => `#${b}`).join(", ")}`,
      );
    }
    console.log(`\nSingle-ticket mode: will run only #${selectedTicket.number} (Draft PR stays draft).`);
  }

  if (config.dryRun) {
    console.log("\n--dry-run enabled; exiting without running agents.");
    return;
  }

  await prepareIntegrationBranch(config.repoPath, config.integrationBranch);

  const hostRepoMutex = new AsyncMutex();
  let draftPrUrl: string | null = null;
  const syncDraftPr = async (): Promise<void> => {
    draftPrUrl ??= await ensureDraftPr(config.repoPath, ctx, config.integrationBranch);
  };

  if (selectedTicket !== undefined) {
    await runTicketPipeline(config, ctx, selectedTicket, hostRepoMutex, syncDraftPr);
    await mustExec("git", ["push", "origin", config.integrationBranch], config.repoPath);
    console.log(
      `\nSingle ticket #${selectedTicket.number} complete! Draft PR: ${draftPrUrl ?? "(none)"}`,
    );
    return;
  }

  await runDagScheduler(ctx.tickets, config.concurrency, (ticket) =>
    runTicketPipeline(config, ctx, ticket, hostRepoMutex, syncDraftPr),
  );

  // Final full-branch review on integration branch
  console.log(
    `\nAll ${ctx.tickets.length} tickets complete! Running final review (${config.verifierModel})...`,
  );
  const finalReview = await run({
    name: `spec-${ctx.specNumber}-final-review`,
    cwd: config.repoPath,
    agent: createAgent(config.verifierModel),
    sandbox: createSandbox(),
    hooks: createSandboxHooks(),
    branchStrategy: { type: "head" },
    promptFile: path.join(PROMPTS_DIR, "final-review-prompt.md"),
    promptArgs: {
      INTEGRATION_BRANCH: config.integrationBranch,
      SPEC_NUMBER: String(ctx.specNumber),
      SPEC_TITLE: ctx.specTitle,
      SPEC_BODY: ctx.specBody,
      SKILLS_DIR,
    },
    output: Output.object({
      tag: "review",
      schema: ReviewSchema,
      maxRetries: 2,
    }),
  });

  if (!finalReview.output.approved && finalReview.output.issues.length > 0) {
    console.log(
      `Final review raised ${finalReview.output.issues.length} issue(s); running final Builder fix pass...`,
    );
    await run({
      name: `spec-${ctx.specNumber}-final-fix`,
      cwd: config.repoPath,
      agent: createAgent(config.builderModel),
      sandbox: createSandbox(),
      hooks: createSandboxHooks(),
      branchStrategy: { type: "head" },
      maxIterations: 3,
      promptFile: path.join(PROMPTS_DIR, "final-fix-prompt.md"),
      promptArgs: {
        INTEGRATION_BRANCH: config.integrationBranch,
        SPEC_NUMBER: String(ctx.specNumber),
        SPEC_TITLE: ctx.specTitle,
        ISSUES_BLOCK: finalReview.output.issues.map((i, idx) => `${idx + 1}. ${i}`).join("\n"),
      },
    });
    const postFixStatus = await mustExec("git", ["status", "--porcelain"], config.repoPath);
    if (postFixStatus.length > 0) {
      throw new Error(`Final fix pass left uncommitted changes:\n${postFixStatus}`);
    }
  }

  await mustExec("pnpm", ["verify"], config.repoPath);
  if (hasScript(config.repoPath, "test:e2e")) {
    console.log("Running pnpm test:e2e on integration branch...");
    await mustExec("pnpm", ["test:e2e"], config.repoPath);
  }

  await syncDraftPr();
  await mustExec("git", ["push", "origin", config.integrationBranch], config.repoPath);
  if (draftPrUrl !== null) {
    await markPrReady(config.repoPath, ctx.repoSlug, draftPrUrl);
    console.log(`\nSpec #${ctx.specNumber} complete! PR ready for review: ${draftPrUrl}`);
  }
}

main().catch((err: unknown) => {
  console.error("\nOrchestrator failed:", err);
  process.exit(1);
});
