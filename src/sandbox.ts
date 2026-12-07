import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { seatbelt } from "@ai-hero/sandcastle/sandboxes/seatbelt";
import { shellQuote } from "./shell.js";

export const SKILLS_DIR = path.join(homedir(), ".agents/skills");
export const PROMPTS_DIR = path.resolve(import.meta.dirname, "..", "prompts");

const OPENCODE_AUTH_PATH = path.join(homedir(), ".local/share/opencode/auth.json");
const PLAYWRIGHT_CACHE_DIR = path.join(homedir(), "Library/Caches/ms-playwright");

export function createSandbox() {
  const mounts: Array<{ hostPath: string; sandboxPath: string; readonly?: boolean }> = [];

  if (existsSync(OPENCODE_AUTH_PATH)) {
    mounts.push({
      hostPath: OPENCODE_AUTH_PATH,
      sandboxPath: OPENCODE_AUTH_PATH,
      readonly: true,
    });
  }
  if (existsSync(SKILLS_DIR)) {
    mounts.push({ hostPath: SKILLS_DIR, sandboxPath: SKILLS_DIR, readonly: true });
  }
  if (existsSync(PLAYWRIGHT_CACHE_DIR)) {
    mounts.push({
      hostPath: PLAYWRIGHT_CACHE_DIR,
      sandboxPath: PLAYWRIGHT_CACHE_DIR,
      readonly: true,
    });
  }

  return seatbelt({
    mounts,
    machServices: {
      register: ["org.chromium.*"],
      lookup: ["org.chromium.Chromium.MachPortRendezvousServer.*"],
    },
  });
}

export function createSandboxHooks() {
  if (!existsSync(OPENCODE_AUTH_PATH)) {
    return undefined;
  }
  const quotedAuth = shellQuote(OPENCODE_AUTH_PATH);
  return {
    sandbox: {
      onSandboxReady: [
        {
          command: `mkdir -p "$HOME/.local/share/opencode" && cp ${quotedAuth} "$HOME/.local/share/opencode/auth.json"`,
        },
      ],
    },
  };
}
