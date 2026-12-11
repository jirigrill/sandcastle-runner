import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AsyncMutex, findOrphanedRepoProcessPids, shellQuote } from "../src/shell.js";

describe("shell utilities", () => {
  it("shellQuote wraps arbitrary strings in POSIX-safe single quotes", () => {
    fc.assert(
      fc.property(fc.string(), (input) => {
        const quoted = shellQuote(input);
        expect(quoted.startsWith("'")).toBe(true);
        expect(quoted.endsWith("'")).toBe(true);
        // Unescaping '\'' inside outer quotes must recover the original string verbatim
        const inner = quoted.slice(1, -1).replaceAll("'\\''", "'");
        expect(inner).toBe(input);
      }),
    );
  });

  it("findOrphanedRepoProcessPids matches only worktree children and repo vite preview", () => {
    const psSample = [
      "  1 /sbin/launchd",
      "100 node /tmp/repo/.sandcastle/worktrees/t16/node_modules/vite/bin/vite.js preview --port 4173",
      "101 node /tmp/repo/node_modules/.bin/vite preview --port 4173",
      "102 node /tmp/other-repo/.sandcastle/worktrees/t1/server.js",
      "103 node /tmp/repo/scripts/dev.js",
      "104 node /tmp/repo/.sandcastle/worktrees/t17/worker.js",
    ].join("\n");

    expect(findOrphanedRepoProcessPids(psSample, "/tmp/repo", new Set([104]))).toEqual([100, 101]);
  });

  it("AsyncMutex serializes overlapping async critical sections in FIFO order", async () => {
    const mutex = new AsyncMutex();
    const events: string[] = [];

    await Promise.all([
      mutex.run(async () => {
        events.push("start-1");
        await new Promise((resolve) => setTimeout(resolve, 10));
        events.push("end-1");
      }),
      mutex.run(async () => {
        events.push("start-2");
        events.push("end-2");
      }),
    ]);

    expect(events).toEqual(["start-1", "end-1", "start-2", "end-2"]);
  });
});
