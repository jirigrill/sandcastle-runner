import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Output, opencode, run } from "@ai-hero/sandcastle";
import { seatbelt } from "@ai-hero/sandcastle/sandboxes/seatbelt";
import { z } from "zod";

export const ReviewSchema = z.object({
  approved: z.boolean(),
  summary: z.string(),
  issues: z.array(z.string()),
});
export type ReviewResult = z.infer<typeof ReviewSchema>;
export interface BuilderSession { readonly resume?: (prompt: string) => Promise<BuilderSession>; }

export interface AgentRunner {
  startBuilder(name: string, prompt: string): Promise<BuilderSession>;
  resumeBuilder(session: BuilderSession, prompt: string): Promise<BuilderSession>;
  runVerifier(name: string, prompt: string): Promise<ReviewResult>;
  runPrBody(name: string, prompt: string): Promise<string>;
}
export interface RunnerOptions {
  readonly cwd: string;
  readonly builderModel: string;
  readonly verifierModel: string;
  readonly idleTimeoutSeconds: number;
  readonly allowWeb: boolean;
  readonly builderShellOnly: boolean;
  readonly skillsDir: string;
}
export interface SandcastleRunnerDeps {
  readonly runFn?: typeof run;
  readonly opencodeFn?: typeof opencode;
  readonly seatbeltFn?: typeof seatbelt;
  readonly exportAuthPath?: () => string;
  readonly env?: NodeJS.ProcessEnv;
}

export const DEFAULT_RETRY_BACKOFF_MS = [5_000, 15_000, 30_000] as const;
const PLAYWRIGHT_CACHE_DIR = path.join(homedir(), "Library/Caches/ms-playwright");
const TRANSIENT_RE = [
  /\bECONNRESET\b/i, /\bETIMEDOUT\b/i, /\bECONNREFUSED\b/i, /\bEPIPE\b/i, /\bENOTFOUND\b/i,
  /\bEAI_AGAIN\b/i, /\bUND_ERR_SOCKET\b/i, /socket hang up/i, /socket connection was closed unexpectedly/i,
  /fetch failed/i, /Transport:/i, /\b(?:429|500|502|503|504)\b/, /rate[- ]?limit/i, /overloaded/i,
];
const shellQuote = (v: string): string => `'${v.replaceAll("'", "'\\''")}'`;

export const isTransientAgentError = (err: unknown): boolean =>
  TRANSIENT_RE.some((re) => re.test(err instanceof Error ? err.message : String(err)));

export async function withTransientRetry<T>(
  fn: () => Promise<T>,
  opts: { readonly label: string; readonly backoffMs?: readonly number[]; readonly sleep?: (ms: number) => Promise<void> },
): Promise<T> {
  const backoff = opts.backoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxAttempts = backoff.length + 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxAttempts || !isTransientAgentError(err)) throw err;
      const delay = backoff[attempt - 1] ?? 5_000;
      console.warn(`[retry] ${opts.label} (${attempt}/${maxAttempts}): ${err instanceof Error ? err.message.split("\n")[0] : String(err)}. Retrying in ${Math.round(delay / 1000)}s...`);
      await sleep(delay);
    }
  }
  throw new Error(`withTransientRetry exhausted for ${opts.label}`);
}

function serializeOpencodeConfig(permission: Record<string, string>, allowWeb: boolean): string {
  return JSON.stringify(allowWeb ? { websearch: { provider: "random" }, permission } : { permission });
}

export function buildBuilderConfigContent(builderShellOnly: boolean, allowWeb: boolean): string {
  const web = allowWeb ? "allow" : "deny";
  const permission: Record<string, string> = builderShellOnly
    ? { "*": "deny", shell: "allow", task: "deny", websearch: web, webfetch: web }
    : { task: "deny", websearch: web, webfetch: web };
  return serializeOpencodeConfig(permission, allowWeb);
}

export function buildVerifierConfigContent(allowWeb: boolean): string {
  const web = allowWeb ? "allow" : "deny";
  return serializeOpencodeConfig({ edit: "deny", task: "deny", websearch: web, webfetch: web }, allowWeb);
}

export function resolveXdgDataHomeMount(env: NodeJS.ProcessEnv = process.env): { readonly hostPath: string; readonly sandboxPath: string } | null {
  const raw = env.XDG_DATA_HOME?.trim();
  return raw ? { hostPath: raw, sandboxPath: raw } : null;
}

export function resolvePnpmLockDir(
  platform: NodeJS.Platform = process.platform,
  uid: number | null = process.getuid?.() ?? null,
  fallbackTmpDir: string = tmpdir(),
): string | null {
  if (uid === null) return null;
  const baseDir = platform === "darwin" ? "/private/tmp" : fallbackTmpDir;
  return path.join(baseDir, `pnpm-store-operation-locks-${uid}`);
}

export function buildAgentEnv(
  opencodeConfigContent: string,
  env: NodeJS.ProcessEnv = process.env,
  playwrightCacheDir: string = PLAYWRIGHT_CACHE_DIR,
): Record<string, string> {
  const out: Record<string, string> = { OPENCODE_CONFIG_CONTENT: opencodeConfigContent };
  const xdg = env.XDG_DATA_HOME?.trim();
  if (xdg) {
    Object.assign(out, {
      XDG_DATA_HOME: xdg,
      XDG_CACHE_HOME: path.join(xdg, "cache"),
      npm_config_store_dir: path.join(xdg, "pnpm-store"),
      npm_config_cache: path.join(xdg, "npm-cache"),
    });
  }
  if (existsSync(playwrightCacheDir)) out.PLAYWRIGHT_BROWSERS_PATH = playwrightCacheDir;
  return out;
}

let cachedAuth: { dir: string; file: string } | null = null;
function defaultExportAuthPath(): string {
  if (cachedAuth && existsSync(cachedAuth.file)) return cachedAuth.file;
  const json = execFileSync("opencode", ["auth", "export"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sandcastle-opencode-auth-")));
  chmodSync(dir, 0o700);
  const file = path.join(dir, "auth-export.json");
  writeFileSync(file, json, { encoding: "utf8", mode: 0o600 });
  chmodSync(file, 0o600);
  cachedAuth = { dir, file };
  process.once("exit", () => { if (cachedAuth) rmSync(cachedAuth.dir, { recursive: true, force: true }); });
  return file;
}

function createRunnerSandbox(skillsDir: string, authPath: string, seatbeltFn: typeof seatbelt, env: NodeJS.ProcessEnv) {
  const mounts: Array<{ hostPath: string; sandboxPath: string; readonly?: boolean }> = [{ hostPath: authPath, sandboxPath: authPath, readonly: true }];
  if (existsSync(skillsDir)) mounts.push({ hostPath: skillsDir, sandboxPath: skillsDir, readonly: true });
  if (existsSync(PLAYWRIGHT_CACHE_DIR)) mounts.push({ hostPath: PLAYWRIGHT_CACHE_DIR, sandboxPath: PLAYWRIGHT_CACHE_DIR, readonly: true });
  const xdgMount = resolveXdgDataHomeMount(env);
  if (xdgMount) {
    mkdirSync(xdgMount.hostPath, { recursive: true });
    mounts.push(xdgMount);
  }
  const lockDir = resolvePnpmLockDir();
  if (lockDir) {
    mkdirSync(lockDir, { recursive: true });
    mounts.push({ hostPath: lockDir, sandboxPath: lockDir });
  }
  return seatbeltFn({ mounts, machServices: { register: ["org.chromium.*"], lookup: ["org.chromium.Chromium.MachPortRendezvousServer.*"] } });
}

type RawSession = { readonly resume?: (prompt: string) => Promise<RawSession> };
const wrapSession = (res: RawSession): BuilderSession =>
  res.resume ? { resume: async (prompt) => wrapSession(await res.resume!(prompt)) } : {};

export function createSandcastleRunner(options: RunnerOptions, deps: SandcastleRunnerDeps = {}): AgentRunner {
  const [runFn, opencodeFn, seatbeltFn, exportAuthPath, env] = [
    deps.runFn ?? run, deps.opencodeFn ?? opencode, deps.seatbeltFn ?? seatbelt, deps.exportAuthPath ?? defaultExportAuthPath, deps.env ?? process.env,
  ];
  const baseOpts = (name: string, model: string, cfg: string, prompt: string) => {
    const authPath = exportAuthPath();
    return {
      name,
      cwd: options.cwd,
      branchStrategy: { type: "head" as const },
      maxIterations: 1,
      idleTimeoutSeconds: options.idleTimeoutSeconds,
      agent: opencodeFn(model, { extraArgs: ["--auto"], env: buildAgentEnv(cfg, env) }),
      sandbox: createRunnerSandbox(options.skillsDir, authPath, seatbeltFn, env),
      hooks: { sandbox: { onSandboxReady: [{ command: `opencode auth import --standalone ${shellQuote(authPath)}` }] } },
      prompt,
    };
  };
  return {
    async startBuilder(name, prompt) {
      const cfg = buildBuilderConfigContent(options.builderShellOnly, options.allowWeb);
      return wrapSession(await withTransientRetry(() => runFn(baseOpts(name, options.builderModel, cfg, prompt)), { label: `builder ${name}` }) as RawSession);
    },
    async resumeBuilder(session, prompt) {
      return session.resume
        ? withTransientRetry(() => session.resume!(prompt), { label: "builder resume" })
        : this.startBuilder("builder-resume-fallback", prompt);
    },
    async runVerifier(name, prompt) {
      const cfg = buildVerifierConfigContent(options.allowWeb);
      return (await withTransientRetry(
        () => runFn({ ...baseOpts(name, options.verifierModel, cfg, prompt), output: Output.object({ tag: "review", schema: ReviewSchema, maxRetries: 2 }) }),
        { label: `verifier ${name}` },
      )).output;
    },
    async runPrBody(name, prompt) {
      const cfg = buildVerifierConfigContent(options.allowWeb);
      return (await withTransientRetry(
        () => runFn({ ...baseOpts(name, options.verifierModel, cfg, prompt), output: Output.string({ tag: "pr-body", maxRetries: 2 }) }),
        { label: `pr-body ${name}` },
      )).output;
    },
  };
}
