import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { opencode } from "@ai-hero/sandcastle";
import { seatbelt } from "@ai-hero/sandcastle/sandboxes/seatbelt";
import { shellQuote } from "./shell.js";

const OPENCODE_CONFIG_CONTENT = JSON.stringify({
  websearch: {
    provider: "random",
  },
  permission: {
    websearch: "allow",
    webfetch: "allow",
  },
});

const OPENCODE_NO_WEB_CONFIG_CONTENT = JSON.stringify({
  permission: {
    websearch: "deny",
    webfetch: "deny",
  },
});

const OPENCODE_SHELL_ONLY_CONFIG_CONTENT = JSON.stringify({
  permission: {
    "*": "deny",
    shell: "allow",
  },
});

export const SKILLS_DIR = path.join(homedir(), ".agents/skills");
export const PROMPTS_DIR = path.resolve(import.meta.dirname, "..", "prompts");

const OPENCODE_AUTH_PATH = path.join(homedir(), ".local/share/opencode/auth.json");
export const PLAYWRIGHT_CACHE_DIR = path.join(homedir(), "Library/Caches/ms-playwright");

export interface CreateAgentOptions {
  readonly shellOnly?: boolean;
  readonly allowWeb?: boolean;
  readonly playwrightCacheDir?: string;
}

export function resolveXdgDataHome(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.XDG_DATA_HOME;
  if (raw === undefined || raw.trim().length === 0) {
    return null;
  }
  return raw;
}

export function resolveXdgDataHomeMount(
  env: NodeJS.ProcessEnv = process.env,
): { readonly hostPath: string; readonly sandboxPath: string } | null {
  const xdgDataHome = resolveXdgDataHome(env);
  if (xdgDataHome === null) {
    return null;
  }
  mkdirSync(xdgDataHome, { recursive: true });
  return { hostPath: xdgDataHome, sandboxPath: xdgDataHome };
}

export function buildAgentEnv(options?: CreateAgentOptions): Record<string, string> {
  let opencodeConfig = OPENCODE_CONFIG_CONTENT;
  if (options?.shellOnly) {
    opencodeConfig = OPENCODE_SHELL_ONLY_CONFIG_CONTENT;
  } else if (options?.allowWeb === false) {
    opencodeConfig = OPENCODE_NO_WEB_CONFIG_CONTENT;
  }

  const env: Record<string, string> = {
    OPENCODE_CONFIG_CONTENT: opencodeConfig,
  };
  const xdgDataHome = resolveXdgDataHome();
  if (xdgDataHome !== null) {
    env.XDG_DATA_HOME = xdgDataHome;
  }
  const cacheDir = options?.playwrightCacheDir ?? PLAYWRIGHT_CACHE_DIR;
  if (existsSync(cacheDir)) {
    env.PLAYWRIGHT_BROWSERS_PATH = cacheDir;
  }
  return env;
}

export function createAgent(model: string, options?: CreateAgentOptions) {
  // Pass ModelSpec (provider/model[#effort]) verbatim to opencode's --model flag.
  // Do not use Sandcastle's `variant` option: it emits --variant, which the installed
  // `opencode run` CLI rejects (it expects provider/model#<effort> on --model).
  return opencode(model, {
    extraArgs: ["--auto"],
    env: buildAgentEnv(options),
  });
}

let exportedAuthDir: string | null = null;
let exportedAuthPath: string | null = null;
let exitHookRegistered = false;

export function cleanupOpenCodeAuth(): void {
  if (exportedAuthDir !== null) {
    rmSync(exportedAuthDir, { recursive: true, force: true });
    exportedAuthDir = null;
    exportedAuthPath = null;
  }
}

function ensureExportedAuthPath(): string | null {
  if (exportedAuthPath !== null && existsSync(exportedAuthPath)) {
    return exportedAuthPath;
  }

  const exportedJson = execFileSync("opencode", ["auth", "export"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sandcastle-opencode-auth-")));
  chmodSync(dir, 0o700);
  const filePath = path.join(dir, "auth-export.json");
  writeFileSync(filePath, exportedJson, { encoding: "utf8", mode: 0o600 });
  chmodSync(filePath, 0o600);

  exportedAuthDir = dir;
  exportedAuthPath = filePath;

  if (!exitHookRegistered) {
    exitHookRegistered = true;
    process.once("exit", cleanupOpenCodeAuth);
  }

  return exportedAuthPath;
}

export function createSandbox(skillsDir: string = SKILLS_DIR) {
  const mounts: Array<{ hostPath: string; sandboxPath: string; readonly?: boolean }> = [];
  const authExportPath = ensureExportedAuthPath();

  if (authExportPath !== null) {
    mounts.push({
      hostPath: authExportPath,
      sandboxPath: authExportPath,
      readonly: true,
    });
  } else if (existsSync(OPENCODE_AUTH_PATH)) {
    mounts.push({
      hostPath: OPENCODE_AUTH_PATH,
      sandboxPath: OPENCODE_AUTH_PATH,
      readonly: true,
    });
  }
  if (existsSync(skillsDir)) {
    mounts.push({ hostPath: skillsDir, sandboxPath: skillsDir, readonly: true });
  }
  if (existsSync(PLAYWRIGHT_CACHE_DIR)) {
    mounts.push({
      hostPath: PLAYWRIGHT_CACHE_DIR,
      sandboxPath: PLAYWRIGHT_CACHE_DIR,
      readonly: true,
    });
  }
  const xdgDataHomeMount = resolveXdgDataHomeMount();
  if (xdgDataHomeMount !== null) {
    mounts.push(xdgDataHomeMount);
  }

  // pnpm v12+ ignores TMPDIR and writes store locks to /private/tmp/pnpm-store-operation-locks-<uid>
  const uid = process.getuid?.();
  if (uid !== undefined) {
    const pnpmLockDir = `/private/tmp/pnpm-store-operation-locks-${uid}`;
    mkdirSync(pnpmLockDir, { recursive: true });
    mounts.push({ hostPath: pnpmLockDir, sandboxPath: pnpmLockDir });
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
  const authExportPath = ensureExportedAuthPath();
  if (authExportPath !== null) {
    const quotedExport = shellQuote(authExportPath);
    return {
      sandbox: {
        onSandboxReady: [
          {
            command: `opencode auth import --standalone ${quotedExport}`,
          },
        ],
      },
    };
  }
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
