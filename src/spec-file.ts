import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { buildSpecContext, type SpecContext, type SpecIssue, type TicketNode } from "./github.js";

const OfflineTicketSchema = z
  .object({
    number: z.number().int().positive(),
    title: z.string(),
    body: z.string(),
    state: z.enum(["OPEN", "CLOSED"]).default("OPEN"),
    url: z.string().default(""),
    blockedBy: z.array(z.number().int().positive()).default([]),
  })
  .strict();

export const OfflineSpecFileSchema = z
  .object({
    specNumber: z.number().int().positive(),
    specTitle: z
      .string()
      .refine((value) => value.trim().length > 0, "specTitle must be non-empty"),
    specBody: z.string(),
    repoSlug: z
      .string()
      .refine((value) => value.trim().length > 0, "repoSlug must be non-empty")
      .default("local/offline"),
    specUrl: z.string().default(""),
    tickets: z.array(OfflineTicketSchema).default([]),
  })
  .strict();

export type OfflineSpecFile = z.infer<typeof OfflineSpecFileSchema>;

function formatSchemaIssues(filePath: string | undefined, issues: z.core.$ZodIssue[]): string {
  const label = filePath ?? "<spec-file>";
  return (
    `Invalid spec file ${label}:\n` +
    issues
      .map((issue) => `- ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n")
  );
}

export function parseSpecFile(raw: string, filePath?: string): SpecContext {
  const label = filePath ?? "<spec-file>";
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in spec file ${label}: ${message}`, { cause: err });
  }

  const parsed = OfflineSpecFileSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error(formatSchemaIssues(filePath, parsed.error.issues));
  }

  const { specNumber, specTitle, specBody, repoSlug, specUrl, tickets } = parsed.data;

  const duplicates = new Set<number>();
  const seen = new Set<number>();
  for (const ticket of tickets) {
    if (seen.has(ticket.number)) {
      duplicates.add(ticket.number);
    }
    seen.add(ticket.number);
  }
  if (duplicates.size > 0) {
    const listed = [...duplicates].sort((a, b) => a - b).map((n) => `#${n}`).join(", ");
    throw new Error(`Invalid spec file ${label}: duplicate ticket number(s): ${listed}`);
  }

  for (const ticket of tickets) {
    for (const blocker of ticket.blockedBy) {
      if (!seen.has(blocker)) {
        throw new Error(
          `Invalid spec file ${label}: Ticket #${ticket.number} blockedBy references unknown ticket #${blocker}`,
        );
      }
    }
  }

  const spec: SpecIssue = {
    number: specNumber,
    title: specTitle,
    body: specBody,
    url: specUrl,
    state: "OPEN",
  };

  const ticketNodes: TicketNode[] = tickets.map((ticket) => ({
    number: ticket.number,
    title: ticket.title,
    body: ticket.body,
    url: ticket.url,
    state: ticket.state,
    blockedBy: ticket.blockedBy,
  }));

  return buildSpecContext(repoSlug, spec, ticketNodes);
}

export function loadSpecFile(filePath: string): SpecContext {
  if (!existsSync(filePath)) {
    throw new Error(`Spec file not found: ${filePath}`);
  }
  const raw = readFileSync(filePath, "utf8");
  return parseSpecFile(raw, filePath);
}
