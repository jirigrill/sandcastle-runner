import { describe, expect, it } from "vitest";
import {
  buildAgentEnv,
  buildPermissionMatrix,
  buildSandboxHooksConfig,
  buildSandboxMounts,
  createSandboxHooks,
} from "../src/sandbox.js";

describe("orchestrator permissions", () => {
  it("grants task, shell, and web tools while denying edit for the Orchestrator", () => {
    expect(buildPermissionMatrix({ orchestrator: true, allowWeb: true })).toEqual({
      edit: "deny",
      task: "allow",
      shell: "allow",
      websearch: "allow",
      webfetch: "allow",
    });

    const env = JSON.parse(
      buildAgentEnv({ orchestrator: true, allowWeb: true }).OPENCODE_CONFIG_CONTENT!,
    );
    expect(env.websearch).toEqual({ provider: "random" });
    expect(env.permission).toEqual({
      edit: "deny",
      task: "allow",
      shell: "allow",
      websearch: "allow",
      webfetch: "allow",
    });
  });

  it("denies web access on the Orchestrator when allowWeb is false", () => {
    expect(buildPermissionMatrix({ orchestrator: true, allowWeb: false })).toEqual({
      edit: "deny",
      task: "allow",
      shell: "allow",
      websearch: "deny",
      webfetch: "deny",
    });
    const env = JSON.parse(
      buildAgentEnv({ orchestrator: true, allowWeb: false }).OPENCODE_CONFIG_CONTENT!,
    );
    expect(env.websearch).toBeUndefined();
    expect(env.permission).toMatchObject({
      edit: "deny",
      task: "allow",
      shell: "allow",
      websearch: "deny",
      webfetch: "deny",
    });
  });

  it("keeps orchestrator permissions even when shellOnly is also set", () => {
    expect(buildPermissionMatrix({ orchestrator: true, shellOnly: true, allowWeb: true })).toEqual({
      edit: "deny",
      task: "allow",
      shell: "allow",
      websearch: "allow",
      webfetch: "allow",
    });
  });
});

describe("subagent Seatbelt injection", () => {
  it("mounts the materialized subagents directory read-only into Seatbelt", () => {
    const subagentsDir = "/tmp/sandcastle-subagent-defs-xyz";
    const mounts = buildSandboxMounts({
      skillsDir: "/skills",
      subagentsDir,
      fileExists: () => true,
    });
    expect(mounts).toContainEqual({
      hostPath: subagentsDir,
      sandboxPath: subagentsDir,
      readonly: true,
    });
  });

  it("copies subagent definitions into $HOME/.config/opencode/agents via onSandboxReady", () => {
    const subagentsDir = "/tmp/sandcastle-subagent defs-xyz";
    const config = buildSandboxHooksConfig({ subagentsDir });
    const quote = String.fromCharCode(39);

    expect(config?.sandbox.onSandboxReady).toHaveLength(1);
    const command = config!.sandbox.onSandboxReady[0]!.command;
    expect(command).toContain("mkdir -p \"$HOME/.config/opencode/agents\"");
    expect(command).toContain("cp");
    expect(command).toContain(`${quote}${subagentsDir}${quote}/*.md`);
    expect(command).toContain("\"$HOME/.config/opencode/agents/\"");

    const hooks = createSandboxHooks({
      subagentsDir,
      authExportPath: null,
      opencodeAuthExists: false,
    });
    expect(hooks?.sandbox.onSandboxReady[0]?.command).toContain("$HOME/.config/opencode/agents");
  });

  it("combines auth hooks with the subagent copy hook without weakening either", () => {
    const quote = String.fromCharCode(39);
    const config = buildSandboxHooksConfig({
      authExportPath: "/tmp/auth-export.json",
      opencodeAuthPath: "/home/me/.local/share/opencode/auth.json",
      authFileExists: true,
      subagentsDir: "/tmp/agents",
    });
    expect(config?.sandbox.onSandboxReady.map((hook) => hook.command)).toEqual([
      `opencode auth import --standalone ${quote}/tmp/auth-export.json${quote}`,
      `mkdir -p "$HOME/.config/opencode/agents" && cp ${quote}/tmp/agents${quote}/*.md "$HOME/.config/opencode/agents/"`,
    ]);

    const fileCopy = buildSandboxHooksConfig({
      opencodeAuthPath: "/home/me/.local/share/opencode/auth.json",
      authFileExists: true,
      subagentsDir: "/tmp/agents",
    });
    expect(fileCopy?.sandbox.onSandboxReady).toHaveLength(2);
    expect(fileCopy?.sandbox.onSandboxReady[0]?.command).toContain("auth.json");
  });
});
describe("read-only Verifier permissions", () => {
  it("denies edit and task while preserving allowWeb-aware web tools", () => {
    const web = JSON.parse(
      buildAgentEnv({ readOnly: true, allowWeb: true }).OPENCODE_CONFIG_CONTENT!,
    );
    expect(web.permission).toEqual({
      edit: "deny",
      task: "deny",
      websearch: "allow",
      webfetch: "allow",
    });

    const noWeb = JSON.parse(
      buildAgentEnv({ readOnly: true, allowWeb: false }).OPENCODE_CONFIG_CONTENT!,
    );
    expect(noWeb.permission).toEqual({
      edit: "deny",
      task: "deny",
      websearch: "deny",
      webfetch: "deny",
    });
  });
});
