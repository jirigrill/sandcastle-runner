import { existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ failWrite: false }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: (
      file: Parameters<typeof actual.writeFileSync>[0],
      data: Parameters<typeof actual.writeFileSync>[1],
      options?: Parameters<typeof actual.writeFileSync>[2],
    ) => {
      if (mocks.failWrite) {
        throw new Error("ENOSPC: no space left on device");
      }
      return actual.writeFileSync(file, data, options);
    },
  };
});

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFileSync: vi.fn(() => JSON.stringify({ token: "secret" })),
  };
});

import { cleanupOpenCodeAuth, ensureExportedAuthPath } from "../src/sandbox.js";

function authTempDirs(): string[] {
  return readdirSync(tmpdir()).filter((entry) =>
    entry.startsWith("sandcastle-opencode-auth-"),
  );
}

afterEach(() => {
  mocks.failWrite = false;
  cleanupOpenCodeAuth();
});

describe("exported OpenCode auth temp-dir hygiene", () => {
  it("creates a 0700 dir with a 0600 auth file, registers signal cleanup, and cleans up on demand", () => {
    const sigintBefore = process.listenerCount("SIGINT");
    const sigtermBefore = process.listenerCount("SIGTERM");

    const authPath = ensureExportedAuthPath();
    expect(authPath).not.toBeNull();
    const dir = path.dirname(authPath!);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(authPath!).mode & 0o777).toBe(0o600);
    expect(process.listenerCount("SIGINT")).toBeGreaterThan(sigintBefore);
    expect(process.listenerCount("SIGTERM")).toBeGreaterThan(sigtermBefore);

    cleanupOpenCodeAuth();
    expect(existsSync(dir)).toBe(false);
  });

  it("removes the credential temp dir when writing the exported auth file fails", () => {
    const before = authTempDirs();
    mocks.failWrite = true;
    expect(() => ensureExportedAuthPath()).toThrow(/ENOSPC/);
    expect(authTempDirs()).toEqual(before);
  });
});
