import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { mustExec } from "./git.js";

export type ExecFn = (cmd: string, args: readonly string[], cwd: string) => Promise<string>;

const IssueStateSchema = z.enum(["OPEN", "CLOSED"]);
const SpecIssueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  state: IssueStateSchema,
});
const TicketIssueSchema = SpecIssueSchema.extend({
  blockedBy: z.object({ nodes: z.array(z.object({ number: z.number().int().positive() })).default([]) }).optional(),
});
const OfflineTicketSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  state: IssueStateSchema.default("OPEN"),
  url: z.string().default(""),
  blockedBy: z.array(z.number().int().positive()).default([]),
}).strict();
const OfflineSpecFileSchema = z.object({
  specNumber: z.number().int().positive(),
  specTitle: z.string().refine((v) => v.trim().length > 0, "specTitle must be non-empty"),
  specBody: z.string(),
  repoSlug: z.string().refine((v) => v.trim().length > 0, "repoSlug must be non-empty").default("local/offline"),
  specUrl: z.string().default(""),
  tickets: z.array(OfflineTicketSchema).default([]),
}).strict();

export type SpecIssue = z.infer<typeof SpecIssueSchema>;
export interface TicketNode extends SpecIssue { readonly blockedBy: readonly number[]; }
export interface SpecContext {
  readonly repoSlug: string;
  readonly specNumber: number;
  readonly specTitle: string;
  readonly specBody: string;
  readonly specUrl: string;
  readonly isStandalone: boolean;
  readonly tickets: readonly TicketNode[];
}

export function topoSortTickets(tickets: readonly TicketNode[]): TicketNode[] {
  const byNumber = new Map<number, TicketNode>();
  for (const t of tickets) {
    if (byNumber.has(t.number)) throw new Error(`Duplicate ticket number #${t.number}`);
    byNumber.set(t.number, t);
  }
  const inDegree = new Map<number, number>();
  const dependents = new Map<number, number[]>();
  for (const t of tickets) {
    const deps = new Set(t.blockedBy.filter((b) => byNumber.has(b)));
    inDegree.set(t.number, deps.size);
    for (const dep of deps) {
      const list = dependents.get(dep) ?? [];
      list.push(t.number);
      dependents.set(dep, list);
    }
  }
  const ready = [...byNumber.keys()].filter((n) => (inDegree.get(n) ?? 0) === 0).sort((a, b) => a - b);
  const sorted: TicketNode[] = [];
  while (ready.length > 0) {
    const cur = ready.shift()!;
    sorted.push(byNumber.get(cur)!);
    for (const next of dependents.get(cur) ?? []) {
      const deg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, deg);
      if (deg === 0) {
        ready.push(next);
        ready.sort((a, b) => a - b);
      }
    }
  }
  if (sorted.length < tickets.length) {
    const stuck = [...inDegree.entries()].filter(([, d]) => d > 0).map(([n]) => n).sort((a, b) => a - b);
    throw new Error(`Cyclic ticket dependencies detected involving: ${stuck.map((n) => `#${n}`).join(", ")}`);
  }
  return sorted;
}

export function buildSpecContext(repoSlug: string, spec: SpecIssue, subIssues: readonly TicketNode[]): SpecContext {
  const isStandalone = subIssues.length === 0;
  return {
    repoSlug,
    specNumber: spec.number,
    specTitle: spec.title,
    specBody: spec.body,
    specUrl: spec.url,
    isStandalone,
    tickets: isStandalone ? [{ ...spec, blockedBy: [] }] : topoSortTickets(subIssues),
  };
}

export function parseSpecFile(raw: string, filePath = "<spec-file>"): SpecContext {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in spec file ${filePath}: ${msg}`, { cause: err });
  }
  const parsed = OfflineSpecFileSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `- ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`Invalid spec file ${filePath}:\n${details}`);
  }
  const { specNumber, specTitle, specBody, repoSlug, specUrl, tickets } = parsed.data;
  const known = new Set(tickets.map((t) => t.number));
  for (const t of tickets) {
    for (const blocker of t.blockedBy) {
      if (!known.has(blocker)) {
        throw new Error(`Invalid spec file ${filePath}: Ticket #${t.number} blockedBy references unknown ticket #${blocker}`);
      }
    }
  }
  return buildSpecContext(repoSlug, { number: specNumber, title: specTitle, body: specBody, url: specUrl, state: "OPEN" }, tickets);
}

export function loadSpecFile(filePath: string): SpecContext {
  if (!existsSync(filePath)) throw new Error(`Spec file not found: ${filePath}`);
  return parseSpecFile(readFileSync(filePath, "utf8"), filePath);
}

export async function loadSpecFromGitHub(repoPath: string, specNumber: number, exec: ExecFn = mustExec): Promise<SpecContext> {
  const repoSlug = await exec("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], repoPath);
  const specRaw = await exec("gh", ["issue", "view", String(specNumber), "--repo", repoSlug, "--json", "number,title,body,url,state"], repoPath);
  const spec = SpecIssueSchema.parse(JSON.parse(specRaw));
  const subRaw = await exec("gh", ["api", `repos/${repoSlug}/issues/${specNumber}/sub_issues`, "--paginate", "--jq", ".[].number"], repoPath);
  const subNumbers = subRaw.split("\n").map((l) => l.trim()).filter(Boolean).map(Number);

  const subIssues = await Promise.all(
    subNumbers.map(async (num): Promise<TicketNode> => {
      const raw = await exec("gh", ["issue", "view", String(num), "--repo", repoSlug, "--json", "number,title,body,url,state,blockedBy"], repoPath);
      const p = TicketIssueSchema.parse(JSON.parse(raw));
      return { number: p.number, title: p.title, body: p.body, url: p.url, state: p.state, blockedBy: (p.blockedBy?.nodes ?? []).map((b) => b.number) };
    }),
  );
  return buildSpecContext(repoSlug, spec, subIssues);
}

export async function loadSpec(
  repoPath: string,
  specNumber: number,
  specFile: string | null,
  exec: ExecFn = mustExec,
): Promise<SpecContext> {
  return specFile !== null ? loadSpecFile(specFile) : loadSpecFromGitHub(repoPath, specNumber, exec);
}

export function selectTargetTickets(spec: SpecContext, ticketNumber?: number): readonly TicketNode[] {
  if (ticketNumber === undefined) return spec.tickets;
  const filtered = spec.tickets.filter((t) => t.number === ticketNumber);
  if (filtered.length === 0) throw new Error(`Ticket #${ticketNumber} not found in Spec #${spec.specNumber}`);
  return filtered;
}

export function formatClosesFooter(specNumber: number, completedTicketNumbers: readonly number[], specComplete: boolean): string {
  const unique = [...new Set(completedTicketNumbers)].sort((a, b) => a - b);
  const tickets = specComplete ? unique.filter((n) => n !== specNumber) : unique;
  return [...(specComplete ? [`Closes #${specNumber}`] : []), ...tickets.map((n) => `Closes #${n}`)].join("\n");
}
