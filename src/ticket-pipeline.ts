import { existsSync } from "node:fs";
import path from "node:path";
import { Output, createWorktree, run } from "@ai-hero/sandcastle";
import { z } from "zod";
import type { CliConfig } from "./cli.js";
import type { SpecContext, TicketNode } from "./github.js";
import {
  PROMPTS_DIR,
  SKILLS_DIR,
  createAgent,
  createSandbox,
  createSandboxHooks,
} from "./sandbox.js";
import { type AsyncMutex, execCmd, isAheadOf, mustExec } from "./shell.js";

export const ReviewSchema = z.object({
  approved: z.boolean(),
  summary: z.string(),
  issues: z.array(z.string()),
});

export type ReviewResult = z.infer<typeof ReviewSchema>;

async function runDeterministicGates(
  worktreePath: string,
  branch: string,
  baseSha: string,
): Promise<string | null> {
  const dirty = await mustExec("git", ["status", "--porcelain"], worktreePath);
  if (dirty.length > 0) {
    return `Working tree is not clean. Commit all changes cleanly on \`${branch}\` before finishing:\n\`\`\`\n${dirty}\n\`\`\``;
  }

  if (!(await isAheadOf(worktreePath, baseSha))) {
    return `No new commits were created on \`${branch}\` ahead of \`${baseSha}\`. Implement the ticket and commit your changes.`;
  }

  const diffNames = await mustExec("git", ["diff", "--name-only", `${baseSha}..HEAD`], worktreePath);
  if (diffNames.includes("package.json") || diffNames.includes("pnpm-lock.yaml")) {
    const installRes = await execCmd("pnpm", ["install", "--ignore-scripts"], worktreePath);
    if (installRes.exitCode !== 0) {
      return `\`pnpm install --ignore-scripts\` failed:\n\`\`\`\n${installRes.stderr || installRes.stdout}\n\`\`\``;
    }
  }

  const verifyRes = await execCmd("pnpm", ["verify"], worktreePath);
  if (verifyRes.exitCode !== 0) {
    return `Deterministic gate \`pnpm verify\` failed:\n\`\`\`\n${verifyRes.stdout}\n${verifyRes.stderr}\n\`\`\``;
  }

  return null;
}

export async function runTicketPipeline(
  config: CliConfig,
  ctx: SpecContext,
  ticket: TicketNode,
  hostRepoMutex: AsyncMutex,
  onMerged: () => Promise<void>,
): Promise<void> {
  const branch = `ticket/${ticket.number}`;
  console.log(`\n[ticket #${ticket.number}] Starting: ${ticket.title}`);

  const { wt, baseSha } = await hostRepoMutex.run(async () => {
    const sha = await mustExec("git", ["rev-parse", config.integrationBranch], config.repoPath);
    const copyToWorktree = existsSync(path.join(config.repoPath, "node_modules"))
      ? ["node_modules"]
      : undefined;
    const worktree = await createWorktree({
      cwd: config.repoPath,
      branchStrategy: { type: "branch", branch },
      copyToWorktree,
    });
    await mustExec("git", ["reset", "--hard", sha], worktree.worktreePath);
    return { wt: worktree, baseSha: sha };
  });

  try {
    let feedback: string | null = null;
    let approved = false;

    for (let round = 1; round <= config.maxRounds; round++) {
      console.log(
        `[ticket #${ticket.number}] Round ${round}/${config.maxRounds} — Builder (${config.builderModel})`,
      );

      const feedbackBlock = feedback
        ? `\n## Feedback from previous round (Round ${round - 1}) — MUST FIX ALL ITEMS\n\n${feedback}\n`
        : "";

      await wt.run({
        name: `t${ticket.number}-build-r${round}`,
        agent: createAgent(config.builderModel),
        sandbox: createSandbox(),
        hooks: createSandboxHooks(),
        maxIterations: config.builderMaxIterations,
        promptFile: path.join(PROMPTS_DIR, "implement-prompt.md"),
        promptArgs: {
          TASK_ID: String(ticket.number),
          ISSUE_TITLE: ticket.title,
          SPEC_NUMBER: String(ctx.specNumber),
          SPEC_TITLE: ctx.specTitle,
          SPEC_URL: ctx.specUrl,
          ISSUE_URL: ticket.url,
          ISSUE_BODY: ticket.body,
          SPEC_BODY: ctx.specBody,
          FEEDBACK_BLOCK: feedbackBlock,
          SKILLS_DIR,
        },
      });

      const gateFailure = await runDeterministicGates(wt.worktreePath, branch, baseSha);
      if (gateFailure !== null) {
        feedback = gateFailure;
        console.log(
          `[ticket #${ticket.number}] Deterministic gate failed; returning to Builder (skipping Verifier).`,
        );
        continue;
      }

      console.log(
        `[ticket #${ticket.number}] Round ${round}/${config.maxRounds} — Verifier (${config.verifierModel})`,
      );
      const verifyRun = await run({
        name: `t${ticket.number}-verify-r${round}`,
        cwd: wt.worktreePath,
        branchStrategy: { type: "head" },
        agent: createAgent(config.verifierModel),
        sandbox: createSandbox(),
        hooks: createSandboxHooks(),
        promptFile: path.join(PROMPTS_DIR, "review-prompt.md"),
        promptArgs: {
          TASK_ID: String(ticket.number),
          ISSUE_TITLE: ticket.title,
          SPEC_NUMBER: String(ctx.specNumber),
          SPEC_TITLE: ctx.specTitle,
          ISSUE_BODY: ticket.body,
          SPEC_BODY: ctx.specBody,
          BASE_SHA: baseSha,
          ROUND: String(round),
          SKILLS_DIR,
        },
        output: Output.object({
          tag: "review",
          schema: ReviewSchema,
          maxRetries: 2,
        }),
      });

      const verdict: ReviewResult = verifyRun.output;
      console.log(
        `[ticket #${ticket.number}] Verifier: approved=${verdict.approved} (${verdict.issues.length} issues) — ${verdict.summary}`,
      );

      if (verdict.approved && verdict.issues.length === 0) {
        approved = true;
        break;
      }

      feedback = [
        `Verifier summary: ${verdict.summary}`,
        "",
        "Issues to resolve:",
        ...verdict.issues.map((item, idx) => `${idx + 1}. ${item}`),
      ].join("\n");
    }

    if (!approved) {
      throw new Error(
        `Ticket #${ticket.number} did not pass verification within ${config.maxRounds} rounds.\nLast feedback:\n${feedback ?? "(none)"}`,
      );
    }

    await hostRepoMutex.run(async () => {
      console.log(`[ticket #${ticket.number}] Merging ${branch} -> ${config.integrationBranch}`);

      const syncMerge = await execCmd(
        "git",
        ["merge", "--no-edit", config.integrationBranch],
        wt.worktreePath,
      );

      if (syncMerge.exitCode !== 0) {
        console.log(`[ticket #${ticket.number}] Resolving merge conflict...`);
        await wt.run({
          name: `t${ticket.number}-merge-fix`,
          agent: createAgent(config.builderModel),
          sandbox: createSandbox(),
          hooks: createSandboxHooks(),
          maxIterations: 3,
          promptFile: path.join(PROMPTS_DIR, "merge-prompt.md"),
          promptArgs: {
            INTEGRATION_BRANCH: config.integrationBranch,
          },
        });
        const postConflict = await execCmd("pnpm", ["verify"], wt.worktreePath);
        if (postConflict.exitCode !== 0) {
          throw new Error(
            `Post-conflict pnpm verify failed on #${ticket.number}:\n${postConflict.stdout}\n${postConflict.stderr}`,
          );
        }
      }

      await mustExec("git", ["checkout", config.integrationBranch], config.repoPath);
      await mustExec(
        "git",
        [
          "merge",
          "--no-ff",
          branch,
          "-m",
          `feat: complete ticket #${ticket.number} (${ticket.title})`,
        ],
        config.repoPath,
      );

      await execCmd("pnpm", ["install", "--ignore-scripts"], config.repoPath);
      const integrationVerify = await execCmd("pnpm", ["verify"], config.repoPath);
      if (integrationVerify.exitCode !== 0) {
        throw new Error(
          `Integration branch pnpm verify failed after merging #${ticket.number}:\n${integrationVerify.stdout}\n${integrationVerify.stderr}`,
        );
      }

      await onMerged();
      console.log(`[ticket #${ticket.number}] Merged cleanly into ${config.integrationBranch}.`);
    });
  } finally {
    await wt.close();
  }
}
