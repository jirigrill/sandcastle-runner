import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createWorktree, type Sandbox, type SandboxRunResult } from "@ai-hero/sandcastle";
import type { CliConfig } from "./cli.js";
import { DEFAULT_VERIFY_COMMAND } from "./config.js";
import type { SpecContext, TicketNode } from "./github.js";
import type { TicketRunSummary } from "./run-summary.js";
import { withTransientRetry } from "./retry.js";
import {
  PROMPTS_DIR,
  createAgent,
  createSandbox,
  createSandboxHooks,
} from "./sandbox.js";
import { type AsyncMutex, execCmd, execShellCommand, isAheadOf, mustExec } from "./shell.js";
import { SANDCASTLE_LOGS_SUBDIR } from "./verification-evidence.js";
import {
  selectVerifierModels,
  type DiffStats,
  type ReviewResult,
  runConsensusReview,
} from "./verifier.js";

export const MAX_GATE_FEEDBACK_CHARS = 8_000;
export const DETERMINISTIC_GATE_LOG_FILENAME = "deterministic-gate-failure.log";

export function boundGateFeedback(
  feedback: string,
  maxChars: number = MAX_GATE_FEEDBACK_CHARS,
): string {
  if (feedback.length <= maxChars) {
    return feedback;
  }
  const marker = "\n...[gate feedback truncated]...\n";
  if (maxChars <= marker.length) {
    return feedback.slice(-maxChars);
  }
  const headBudget = Math.min(500, Math.floor((maxChars - marker.length) / 4));
  const tailBudget = maxChars - marker.length - headBudget;
  return `${feedback.slice(0, headBudget)}${marker}${feedback.slice(-tailBudget)}`;
}

export interface TicketPipelineDeps {
  readonly createWorktree?: typeof createWorktree;
  readonly createSandboxProvider?: typeof createSandbox;
  readonly createSandboxHooks?: typeof createSandboxHooks;
  readonly createAgent?: typeof createAgent;
  readonly runConsensusReview?: typeof runConsensusReview;
}

export function formatGateCommandFailure(
  command: string,
  stdout: string,
  stderr: string,
  worktreePath: string,
  maxChars: number = MAX_GATE_FEEDBACK_CHARS,
): string {
  const combined = [stdout, stderr].filter((part) => part.length > 0).join("\n");
  const logsDir = path.join(worktreePath, SANDCASTLE_LOGS_SUBDIR);
  mkdirSync(logsDir, { recursive: true });
  const relativeLogPath = path.join(SANDCASTLE_LOGS_SUBDIR, DETERMINISTIC_GATE_LOG_FILENAME);
  writeFileSync(path.join(worktreePath, relativeLogPath), combined, "utf8");

  if (combined.length <= maxChars) {
    return `Deterministic gate \`${command}\` failed:\n\`\`\`\n${combined}\n\`\`\``;
  }

  const tail = combined.slice(-maxChars);
  const displayPath = relativeLogPath.split(path.sep).join("/");
  return (
    `Deterministic gate \`${command}\` failed (output truncated to last ${maxChars} chars of ${combined.length}; full log at \`${displayPath}\`):\n` +
    `\`\`\`\n${tail}\n\`\`\``
  );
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
  verifyCommand: string = DEFAULT_VERIFY_COMMAND,
): Promise<string | null> {
  const dirty = await mustExec("git", ["status", "--porcelain", "--", ":!.sandcastle"], worktreePath);
  if (dirty.length > 0) {
    return `Working tree is not clean. Commit all changes cleanly on \`${branch}\` before finishing:\n\`\`\`\n${dirty}\n\`\`\``;
  }

  if (!(await isAheadOf(worktreePath, baseSha))) {
    return `No new commits were created on \`${branch}\` ahead of \`${baseSha}\`. Implement the ticket and commit your changes.`;
  }

  const changedFiles = await changedFilesBetween(worktreePath, baseSha);

  if (changedFiles.includes("pnpm-lock.yaml")) {
    const installRes = await execCmd("pnpm", ["install", "--ignore-scripts"], worktreePath);
    if (installRes.exitCode !== 0) {
      return formatGateCommandFailure(
        "pnpm install --ignore-scripts",
        installRes.stdout,
        installRes.stderr,
        worktreePath,
      );
    }
  }

  const verifyRes = await execShellCommand(verifyCommand, worktreePath);
  if (verifyRes.exitCode !== 0) {
    return formatGateCommandFailure(
      verifyCommand,
      verifyRes.stdout,
      verifyRes.stderr,
      worktreePath,
    );
  }

  return null;
}

async function changedFilesBetween(
  repoPath: string,
  baseRef: string,
  headRef = "HEAD",
): Promise<readonly string[]> {
  const res = await execCmd("git", ["diff", "--name-only", `${baseRef}..${headRef}`], repoPath);
  if (res.exitCode !== 0) {
    return [];
  }
  return res.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export async function readTicketDiffStats(
  repoPath: string,
  baseRef: string,
  headRef = "HEAD",
): Promise<DiffStats | null> {
  const res = await execCmd("git", ["diff", "--numstat", `${baseRef}..${headRef}`], repoPath);
  if (res.exitCode !== 0) {
    return null;
  }
  let changedLines = 0;
  let changedFiles = 0;
  for (const rawLine of res.stdout.split("\n")) {
    if (rawLine.trim().length === 0) {
      continue;
    }
    const [addedRaw, deletedRaw] = rawLine.split("\t");
    if (addedRaw === undefined || deletedRaw === undefined) {
      return null;
    }
    changedFiles++;
    const added = addedRaw === "-" ? 0 : Number(addedRaw);
    const deleted = deletedRaw === "-" ? 0 : Number(deletedRaw);
    if (!Number.isFinite(added) || !Number.isFinite(deleted)) {
      return null;
    }
    changedLines += added + deleted;
  }
  return { changedLines, changedFiles };
}

export async function runTicketPipeline(
  config: CliConfig,
  ctx: SpecContext,
  ticket: TicketNode,
  hostRepoMutex: AsyncMutex,
  onMerged: () => Promise<void>,
  onTelemetry?: (summary: TicketRunSummary) => void,
  deps?: TicketPipelineDeps,
): Promise<void> {
  const startedAt = Date.now();
  const branch = `ticket/${ticket.number}`;
  const createWorktreeFn = deps?.createWorktree ?? createWorktree;
  const createSandboxProvider = deps?.createSandboxProvider ?? createSandbox;
  const createSandboxHooksFn = deps?.createSandboxHooks ?? createSandboxHooks;
  const createAgentFn = deps?.createAgent ?? createAgent;
  const runConsensusReviewFn = deps?.runConsensusReview ?? runConsensusReview;
  let status: "merged" | "failed" = "failed";
  let roundsExecuted = 0;
  let deterministicGateFailures = 0;
  let phase1Approvals = 0;
  let phase2Debates = 0;
  let phase3Syntheses = 0;

  console.log(`\n[ticket #${ticket.number}] Starting: ${ticket.title}`);

  try {
    const { wt, baseSha } = await hostRepoMutex.run(async () => {
      const sha = await mustExec("git", ["rev-parse", config.integrationBranch], config.repoPath);
      const copyToWorktree = existsSync(path.join(config.repoPath, "node_modules"))
        ? ["node_modules"]
        : undefined;
      const worktree = await createWorktreeFn({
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

    let sandbox: Sandbox | undefined;
    try {
      const activeSandbox = await wt.createSandbox({
        sandbox: createSandboxProvider(config.skillsDir),
        hooks: createSandboxHooksFn(),
      });
      sandbox = activeSandbox;

      let activeBuilderResult: SandboxRunResult | undefined;
      let feedback: string | null = null;
      let approved = false;

      for (let round = 1; round <= config.maxRounds; round++) {
        roundsExecuted = round;
        const feedbackBlock = buildFeedbackBlock(round, feedback);
        const canResumeWarm = round >= 2 && activeBuilderResult?.resume !== undefined;
        console.log(
          `[ticket #${ticket.number}] Round ${round}/${config.maxRounds} — Builder (${config.builderModel})${canResumeWarm ? " (warm resume)" : ""}`,
        );

        if (canResumeWarm) {
          const resume = activeBuilderResult!.resume!;
          activeBuilderResult = await withTransientRetry(
            () => resume(feedbackBlock),
            { label: `ticket #${ticket.number} builder r${round}` },
          );
        } else {
          activeBuilderResult = await withTransientRetry(
            () =>
              activeSandbox.run({
                name: `t${ticket.number}-build-r${round}`,
                agent: createAgentFn(config.builderModel, {
                  shellOnly: config.builderShellOnly,
                  allowWeb: config.allowWeb,
                }),
                maxIterations: config.builderMaxIterations,
                idleTimeoutSeconds: config.verifierIdleTimeoutSeconds,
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
                  SKILLS_DIR: config.skillsDir,
                  VERIFY_COMMAND: config.verifyCommand,
                },
              }),
            { label: `ticket #${ticket.number} builder r${round}` },
          );
        }

        const gateFailure = await runDeterministicGates(
          wt.worktreePath,
          branch,
          baseSha,
          config.verifyCommand,
        );
        if (gateFailure !== null) {
          deterministicGateFailures++;
          feedback = gateFailure;
          console.log(
            `[ticket #${ticket.number}] Deterministic gate failed; returning to Builder (skipping Verifier).`,
          );
          continue;
        }

        const verifierModels = selectVerifierModels({
          verifierModels: config.verifierModels,
          fastVerify: config.fastVerify,
          diffStats: await readTicketDiffStats(wt.worktreePath, baseSha),
          hadDeterministicGateFailure: deterministicGateFailures > 0,
        });

        console.log(
          `[ticket #${ticket.number}] Round ${round}/${config.maxRounds} — Verifiers (${verifierModels.join(", ")})`,
        );
        const verdict: ReviewResult = await runConsensusReviewFn({
          runPrefix: `t${ticket.number}-verify-r${round}`,
          logPrefix: `[ticket #${ticket.number}]`,
          reviewSubject: `ticket #${ticket.number} (${ticket.title}) in Spec #${ctx.specNumber}`,
          cwd: wt.worktreePath,
          verifierModels,
          promptFile: path.join(PROMPTS_DIR, "review-prompt.md"),
          idleTimeoutSeconds: config.verifierIdleTimeoutSeconds,
          skillsDir: config.skillsDir,
          allowWeb: config.allowWeb,
          onEvent: (event) => {
            if (event === "phase1-approved") {
              phase1Approvals++;
            } else if (event === "phase2-debate") {
              phase2Debates++;
            } else if (event === "phase3-synthesis") {
              phase3Syntheses++;
            }
          },
          promptArgs: {
            TASK_ID: String(ticket.number),
            ISSUE_TITLE: ticket.title,
            SPEC_NUMBER: String(ctx.specNumber),
            SPEC_TITLE: ctx.specTitle,
            ISSUE_BODY: ticket.body,
            SPEC_BODY: ctx.specBody,
            BASE_SHA: baseSha,
            ROUND: String(round),
            SKILLS_DIR: config.skillsDir,
            VERIFY_COMMAND: config.verifyCommand,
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
          await withTransientRetry(
            () =>
              activeSandbox.run({
                name: `t${ticket.number}-merge-fix`,
                agent: createAgentFn(config.builderModel, {
                  shellOnly: config.builderShellOnly,
                  allowWeb: config.allowWeb,
                }),
                maxIterations: 3,
                idleTimeoutSeconds: config.verifierIdleTimeoutSeconds,
                promptFile: path.join(PROMPTS_DIR, "merge-prompt.md"),
                promptArgs: {
                  INTEGRATION_BRANCH: config.integrationBranch,
                  VERIFY_COMMAND: config.verifyCommand,
                },
              }),
            { label: `ticket #${ticket.number} merge-fix` },
          );
          const postConflict = await execShellCommand(config.verifyCommand, wt.worktreePath);
          if (postConflict.exitCode !== 0) {
            throw new Error(
              `Post-conflict \`${config.verifyCommand}\` failed on #${ticket.number}:\n${postConflict.stdout}\n${postConflict.stderr}`,
            );
          }
        }

        await mustExec("git", ["checkout", config.integrationBranch], config.repoPath);
        const preMergeSha = await mustExec("git", ["rev-parse", "HEAD"], config.repoPath);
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

        const integrationChanged = await changedFilesBetween(config.repoPath, preMergeSha);
        if (integrationChanged.includes("pnpm-lock.yaml")) {
          await execCmd("pnpm", ["install", "--ignore-scripts"], config.repoPath);
        }
        const integrationVerify = await execShellCommand(config.verifyCommand, config.repoPath);
        if (integrationVerify.exitCode !== 0) {
          throw new Error(
            `Integration branch \`${config.verifyCommand}\` failed after merging #${ticket.number}:\n${integrationVerify.stdout}\n${integrationVerify.stderr}`,
          );
        }

        await onMerged();
        console.log(`[ticket #${ticket.number}] Merged cleanly into ${config.integrationBranch}.`);
      });

      status = "merged";
    } finally {
      try {
        if (sandbox !== undefined) {
          try {
            await sandbox.close();
          } catch (err) {
            console.warn(`[ticket #${ticket.number}] sandbox close failed:`, err);
          }
        }
      } finally {
        try {
          await wt.close();
        } catch (err) {
          console.warn(`[ticket #${ticket.number}] worktree close failed:`, err);
        }
      }
    }
  } finally {
    onTelemetry?.({
      ticketNumber: ticket.number,
      title: ticket.title,
      status,
      durationMs: Date.now() - startedAt,
      roundsExecuted,
      deterministicGateFailures,
      consensusReview: {
        phase1Approvals,
        phase2Debates,
        phase3Syntheses,
      },
    });
  }
}
