import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { opencode } from "@ai-hero/sandcastle";
import { seatbelt } from "@ai-hero/sandcastle/sandboxes/seatbelt";
import { shellQuote } from "./shell.js";

export const SKILLS_DIR = path.join(homedir(), ".agents/skills");
export const PROMPTS_DIR = path.resolve(import.meta.dirname, "..", "prompts");

const OPENCODE_AUTH_PATH = path.join(homedir(), ".local/share/opencode/auth.json");
export const PLAYWRIGHT_CACHE_DIR = path.join(homedir(), "Library/Caches/ms-playwright");

export interface CreateAgentOptions {
  readonly shellOnly?: boolean;
  readonly allowWeb?: boolean;
  readonly disableSubagents?: boolean;
  readonly orchestrator?: boolean;
  readonly readOnly?: boolean;
  readonly playwrightCacheDir?: string;
}

export function buildPermissionMatrix(options?: CreateAgentOptions): Record<string, string> {
  const shellOnly = options?.shellOnly === true;
  const allowWeb = options?.allowWeb !== false;
  const disableSubagents = options?.disableSubagents === true;
  const orchestrator = options?.orchestrator === true;
  const readOnly = options?.readOnly === true;

  const permission: Record<string, string> = {};
  if (orchestrator) {
    permission.edit = "deny";
    permission.task = "allow";
    permission.shell = "allow";
    permission.websearch = allowWeb ? "allow" : "deny";
    permission.webfetch = allowWeb ? "allow" : "deny";
    return permission;
  }
  if (readOnly) {
    permission.edit = "deny";
    permission.task = "deny";
  }
  if (shellOnly) {
    permission["*"] = "deny";
    permission.shell = "allow";
  }
  if (allowWeb) {
    permission.websearch = "allow";
    permission.webfetch = "allow";
  } else if (!shellOnly) {
    permission.websearch = "deny";
    permission.webfetch = "deny";
  }
  if (disableSubagents) {
    permission.task = "deny";
  }
  return permission;
}

function buildOpenCodeConfigContent(options?: CreateAgentOptions): string {
  const allowWeb = options?.allowWeb !== false;
  const permission = buildPermissionMatrix(options);

  return allowWeb
    ? JSON.stringify({ websearch: { provider: "random" }, permission })
    : JSON.stringify({ permission });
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
  const env: Record<string, string> = {
    OPENCODE_CONFIG_CONTENT: buildOpenCodeConfigContent(options),
  };
  const xdgDataHome = resolveXdgDataHome();
  if (xdgDataHome !== null) {
    env.XDG_DATA_HOME = xdgDataHome;
    env.XDG_CACHE_HOME = path.join(xdgDataHome, "cache");
    env.npm_config_store_dir = path.join(xdgDataHome, "pnpm-store");
    env.npm_config_cache = path.join(xdgDataHome, "npm-cache");
  }
  const cacheDir = options?.playwrightCacheDir ?? PLAYWRIGHT_CACHE_DIR;
  if (existsSync(cacheDir)) {
    env.PLAYWRIGHT_BROWSERS_PATH = cacheDir;
  }
  return env;
}

export function createAgent(model: string, options?: CreateAgentOptions) {
  // Pass ModelSpec (provider/model[#effort]) verbatim to opencode --model flag.
  // Do not use the Sandcastle variant option: it emits --variant, which the installed
  // opencode run CLI rejects (it expects provider/model#<effort> on --model).
  return opencode(model, {
    extraArgs: ["--auto", "--standalone", "--archived"],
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

function registerAuthCleanup(): void {
  if (exitHookRegistered) {
    return;
  }
  exitHookRegistered = true;
  process.once("exit", cleanupOpenCodeAuth);
  process.once("SIGINT", () => {
    cleanupOpenCodeAuth();
    process.kill(process.pid, "SIGINT");
  });
  process.once("SIGTERM", () => {
    cleanupOpenCodeAuth();
    process.kill(process.pid, "SIGTERM");
  });
}

export function ensureExportedAuthPath(): string | null {
  if (exportedAuthPath !== null && existsSync(exportedAuthPath)) {
    return exportedAuthPath;
  }
  if (exportedAuthDir !== null) {
    cleanupOpenCodeAuth();
  }

  const exportedJson = execFileSync("opencode", ["auth", "export"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sandcastle-opencode-auth-")));
  exportedAuthDir = dir;
  registerAuthCleanup();

  try {
    chmodSync(dir, 0o700);
    const filePath = path.join(dir, "auth-export.json");
    writeFileSync(filePath, exportedJson, { encoding: "utf8", mode: 0o600 });
    chmodSync(filePath, 0o600);
    exportedAuthPath = filePath;
  } catch (err) {
    cleanupOpenCodeAuth();
    throw err;
  }

  return exportedAuthPath;
}

export interface SandboxMount {
  readonly hostPath: string;
  readonly sandboxPath: string;
  readonly readonly?: boolean;
}

export interface SandboxMountsOptions {
  readonly authExportPath?: string | null;
  readonly opencodeAuthPath?: string | null;
  readonly skillsDir?: string | null;
  readonly playwrightCacheDir?: string | null;
  readonly xdgDataHomeMount?: { readonly hostPath: string; readonly sandboxPath: string } | null;
  readonly pnpmLockDir?: string | null;
  readonly subagentsDir?: string | null;
  readonly fileExists?: (filePath: string) => boolean;
}

export function buildSandboxMounts(options: SandboxMountsOptions = {}): SandboxMount[] {
  const fileExists = options.fileExists ?? existsSync;
  const mounts: SandboxMount[] = [];

  if (options.authExportPath) {
    mounts.push({
      hostPath: options.authExportPath,
      sandboxPath: options.authExportPath,
      readonly: true,
    });
  } else if (options.opencodeAuthPath && fileExists(options.opencodeAuthPath)) {
    mounts.push({
      hostPath: options.opencodeAuthPath,
      sandboxPath: options.opencodeAuthPath,
      readonly: true,
    });
  }
  if (options.skillsDir && fileExists(options.skillsDir)) {
    mounts.push({ hostPath: options.skillsDir, sandboxPath: options.skillsDir, readonly: true });
  }
  if (options.playwrightCacheDir && fileExists(options.playwrightCacheDir)) {
    mounts.push({
      hostPath: options.playwrightCacheDir,
      sandboxPath: options.playwrightCacheDir,
      readonly: true,
    });
  }
  if (options.xdgDataHomeMount) {
    mounts.push(options.xdgDataHomeMount);
  }
  if (options.pnpmLockDir) {
    mounts.push({ hostPath: options.pnpmLockDir, sandboxPath: options.pnpmLockDir });
  }
  if (options.subagentsDir) {
    mounts.push({
      hostPath: options.subagentsDir,
      sandboxPath: options.subagentsDir,
      readonly: true,
    });
  }
  return mounts;
}

export interface SandboxOptions {
  readonly subagentsDir?: string;
}

export function createSandbox(skillsDir: string = SKILLS_DIR, options?: SandboxOptions) {
  const authExportPath = ensureExportedAuthPath();

  // pnpm v12+ ignores TMPDIR and writes store locks to /private/tmp/pnpm-store-operation-locks-<uid>
  let pnpmLockDir: string | null = null;
  const uid = process.getuid?.();
  if (uid !== undefined) {
    pnpmLockDir = `/private/tmp/pnpm-store-operation-locks-${uid}`;
    mkdirSync(pnpmLockDir, { recursive: true });
  }

  const mounts = buildSandboxMounts({
    authExportPath,
    opencodeAuthPath: OPENCODE_AUTH_PATH,
    skillsDir,
    playwrightCacheDir: PLAYWRIGHT_CACHE_DIR,
    xdgDataHomeMount: resolveXdgDataHomeMount(),
    pnpmLockDir,
    subagentsDir: options?.subagentsDir ?? null,
  });

  return seatbelt({
    mounts,
    machServices: {
      register: ["org.chromium.*"],
      lookup: ["org.chromium.Chromium.MachPortRendezvousServer.*"],
    },
  });
}

export interface BuildSandboxHooksParams {
  readonly authExportPath?: string | null;
  readonly opencodeAuthPath?: string | null;
  readonly authFileExists?: boolean;
  readonly subagentsDir?: string | null;
}

export interface SandboxHooksConfig {
  readonly sandbox: {
    readonly onSandboxReady: readonly { readonly command: string }[];
  };
}

export interface SandboxHooksOptions {
  readonly subagentsDir?: string;
  readonly authExportPath?: string | null;
  readonly opencodeAuthExists?: boolean;
}

export function buildSubagentsCopyHookCommand(subagentsDir: string): string {
  const quotedDir = shellQuote(subagentsDir);
  return `mkdir -p "$HOME/.config/opencode/agents" && cp ${quotedDir}/*.md "$HOME/.config/opencode/agents/"`;
}

export function buildSandboxHooksConfig(
  params: BuildSandboxHooksParams = {},
): SandboxHooksConfig | undefined {
  const commands: string[] = [];
  if (params.authExportPath) {
    commands.push(`opencode auth import --standalone ${shellQuote(params.authExportPath)}`);
  } else if (params.authFileExists && params.opencodeAuthPath) {
    commands.push(
      `mkdir -p "$HOME/.local/share/opencode" && cp ${shellQuote(params.opencodeAuthPath)} "$HOME/.local/share/opencode/auth.json"`,
    );
  }
  if (params.subagentsDir) {
    commands.push(buildSubagentsCopyHookCommand(params.subagentsDir));
  }
  if (commands.length === 0) {
    return undefined;
  }
  return {
    sandbox: {
      onSandboxReady: commands.map((command) => ({ command })),
    },
  };
}

export function createSandboxHooks(options?: SandboxHooksOptions) {
  const hasAuthOverride =
    options !== undefined && ("authExportPath" in options || "opencodeAuthExists" in options);
  const authExportPath = hasAuthOverride
    ? (options.authExportPath ?? null)
    : ensureExportedAuthPath();
  if (authExportPath !== null) {
    return buildSandboxHooksConfig({
      authExportPath,
      subagentsDir: options?.subagentsDir ?? null,
    });
  }
  const authFileExists = options?.opencodeAuthExists ?? existsSync(OPENCODE_AUTH_PATH);
  return buildSandboxHooksConfig({
    opencodeAuthPath: OPENCODE_AUTH_PATH,
    authFileExists,
    subagentsDir: options?.subagentsDir ?? null,
  });
}
