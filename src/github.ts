import { z } from "zod";
import { execCmd, mustExec } from "./shell.js";

const SpecIssueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  url: z.string().url(),
  state: z.enum(["OPEN", "CLOSED"]),
});

export type SpecIssue = z.infer<typeof SpecIssueSchema>;

const TicketIssueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  url: z.string().url(),
  state: z.enum(["OPEN", "CLOSED"]),
  blockedBy: z
    .object({
      nodes: z.array(z.object({ number: z.number().int().positive() })).default([]),
    })
    .optional(),
});

export interface TicketNode {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly state: "OPEN" | "CLOSED";
  readonly blockedBy: readonly number[];
}

export interface SpecContext {
  readonly repoSlug: string;
  readonly specNumber: number;
  readonly specTitle: string;
  readonly specBody: string;
  readonly specUrl: string;
  readonly isStandalone: boolean;
  readonly tickets: readonly TicketNode[];
}

export function buildSpecContext(
  repoSlug: string,
  spec: SpecIssue,
  subIssues: readonly TicketNode[],
): SpecContext {
  if (subIssues.length === 0) {
    return {
      repoSlug,
      specNumber: spec.number,
      specTitle: spec.title,
      specBody: spec.body,
      specUrl: spec.url,
      isStandalone: true,
      tickets: [
        {
          number: spec.number,
          title: spec.title,
          body: spec.body,
          url: spec.url,
          state: spec.state,
          blockedBy: [],
        },
      ],
    };
  }

  const tickets = [...subIssues].sort((a, b) => a.number - b.number);
  return {
    repoSlug,
    specNumber: spec.number,
    specTitle: spec.title,
    specBody: spec.body,
    specUrl: spec.url,
    isStandalone: false,
    tickets,
  };
}

export async function loadSpecGraph(repoPath: string, specNumber: number): Promise<SpecContext> {
  const repoSlug = await mustExec(
    "gh",
    ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
    repoPath,
  );

  const specRaw = await mustExec(
    "gh",
    [
      "issue",
      "view",
      String(specNumber),
      "--repo",
      repoSlug,
      "--json",
      "number,title,body,url,state",
    ],
    repoPath,
  );
  const spec = SpecIssueSchema.parse(JSON.parse(specRaw));

  const subNumbersRaw = await mustExec(
    "gh",
    [
      "api",
      `repos/${repoSlug}/issues/${specNumber}/sub_issues`,
      "--paginate",
      "--jq",
      ".[].number",
    ],
    repoPath,
  );

  const subNumbers = subNumbersRaw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map(Number);

  const fetched = await Promise.all(
    subNumbers.map(async (num): Promise<TicketNode> => {
      const raw = await mustExec(
        "gh",
        [
          "issue",
          "view",
          String(num),
          "--repo",
          repoSlug,
          "--json",
          "number,title,body,url,state,blockedBy",
        ],
        repoPath,
      );
      const parsed = TicketIssueSchema.parse(JSON.parse(raw));
      return {
        number: parsed.number,
        title: parsed.title,
        body: parsed.body,
        url: parsed.url,
        state: parsed.state,
        blockedBy: (parsed.blockedBy?.nodes ?? []).map((b) => b.number),
      };
    }),
  );

  return buildSpecContext(repoSlug, spec, fetched);
}

export function formatClosesFooter(
  specNumber: number,
  completedTicketNumbers: readonly number[],
  specComplete: boolean,
): string {
  const unique = [...new Set(completedTicketNumbers)].sort((a, b) => a - b);
  const ticketNumbers = specComplete ? unique.filter((n) => n !== specNumber) : unique;
  const lines = [
    ...(specComplete ? [`Closes #${specNumber}`] : []),
    ...ticketNumbers.map((n) => `Closes #${n}`),
  ];
  return lines.join("\n");
}

export async function ensureDraftPr(
  repoPath: string,
  ctx: SpecContext,
  integrationBranch: string,
  completedTicketNumbers: readonly number[],
  specComplete: boolean,
): Promise<string> {
  await mustExec("git", ["push", "-u", "origin", integrationBranch], repoPath);

  const existing = await execCmd(
    "gh",
    [
      "pr",
      "list",
      "--head",
      integrationBranch,
      "--state",
      "open",
      "--repo",
      ctx.repoSlug,
      "--json",
      "url",
      "--jq",
      ".[0].url // empty",
    ],
    repoPath,
  );
  if (existing.exitCode === 0 && existing.stdout.trim().length > 0) {
    return existing.stdout.trim();
  }

  const closes = formatClosesFooter(ctx.specNumber, completedTicketNumbers, specComplete);
  const body =
    closes.length > 0
      ? `Automated Sandcastle implementation of #${ctx.specNumber}.\n\n${closes}`
      : `Automated Sandcastle implementation of #${ctx.specNumber}.`;

  const url = await mustExec(
    "gh",
    [
      "pr",
      "create",
      "--repo",
      ctx.repoSlug,
      "--draft",
      "--base",
      "main",
      "--head",
      integrationBranch,
      "--title",
      `feat: ${ctx.specTitle}`,
      "--body",
      body,
    ],
    repoPath,
  );
  console.log(`Opened Draft PR: ${url}`);
  return url;
}

export async function updatePrBody(
  repoPath: string,
  repoSlug: string,
  prUrl: string,
  body: string,
): Promise<void> {
  await mustExec("gh", ["pr", "edit", prUrl, "--repo", repoSlug, "--body", body], repoPath);
}

export async function markPrReady(
  repoPath: string,
  repoSlug: string,
  prUrl: string,
): Promise<void> {
  await mustExec("gh", ["pr", "ready", prUrl, "--repo", repoSlug], repoPath);
}
