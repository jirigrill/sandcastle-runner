import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RETRY_BACKOFF_MS,
  ReviewSchema,
  buildAgentEnv,
  buildBuilderConfigContent,
  buildVerifierConfigContent,
  createSandcastleRunner,
  resolvePnpmLockDir,
  resolveXdgDataHomeMount,
  withTransientRetry,
} from "../src/runner.js";

describe("runner permission matrix", () => {
  it("enforces builderShellOnly + allowWeb combinations", () => {
    const shellWeb = JSON.parse(buildBuilderConfigContent(true, true));
    expect(shellWeb.permission).toEqual({
      "*": "deny",
      shell: "allow",
      task: "deny",
      websearch: "allow",
      webfetch: "allow",
    });

    const shellNoWeb = JSON.parse(buildBuilderConfigContent(true, false));
    expect(shellNoWeb.permission).toEqual({
      "*": "deny",
      shell: "allow",
      task: "deny",
      websearch: "deny",
      webfetch: "deny",
    });

    const fullWeb = JSON.parse(buildBuilderConfigContent(false, true));
    expect(fullWeb.permission).toEqual({
      task: "deny",
      websearch: "allow",
      webfetch: "allow",
    });

    const fullNoWeb = JSON.parse(buildBuilderConfigContent(false, false));
    expect(fullNoWeb.permission).toEqual({
      task: "deny",
      websearch: "deny",
      webfetch: "deny",
    });
  });

  it("enforces read-only Verifier permissions with allowWeb toggle", () => {
    const webOn = JSON.parse(buildVerifierConfigContent(true));
    expect(webOn.permission).toEqual({
      edit: "deny",
      task: "deny",
      websearch: "allow",
      webfetch: "allow",
    });

    const webOff = JSON.parse(buildVerifierConfigContent(false));
    expect(webOff.permission).toEqual({
      edit: "deny",
      task: "deny",
      websearch: "deny",
      webfetch: "deny",
    });
  });
});

describe("XDG_DATA_HOME forwarding and mount resolution", () => {
  it("forwards XDG/npm cache env vars only when XDG_DATA_HOME is set", () => {
    const withXdg = buildAgentEnv("{}", { XDG_DATA_HOME: "/tmp/custom-xdg" }, "/nonexistent-pw");
    expect(withXdg.XDG_DATA_HOME).toBe("/tmp/custom-xdg");
    expect(withXdg.XDG_CACHE_HOME).toBe(path.join("/tmp/custom-xdg", "cache"));
    expect(withXdg.npm_config_store_dir).toBe(path.join("/tmp/custom-xdg", "pnpm-store"));
    expect(withXdg.npm_config_cache).toBe(path.join("/tmp/custom-xdg", "npm-cache"));

    const withoutXdg = buildAgentEnv("{}", {}, "/nonexistent-pw");
    expect(withoutXdg.XDG_DATA_HOME).toBeUndefined();
    expect(withoutXdg.XDG_CACHE_HOME).toBeUndefined();
    expect(withoutXdg.npm_config_store_dir).toBeUndefined();
    expect(withoutXdg.npm_config_cache).toBeUndefined();

    const blankXdg = buildAgentEnv("{}", { XDG_DATA_HOME: "   " }, "/nonexistent-pw");
    expect(blankXdg.XDG_DATA_HOME).toBeUndefined();
  });

  it("returns null mount when XDG_DATA_HOME is unset or blank and stays pure when set", () => {
    expect(resolveXdgDataHomeMount({})).toBeNull();
    expect(resolveXdgDataHomeMount({ XDG_DATA_HOME: "" })).toBeNull();

    const nonExistent = path.join(tmpdir(), `sc-pure-xdg-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    expect(resolveXdgDataHomeMount({ XDG_DATA_HOME: nonExistent })).toEqual({
      hostPath: nonExistent,
      sandboxPath: nonExistent,
    });
    expect(existsSync(nonExistent)).toBe(false);
  });

  it("resolves pnpm lock dir to /private/tmp on macOS and fallback tmpdir on Linux", () => {
    expect(resolvePnpmLockDir("darwin", 501, "/tmp")).toBe("/private/tmp/pnpm-store-operation-locks-501");
    expect(resolvePnpmLockDir("linux", 1001, "/tmp")).toBe("/tmp/pnpm-store-operation-locks-1001");
    expect(resolvePnpmLockDir("linux", null, "/tmp")).toBeNull();
  });
});

describe("withTransientRetry", () => {
  it("retries transient ECONNRESET and 5xx errors with 5s -> 15s -> 30s backoff", async () => {
    const delays: number[] = [];
    let attempt = 0;
    const result = await withTransientRetry(
      async () => {
        attempt++;
        if (attempt === 1) throw new Error("Transport: ECONNRESET");
        if (attempt === 2) throw new Error("Upstream returned 503 Service Unavailable");
        return "ok";
      },
      {
        label: "test-op",
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(result).toBe("ok");
    expect(DEFAULT_RETRY_BACKOFF_MS).toEqual([5_000, 15_000, 30_000]);
    expect(delays).toEqual([5_000, 15_000]);
  });

  it("does not retry non-transient errors", async () => {
    const sleep = vi.fn(async () => {});
    await expect(
      withTransientRetry(
        async () => {
          throw new Error("Invalid syntax in prompt");
        },
        { label: "non-transient", sleep },
      ),
    ).rejects.toThrow("Invalid syntax in prompt");
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("createSandcastleRunner adapter", () => {
  it("passes inline prompt, maxIterations=1, verbatim model, and structured outputs", async () => {
    const runCalls: Array<Record<string, unknown>> = [];
    const opencodeCalls: Array<{ model: string; options: unknown }> = [];
    const resumeSpy = vi.fn(async (prompt: string) => ({
      stdout: `resumed:${prompt}`,
      resume: undefined,
    }));

    const runner = createSandcastleRunner(
      {
        cwd: "/tmp/repo",
        builderModel: "opencode-go/deepseek-v4.1-flash#high",
        verifierModel: "opencode-go/qwen3.8-flash#xhigh",
        idleTimeoutSeconds: 1200,
        allowWeb: true,
        builderShellOnly: true,
        skillsDir: "/tmp/skills",
      },
      {
        env: {},
        exportAuthPath: () => "/tmp/auth-export.json",
        opencodeFn: ((model: string, options?: unknown) => {
          opencodeCalls.push({ model, options });
          return { name: "mock-opencode", model, options };
        }) as never,
        seatbeltFn: (() => ({ tag: "bind-mount" })) as never,
        runFn: (async (opts: Record<string, unknown>) => {
          runCalls.push(opts);
          if (opts.name === "verify-1") {
            return { output: { approved: true, summary: "LGTM", issues: [] }, stdout: "" };
          }
          if (opts.name === "pr-body") {
            return { output: "## Summary\nDone", stdout: "" };
          }
          return { stdout: "built", resume: resumeSpy };
        }) as never,
      },
    );

    const session = await runner.startBuilder("build-1", "Implement ticket #1");
    await runner.resumeBuilder(session, "Implement ticket #2");
    const review = await runner.runVerifier("verify-1", "Review integration");
    const prBody = await runner.runPrBody("pr-body", "Write PR body");

    expect(review).toEqual({ approved: true, summary: "LGTM", issues: [] });
    expect(ReviewSchema.parse(review)).toEqual(review);
    expect(prBody).toBe("## Summary\nDone");
    expect(resumeSpy).toHaveBeenCalledWith("Implement ticket #2");

    // Verify all v2 safety invariants on every run() call
    expect(runCalls).toHaveLength(3);
    for (const call of runCalls) {
      expect(call.maxIterations).toBe(1);
      expect(typeof call.prompt).toBe("string");
      expect(call).not.toHaveProperty("promptFile");
      expect(call).not.toHaveProperty("promptArgs");
      expect(call.hooks).toEqual({
        sandbox: {
          onSandboxReady: [{ command: "opencode auth import --standalone '/tmp/auth-export.json'" }],
        },
      });
    }

    // Verify model passed verbatim (no options.variant)
    expect(opencodeCalls[0]?.model).toBe("opencode-go/deepseek-v4.1-flash#high");
    expect(opencodeCalls[1]?.model).toBe("opencode-go/qwen3.8-flash#xhigh");
    expect(opencodeCalls[2]?.model).toBe("opencode-go/qwen3.8-flash#xhigh");
    for (const oc of opencodeCalls) {
      expect(oc.options).not.toHaveProperty("variant");
    }
  });
});
