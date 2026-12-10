import { existsSync } from "node:fs";
import path from "node:path";
import { createWorktree } from "@ai-hero/sandcastle";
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
import { type ReviewResult, runConsensusReview } from "./verifier.js";

const PROTECTED_CONFIG_FILES = [
  "tsconfig.json",
  "eslint.config.js",
  "vitest.config.ts",
] as const;

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ticketExplicitlyMentions(ticketText: string, fileName: string): boolean {
  const pattern = new RegExp(`(?:^|[^a-zA-Z0-9._-])${escapeRegex(fileName)}(?:$|[^a-zA-Z0-9._-])`, "i");
  return pattern.test(ticketText);
}

function extractPackageScripts(rawJson: string | null): Record<string, string> {
  if (rawJson === null) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (typeof parsed !== "object" || parsed === null || !("scripts" in parsed)) {
      return {};
    }
    const scripts = (parsed as { scripts?: unknown }).scripts;
    if (typeof scripts !== "object" || scripts === null) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(scripts as Record<string, unknown>)) {
      if (typeof v === "string") {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function scriptsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) {
    return false;
  }
  return keysA.every((k, idx) => k === keysB[idx] && a[k] === b[k]);
}

export async function checkConfigGuardrail(
  worktreePath: string,
  baseSha: string,
  changedFiles: readonly string[],
  ticketText: string,
): Promise<string | null> {
  const violations: string[] = [];

  for (const file of PROTECTED_CONFIG_FILES) {
    if (changedFiles.includes(file) && !ticketExplicitlyMentions(ticketText, file)) {
      violations.push(`\`${file}\` was modified without explicit authorization in the ticket.`);
    }
  }

  if (changedFiles.includes("package.json") && !ticketExplicitlyMentions(ticketText, "package.json")) {
    const basePkg = await execCmd("git", ["show", `${baseSha}:package.json`], worktreePath);
    const headPkg = await execCmd("git", ["show", "HEAD:package.json"], worktreePath);
    const baseScripts = extractPackageScripts(basePkg.exitCode === 0 ? basePkg.stdout : null);
    const headScripts = extractPackageScripts(headPkg.exitCode === 0 ? headPkg.stdout : null);
    if (!scriptsEqual(baseScripts, headScripts)) {
      violations.push(
        "`package.json` (`scripts` section) was modified without explicit authorization in the ticket.",
      );
    }
  }

  if (violations.length === 0) {
    return null;
  }

  return [
    "Deterministic config-guardrail failed (unauthorized config/script modification):",
    ...violations.map((v) => `- ${v}`),
    "",
    "Revert unauthorized changes to protected config files / package.json scripts and commit cleanly.",
  ].join("\n");
}

export function buildFeedbackBlock(round: number, feedback: string | null): string {
  if (round < 2 || feedback === null) {
    return "";
  }
  return [
    "",
    `## Fix Round Rules (Round ${round} — Minimal Diff Mode)`,
    "",
    "This is a fix round. Follow these rules strictly:",
    "- Fix ONLY the reported defects below with the smallest possible diff.",
    "- Do NOT add unrequested new abstractions, subsystems, or refactors.",
    "- Do NOT rewrite working code outside the reported defects.",
    "",
    `## Feedback from previous round (Round ${round - 1}) — MUST FIX ALL ITEMS`,
    "",
    feedback,
    "",
  ].join("\n");
}

export async function prepareTicketWorktreeBranch(
  worktreePath: string,
  baseSha: string,
  resumeTicket: boolean,
): Promise<{ readonly resumed: boolean }> {
  if (resumeTicket && (await isAheadOf(worktreePath, baseSha))) {
    return { resumed: true };
  }
  await mustExec("git", ["reset", "--hard", baseSha], worktreePath);
  return { resumed: false };
}

export async function runDeterministicGates(
  worktreePath: string,
  branch: string,
  baseSha: string,
  ticketText: string,
): Promise<string | null> {
  const dirty = await mustExec("git", ["status", "--porcelain"], worktreePath);
  if (dirty.length > 0) {
    return `Working tree is not clean. Commit all changes cleanly on \`${branch}\` before finishing:\n\`\`\`\n${dirty}\n\`\`\``;
  }

  if (!(await isAheadOf(worktreePath, baseSha))) {
    return `No new commits were created on \`${branch}\` ahead of \`${baseSha}\`. Implement the ticket and commit your changes.`;
  }

  const diffNamesRaw = await mustExec(
    "git",
    ["diff", "--name-only", `${baseSha}..HEAD`],
    worktreePath,
  );
  const changedFiles = diffNamesRaw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const configGuardrailFailure = await checkConfigGuardrail(
    worktreePath,
    baseSha,
    changedFiles,
    ticketText,
  );
  if (configGuardrailFailure !== null) {
    return configGuardrailFailure;
  }

  if (changedFiles.includes("package.json") || changedFiles.includes("pnpm-lock.yaml")) {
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
    const { resumed } = await prepareTicketWorktreeBranch(
      worktree.worktreePath,
      sha,
      config.resumeTicket,
    );
    if (resumed) {
      console.log(
        `[ticket #${ticket.number}] Resuming existing commits on ${branch} ahead of ${sha.slice(0, 7)}.`,
      );
    }
    return { wt: worktree, baseSha: sha };
  });

  try {
    let feedback: string | null = null;
    let approved = false;

    for (let round = 1; round <= config.maxRounds; round++) {
      console.log(
        `[ticket #${ticket.number}] Round ${round}/${config.maxRounds} — Builder (${config.builderModel})`,
      );

      const feedbackBlock = buildFeedbackBlock(round, feedback);

      await wt.run({
        name: `t${ticket.number}-build-r${round}`,
        agent: createAgent(config.builderModel, { shellOnly: config.builderShellOnly }),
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

      const gateFailure = await runDeterministicGates(
        wt.worktreePath,
        branch,
        baseSha,
        `${ticket.title}\n${ticket.body}`,
      );
      if (gateFailure !== null) {
        feedback = gateFailure;
        console.log(
          `[ticket #${ticket.number}] Deterministic gate failed; returning to Builder (skipping Verifier).`,
        );
        continue;
      }

      console.log(
        `[ticket #${ticket.number}] Round ${round}/${config.maxRounds} — Verifiers (${config.verifierModels.join(", ")})`,
      );
      const verdict: ReviewResult = await runConsensusReview({
        runPrefix: `t${ticket.number}-verify-r${round}`,
        logPrefix: `[ticket #${ticket.number}]`,
        reviewSubject: `ticket #${ticket.number} (${ticket.title}) in Spec #${ctx.specNumber}`,
        cwd: wt.worktreePath,
        verifierModels: config.verifierModels,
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
      });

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
          agent: createAgent(config.builderModel, { shellOnly: config.builderShellOnly }),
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
