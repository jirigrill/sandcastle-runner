import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAgent: vi.fn((...args: unknown[]) => {
    void args;
    return {};
  }),
  run: vi.fn((...args: unknown[]) => {
    void args;
    return Promise.resolve({
    output: {
      signals: {
        multiSubsystem: false,
        greenfield: false,
        externalApiOrAuth: false,
        schemaOrMigration: false,
        concurrencyOrTimers: false,
        ambiguousAcceptanceCriteria: false,
      },
      confidence: "high",
    },
    });
  }),
}));

vi.mock("../src/sandbox.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/sandbox.js")>();
  return {
    ...actual,
    createAgent: (...args: unknown[]) => mocks.createAgent(...args),
    createSandbox: () => ({}),
    createSandboxHooks: () => undefined,
  };
});

vi.mock("@ai-hero/sandcastle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ai-hero/sandcastle")>();
  return {
    ...actual,
    run: (...args: unknown[]) => mocks.run(...args),
  };
});

import { createOpenCodeTriageAdapter } from "../src/triage.js";

describe("triage agent permission hardening", () => {
  it("runs System 1 triage in read-only mode with subagents disabled", async () => {
    const adapter = createOpenCodeTriageAdapter({
      model: "opencode-go/claude-haiku-5-5",
      cwd: "/tmp/repo",
      allowWeb: false,
    });

    const result = await adapter.preFlight({ issueTitle: "Title", issueBody: "Body" });
    expect(result).toMatchObject({ confidence: "high" });
    expect(mocks.createAgent).toHaveBeenCalledWith(
      "opencode-go/claude-haiku-5-5",
      expect.objectContaining({ readOnly: true, disableSubagents: true }),
    );
  });

  it("runs post-flight triage in read-only mode", async () => {
    mocks.createAgent.mockClear();
    const adapter = createOpenCodeTriageAdapter({
      model: "opencode-go/claude-haiku-5-5",
      cwd: "/tmp/repo",
      allowWeb: false,
    });

    await adapter.postFlight({
      issueTitle: "Title",
      issueBody: "Body",
      diff: "diff --git a/x b/x",
    });
    expect(mocks.createAgent).toHaveBeenCalledWith(
      "opencode-go/claude-haiku-5-5",
      expect.objectContaining({ readOnly: true, disableSubagents: true }),
    );
  });
});
