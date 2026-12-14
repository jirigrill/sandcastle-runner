import { describe, expect, it } from "vitest";
import { buildAgentEnv, createAgent } from "../src/sandbox.js";
import { buildFeedbackBlock } from "../src/ticket-pipeline.js";
import { DEFAULT_VERIFIER_IDLE_TIMEOUT_SECONDS, ReviewSchema } from "../src/verifier.js";

describe("pipeline & verifier contracts", () => {
  it("buildFeedbackBlock omits feedback on Round 1 and enforces Minimal Diff Mode on Round 2+", () => {
    expect(buildFeedbackBlock(1, "some feedback")).toBe("");
    expect(buildFeedbackBlock(2, null)).toBe("");

    const block = buildFeedbackBlock(2, "1. Fix teardown");
    expect(block).toContain("Fix Round Rules (Round 2 — Minimal Diff Mode)");
    expect(block).toContain("1. Fix teardown");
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
    expect(shellEnv.permission).toEqual({ "*": "deny", shell: "allow" });

    const verifierEnv = JSON.parse(buildAgentEnv({ shellOnly: false }).OPENCODE_CONFIG_CONTENT!);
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
});
