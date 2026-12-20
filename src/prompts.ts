import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { RUNNER_ROOT } from "./config.js";

export const PROMPTS_DIR = path.join(RUNNER_ROOT, "prompts");

const PLACEHOLDER_RE = /\{\{([A-Za-z0-9_]+)\}\}/g;

export function renderTemplate(
  template: string,
  vars: Readonly<Record<string, string>>,
): string {
  const missing = new Set<string>();
  const rendered = template.replace(PLACEHOLDER_RE, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      return vars[key]!;
    }
    missing.add(key);
    return match;
  });

  if (missing.size > 0) {
    const listed = [...missing]
      .sort()
      .map((k) => `{{${k}}}`)
      .join(", ");
    throw new Error(`Unresolved prompt placeholder(s): ${listed}`);
  }
  return rendered;
}

export function loadPrompt(
  name: string,
  vars: Readonly<Record<string, string>>,
  promptsDir: string = PROMPTS_DIR,
): string {
  const filename = name.endsWith(".md") ? name : `${name}.md`;
  const fullPath = path.join(promptsDir, filename);
  if (!existsSync(fullPath)) {
    throw new Error(`Prompt template not found: ${fullPath}`);
  }
  return renderTemplate(readFileSync(fullPath, "utf8"), vars);
}
