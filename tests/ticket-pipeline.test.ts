import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentEnv, createAgent, resolveXdgDataHomeMount } from "../src/sandbox.js";
import {
  DETERMINISTIC_GATE_LOG_FILENAME,
  buildFeedbackBlock,
  formatGateCommandFailure,
} from "../src/ticket-pipeline.js";
import { DEFAULT_VERIFIER_IDLE_TIMEOUT_SECONDS, ReviewSchema } from "../src/verifier.js";

describe("pipeline & verifier contracts", () => {
  it("buildFeedbackBlock omits feedback on Round 1 and enforces Minimal Diff Mode on Round 2+", () => {
    expect(buildFeedbackBlock(1, "some feedback")).toBe("");
    expect(buildFeedbackBlock(2, null)).toBe("");

    const block = buildFeedbackBlock(2, "1. Fix teardown");
    expect(block).toContain("Fix Round Rules (Round 2 — Minimal Diff Mode)");
    expect(block).toContain("1. Fix teardown");
  });

  it("formatGateCommandFailure persists full log and truncates oversized gate output to prevent E2BIG", () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "sandcastle-gate-log-"));
    try {
      const hugeStdout = "A".repeat(500) + "TAIL_MARKER_123";
      const formatted = formatGateCommandFailure("pnpm verify", hugeStdout, "ERR_END", tempDir, 100);
      expect(formatted).toContain("truncated to last 100 chars");
      expect(formatted).toContain("TAIL_MARKER_123");
      expect(formatted).toContain("ERR_END");
      expect(formatted).toContain(`.sandcastle/logs/${DETERMINISTIC_GATE_LOG_FILENAME}`);

      const persisted = readFileSync(
        path.join(tempDir, ".sandcastle", "logs", DETERMINISTIC_GATE_LOG_FILENAME),
        "utf8",
      );
      expect(persisted).toBe(`${hugeStdout}\nERR_END`);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("uses 1200s as default Verifier idle timeout and validates ReviewSchema", () => {
    expect(DEFAULT_VERIFIER_IDLE_TIMEOUT_SECONDS).toBe(1200);
    expect(
      ReviewSchema.parse({ approved: true, summary: "All checks passed", issues: [] }),
    ).toEqual({
      approved: true,
      summary: "All checks passed",
      issues: [],
    });
  });

  it("buildAgentEnv restricts shellOnly Builders while granting Verifiers web tools", () => {
    const shellEnv = JSON.parse(buildAgentEnv({ shellOnly: true }).OPENCODE_CONFIG_CONTENT!);
    expect(shellEnv.websearch).toEqual({ provider: "random" });
    expect(shellEnv.permission).toEqual({
      "*": "deny",
      shell: "allow",
      websearch: "allow",
      webfetch: "allow",
    });

    const verifierEnv = JSON.parse(buildAgentEnv({ shellOnly: false }).OPENCODE_CONFIG_CONTENT!);
    expect(verifierEnv.websearch).toEqual({ provider: "random" });
    expect(verifierEnv.permission).toEqual({ websearch: "allow", webfetch: "allow" });
  });

  it("createAgent passes ModelSpec with #<effort> verbatim to --model without emitting --variant", () => {
    const modelSpec = "opencode-go/deepseek-v4.1-flash#high";
    const agent = createAgent(modelSpec, { shellOnly: true });
    const { command } = agent.buildPrintCommand({
      prompt: "inspect",
      dangerouslySkipPermissions: true,
    });

    expect(command).toMatch(/--model\s+['"]?opencode-go\/deepseek-v4\.1-flash#high['"]?/);
    expect(command).not.toContain("--variant");
  });

  it("createAgent passes headless isolation flags --auto --standalone --archived", () => {
    const agent = createAgent("opencode-go/deepseek-v4.1-flash#high");
    const { command } = agent.buildPrintCommand({
      prompt: "inspect",
      dangerouslySkipPermissions: true,
    });

    for (const flag of ["--auto", "--standalone", "--archived"]) {
      expect(command).toMatch(new RegExp(`(?:^|\\s)['"]?${flag}['"]?(?:\\s|$)`));
    }
  });
});

describe("ticket #16 sandbox environment", () => {
  it("disables websearch and webfetch for Verifier sessions when allowWeb is false", () => {
    const denied = JSON.parse(
      buildAgentEnv({ shellOnly: false, allowWeb: false }).OPENCODE_CONFIG_CONTENT!,
    );
    expect(denied.websearch).toBeUndefined();
    expect(denied.permission).toEqual({ websearch: "deny", webfetch: "deny" });

    const allowed = JSON.parse(
      buildAgentEnv({ shellOnly: false, allowWeb: true }).OPENCODE_CONFIG_CONTENT!,
    );
    expect(allowed.websearch).toEqual({ provider: "random" });
    expect(allowed.permission).toEqual({ websearch: "allow", webfetch: "allow" });

    const shellOnly = JSON.parse(
      buildAgentEnv({ shellOnly: true, allowWeb: false }).OPENCODE_CONFIG_CONTENT!,
    );
    expect(shellOnly.websearch).toBeUndefined();
    expect(shellOnly.permission).toEqual({ "*": "deny", shell: "allow" });

    const shellOnlyWeb = JSON.parse(
      buildAgentEnv({ shellOnly: true, allowWeb: true }).OPENCODE_CONFIG_CONTENT!,
    );
    expect(shellOnlyWeb.websearch).toEqual({ provider: "random" });
    expect(shellOnlyWeb.permission).toEqual({
      "*": "deny",
      shell: "allow",
      websearch: "allow",
      webfetch: "allow",
    });
  });

  it("emits the exact permission matrix for every shellOnly x allowWeb x disableSubagents combination", () => {
    const matrix = [
      {
        shellOnly: false,
        allowWeb: true,
        disableSubagents: false,
        websearch: { provider: "random" },
        permission: { websearch: "allow", webfetch: "allow" },
      },
      {
        shellOnly: false,
        allowWeb: false,
        disableSubagents: false,
        websearch: undefined,
        permission: { websearch: "deny", webfetch: "deny" },
      },
      {
        shellOnly: false,
        allowWeb: true,
        disableSubagents: true,
        websearch: { provider: "random" },
        permission: { websearch: "allow", webfetch: "allow", task: "deny" },
      },
      {
        shellOnly: false,
        allowWeb: false,
        disableSubagents: true,
        websearch: undefined,
        permission: { websearch: "deny", webfetch: "deny", task: "deny" },
      },
      {
        shellOnly: true,
        allowWeb: true,
        disableSubagents: false,
        websearch: { provider: "random" },
        permission: {
          "*": "deny",
          shell: "allow",
          websearch: "allow",
          webfetch: "allow",
        },
      },
      {
        shellOnly: true,
        allowWeb: false,
        disableSubagents: false,
        websearch: undefined,
        permission: { "*": "deny", shell: "allow" },
      },
      {
        shellOnly: true,
        allowWeb: true,
        disableSubagents: true,
        websearch: { provider: "random" },
        permission: {
          "*": "deny",
          shell: "allow",
          websearch: "allow",
          webfetch: "allow",
          task: "deny",
        },
      },
      {
        shellOnly: true,
        allowWeb: false,
        disableSubagents: true,
        websearch: undefined,
        permission: { "*": "deny", shell: "allow", task: "deny" },
      },
    ] as const;

    const seen = new Set<string>();
    for (const row of matrix) {
      seen.add(`${row.shellOnly}-${row.allowWeb}-${row.disableSubagents}`);
      const parsed = JSON.parse(
        buildAgentEnv({
          shellOnly: row.shellOnly,
          allowWeb: row.allowWeb,
          disableSubagents: row.disableSubagents,
        }).OPENCODE_CONFIG_CONTENT!,
      );
      expect(parsed.websearch).toEqual(row.websearch);
      expect(parsed.permission).toEqual(row.permission);
    }
    expect(seen.size).toBe(8);
  });

  it("forwards XDG_DATA_HOME into agent env and sandbox mounts only when set", async () => {
    const original = process.env.XDG_DATA_HOME;
    const tempDir = mkdtempSync(path.join(tmpdir(), "sandcastle-xdg-"));
    try {
      delete process.env.XDG_DATA_HOME;
      const unsetEnv = buildAgentEnv();
      expect(unsetEnv).not.toHaveProperty("XDG_DATA_HOME");
      expect(unsetEnv).not.toHaveProperty("XDG_CACHE_HOME");
      expect(unsetEnv).not.toHaveProperty("npm_config_store_dir");
      expect(unsetEnv).not.toHaveProperty("npm_config_cache");
      expect(resolveXdgDataHomeMount()).toBeNull();

      process.env.XDG_DATA_HOME = "";
      const emptyEnv = buildAgentEnv();
      expect(emptyEnv).not.toHaveProperty("XDG_DATA_HOME");
      expect(emptyEnv).not.toHaveProperty("XDG_CACHE_HOME");
      expect(emptyEnv).not.toHaveProperty("npm_config_store_dir");
      expect(emptyEnv).not.toHaveProperty("npm_config_cache");
      expect(resolveXdgDataHomeMount()).toBeNull();

      const xdgPath = path.join(tempDir, "nested", "xdg");
      process.env.XDG_DATA_HOME = xdgPath;
      const withXdg = buildAgentEnv();
      expect(withXdg.XDG_DATA_HOME).toBe(xdgPath);
      expect(withXdg.XDG_CACHE_HOME).toBe(path.join(xdgPath, "cache"));
      expect(withXdg.npm_config_store_dir).toBe(path.join(xdgPath, "pnpm-store"));
      expect(withXdg.npm_config_cache).toBe(path.join(xdgPath, "npm-cache"));

      const mount = resolveXdgDataHomeMount();
      expect(mount).toEqual({ hostPath: xdgPath, sandboxPath: xdgPath });
      expect(existsSync(xdgPath)).toBe(true);
    } finally {
      if (original === undefined) {
        delete process.env.XDG_DATA_HOME;
      } else {
        process.env.XDG_DATA_HOME = original;
      }
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
