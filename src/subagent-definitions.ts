import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildPermissionMatrix } from "./sandbox.js";

export interface BuilderAgentDefinitionParams {
  readonly builderModel: string;
  readonly builderShellOnly: boolean;
  readonly allowWeb: boolean;
  readonly skillsDir: string;
}

export interface VerifierAgentDefinitionParams {
  readonly verifierModel: string;
  readonly index: number;
  readonly allowWeb: boolean;
  readonly skillsDir: string;
}

export interface SubagentDefinitionOptions {
  readonly builderModel: string;
  readonly builderShellOnly: boolean;
  readonly allowWeb: boolean;
  readonly verifierModels: readonly string[];
  readonly skillsDir: string;
}

export interface SubagentDefinition {
  readonly name: string;
  readonly filename: string;
  readonly content: string;
}

export interface MaterializedSubagentDefinitions {
  readonly dir: string;
  readonly files: readonly string[];
  readonly cleanup: () => void;
}

function renderPermissionBlock(permission: Record<string, string>): string {
  return Object.entries(permission)
    .map(([key, value]) => {
      const yamlKey = key === "*" ? "\"*\"" : key;
      return `  ${yamlKey}: ${value}`;
    })
    .join("\n");
}

function renderFrontmatter(params: {
  readonly description: string;
  readonly model: string;
  readonly permission: Record<string, string>;
}): string {
  return [
    "---",
    `description: ${params.description}`,
    "mode: subagent",
    `model: ${params.model}`,
    "permission:",
    renderPermissionBlock(params.permission),
    "---",
  ].join("\n");
}

export function buildBuilderAgentMarkdown(params: BuilderAgentDefinitionParams): string {
  const frontmatter = renderFrontmatter({
    description: "Delegated Builder subagent that implements ticket slices with TDD",
    model: params.builderModel,
    permission: buildPermissionMatrix({
      shellOnly: params.builderShellOnly,
      allowWeb: params.allowWeb,
    }),
  });
  return `${frontmatter}

# Builder Subagent

You are the delegated Builder for a single ticket slice assigned by the Orchestrator.
Follow the TDD discipline in \`${params.skillsDir}/tdd/SKILL.md\` and the codebase-design
principles in \`${params.skillsDir}/codebase-design/SKILL.md\`.

- Read \`AGENTS.md\`, \`GLOSSARY.md\`, and \`CODING_STANDARDS.md\` before editing.
- Write a focused failing test, implement the minimal clean solution, and refactor.
- Commit clean checkpoints on the integration branch and run the verify command after each milestone.
- Leave the working tree clean when your slice is complete.
`;
}

export function buildVerifierAgentMarkdown(params: VerifierAgentDefinitionParams): string {
  const permission: Record<string, string> = {
    edit: "deny",
    task: "deny",
    shell: "allow",
    websearch: params.allowWeb ? "allow" : "deny",
    webfetch: params.allowWeb ? "allow" : "deny",
  };
  const frontmatter = renderFrontmatter({
    description: "Independent read-only cross-model Verifier subagent",
    model: params.verifierModel,
    permission,
  });
  return `${frontmatter}

# Verifier Subagent ${params.index}

You are an independent, strict read-only Verifier. Never edit files or create commits.
Read \`AGENTS.md\`, \`GLOSSARY.md\`, \`CODING_STANDARDS.md\`, and
\`${params.skillsDir}/code-review/SKILL.md\` before reviewing.

Review the assigned ticket or milestone diff against its Acceptance Criteria, the Spec,
and repository invariants. Return concrete blocking defects with file references and a
minimal safe fix, or approve when everything passes.

# ANTI-SHORTCUT VERIFICATION CHECKLIST

Verify each class against the actual repository contents (not only the diff):

1. **Fixture & media asset authenticity (real fixtures/assets):** External API fixtures match the real upstream schema and preserve every real status/code branch (no fabricated payloads or silently dropped rows); media assets are genuinely non-empty, non-placeholder files and are referenced consistently.
2. **\`CODING_STANDARDS.md\` property-test coverage:** Every stateful controller, parser, and module has substantive \`fast-check\` property-based tests with structure-aware generators that hit non-trivial branches, not just one module or a token test.
3. **Boot/initial-state symmetry:** Boot and initial states obey the same timeouts, defaults, and invariants as steady-state transitions (for example, startup timeout on the first observation and symmetric initial UI/toolbar state).
4. **External time/date boundaries (UTC rollover/staleness/5xx negative-caching):** Verify UTC rollover (UTC midnight/date rollovers), observation timestamp staleness, and negative-caching of 5xx errors (never negative-cache 5xx/transient failures).
`;
}

export function buildSubagentDefinitions(
  options: SubagentDefinitionOptions,
): readonly SubagentDefinition[] {
  const definitions: SubagentDefinition[] = [
    {
      name: "builder",
      filename: "builder.md",
      content: buildBuilderAgentMarkdown({
        builderModel: options.builderModel,
        builderShellOnly: options.builderShellOnly,
        allowWeb: options.allowWeb,
        skillsDir: options.skillsDir,
      }),
    },
  ];
  options.verifierModels.forEach((verifierModel, idx) => {
    const index = idx + 1;
    definitions.push({
      name: `verifier-${index}`,
      filename: `verifier-${index}.md`,
      content: buildVerifierAgentMarkdown({
        verifierModel,
        index,
        allowWeb: options.allowWeb,
        skillsDir: options.skillsDir,
      }),
    });
  });
  return definitions;
}


const materializedDirs = new Set<string>();
let exitHookRegistered = false;

export function cleanupMaterializedSubagents(): void {
  for (const dir of [...materializedDirs]) {
    rmSync(dir, { recursive: true, force: true });
  }
  materializedDirs.clear();
}

function registerExitCleanup(): void {
  if (exitHookRegistered) {
    return;
  }
  exitHookRegistered = true;
  process.once("exit", cleanupMaterializedSubagents);
  process.once("SIGINT", () => {
    cleanupMaterializedSubagents();
    process.kill(process.pid, "SIGINT");
  });
  process.once("SIGTERM", () => {
    cleanupMaterializedSubagents();
    process.kill(process.pid, "SIGTERM");
  });
}

export function materializeSubagentDefinitions(
  definitions: readonly SubagentDefinition[],
): MaterializedSubagentDefinitions {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sandcastle-subagent-defs-")));
  materializedDirs.add(dir);
  registerExitCleanup();

  let files: string[];
  try {
    chmodSync(dir, 0o700);
    files = definitions.map((definition) => {
      const filePath = path.join(dir, definition.filename);
      writeFileSync(filePath, definition.content, { encoding: "utf8", mode: 0o600 });
      chmodSync(filePath, 0o600);
      return filePath;
    });
  } catch (err) {
    materializedDirs.delete(dir);
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    materializedDirs.delete(dir);
    rmSync(dir, { recursive: true, force: true });
  };

  return { dir, files, cleanup };
}
