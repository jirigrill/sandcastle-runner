import { describe, expect, it } from "vitest";
import { isTransientAgentError, withTransientRetry } from "../src/retry.js";

describe("transient agent retry", () => {
  it("recognizes ECONNRESET and transport socket errors as transient", () => {
    expect(
      isTransientAgentError(
        new Error(
          "opencode exited with code 1:\nTransport: ECONNRESET: The socket connection was closed unexpectedly.",
        ),
      ),
    ).toBe(true);
    expect(isTransientAgentError(new Error("HTTP 503 Service Unavailable"))).toBe(true);
    expect(isTransientAgentError(new Error("SyntaxError: unexpected token"))).toBe(false);
  });

  it("retries transient errors with configured backoff and returns on recovery", async () => {
    let calls = 0;
    const sleeps: number[] = [];

    const result = await withTransientRetry(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw new Error("Transport: ECONNRESET: The socket connection was closed unexpectedly");
        }
        return "ok";
      },
      {
        label: "ticket #23",
        backoffMs: [10, 20, 30],
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );

    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(sleeps).toEqual([10, 20]);
  });

  it("does not retry non-transient errors", async () => {
    let calls = 0;
    await expect(
      withTransientRetry(
        async () => {
          calls += 1;
          throw new Error("fatal logic error");
        },
        {
          label: "ticket #23",
          backoffMs: [10, 20],
          sleep: async () => {},
        },
      ),
    ).rejects.toThrow("fatal logic error");
    expect(calls).toBe(1);
  });
});
