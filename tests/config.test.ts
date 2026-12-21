import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_RUNNER_CONFIG,
  DEFAULT_VERIFY_COMMAND,
  ModelSpecSchema,
  SandcastleConfigFileSchema,
  VerifierModeSchema,
  expandHomePath,
  loadConfigFile,
} from "../src/config.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sandcastle-config-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("config defaults and path expansion", () => {
  it("exposes v2 defaults with backwards-compatible values", () => {
    expect(DEFAULT_VERIFY_COMMAND).toBe("pnpm verify");
    expect(DEFAULT_RUNNER_CONFIG).toEqual({
      baseBranch: "main",
      builderModel: "opencode-go/deepseek-v4.1-flash#high",
      verifierModel: "opencode-go/qwen3.8-flash#xhigh",
      verifierMode: "auto",
      verifyCommand: "pnpm verify",
      maxVerifyRounds: 3,
      maxGateRetries: 3,
      idleTimeoutSeconds: 1200,
      allowWeb: true,
      builderShellOnly: true,
      skillsDir: path.join(homedir(), ".agents/skills"),
    });
  });

  it("expands ~ and ~/ paths to the host home directory", () => {
    expect(expandHomePath("~")).toBe(homedir());
    expect(expandHomePath("~/.agents/skills")).toBe(path.join(homedir(), ".agents/skills"));
    expect(expandHomePath("/tmp/custom-skills")).toBe(path.resolve("/tmp/custom-skills"));
  });
});

describe("ModelSpecSchema", () => {
  const tokenArb = fc.stringMatching(/^[a-zA-Z0-9._-]{1,16}$/);

  it("accepts valid provider/model[#effort] specs (PBT)", () => {
    fc.assert(
      fc.property(
        tokenArb,
        fc.array(tokenArb, { minLength: 1, maxLength: 3 }),
        fc.option(tokenArb, { nil: undefined }),
        (provider, modelSegments, effort) => {
          const spec = `${provider}/${modelSegments.join("/")}${effort ? `#${effort}` : ""}`;
          expect(ModelSpecSchema.safeParse(spec).success).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("rejects malformed ModelSpec strings (PBT)", () => {
    const invalidArb = fc.oneof(
      tokenArb, // missing slash
      tokenArb.map((t) => `${t}/`), // trailing slash
      tokenArb.map((t) => `/${t}`), // leading slash
      fc.tuple(tokenArb, tokenArb).map(([a, b]) => `${a}/${b}#`), // empty effort
      fc.tuple(tokenArb, tokenArb, tokenArb).map(([a, b, c]) => `${a}/${b}#${c}#extra`), // double #
      fc.tuple(tokenArb, tokenArb).map(([a, b]) => `${a} /${b}`), // whitespace
    );
    fc.assert(
      fc.property(invalidArb, (bad) => {
        expect(ModelSpecSchema.safeParse(bad).success).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});

describe("VerifierModeSchema", () => {
  it("accepts auto, single, and parallel and rejects invalid modes (PBT)", () => {
    for (const valid of ["auto", "single", "parallel"] as const) {
      expect(VerifierModeSchema.safeParse(valid)).toEqual({ success: true, data: valid });
    }

    fc.assert(
      fc.property(
        fc.string().filter((s) => s !== "auto" && s !== "single" && s !== "parallel"),
        (invalid) => {
          expect(VerifierModeSchema.safeParse(invalid).success).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("SandcastleConfigFileSchema and loadConfigFile", () => {
  it("accepts all 11 v2 config keys and rejects unknown keys or invalid verifierMode", () => {
    const valid = SandcastleConfigFileSchema.safeParse({
      baseBranch: "develop",
      builderModel: "openai/gpt-5#medium",
      verifierModel: "anthropic/claude-4#high",
      verifierMode: "parallel",
      verifyCommand: "npm test",
      maxVerifyRounds: 2,
      maxGateRetries: 4,
      idleTimeoutSeconds: 600,
      allowWeb: false,
      builderShellOnly: false,
      skillsDir: "~/my-skills",
    });
    expect(valid.success).toBe(true);

    const invalidMode = SandcastleConfigFileSchema.safeParse({
      verifierMode: "dual",
    });
    expect(invalidMode.success).toBe(false);

    const unknownKey = SandcastleConfigFileSchema.safeParse({
      concurrency: 3,
    });
    expect(unknownKey.success).toBe(false);

    const blankVerify = SandcastleConfigFileSchema.safeParse({
      verifyCommand: "   ",
    });
    expect(blankVerify.success).toBe(false);
  });

  it("prefers repo sandcastle.config.json over runner default and supports explicit --config", () => {
    const repo = makeTempDir();
    const runnerLoaded = loadConfigFile(repo);
    expect(runnerLoaded.sourcePath).toMatch(/sandcastle\.config\.json$/);
    expect(runnerLoaded.config.verifierModel).toBe("opencode-go/qwen3.8-flash#xhigh");
    expect(runnerLoaded.config.verifierMode).toBe("auto");

    const repoCfgPath = path.join(repo, "sandcastle.config.json");
    writeFileSync(repoCfgPath, JSON.stringify({ baseBranch: "develop", maxGateRetries: 5 }));
    const repoLoaded = loadConfigFile(repo);
    expect(repoLoaded.sourcePath).toBe(repoCfgPath);
    expect(repoLoaded.config.baseBranch).toBe("develop");
    expect(repoLoaded.config.maxGateRetries).toBe(5);

    const explicitPath = path.join(repo, "custom.json");
    writeFileSync(explicitPath, JSON.stringify({ allowWeb: false }));
    const explicitLoaded = loadConfigFile(repo, explicitPath);
    expect(explicitLoaded.sourcePath).toBe(explicitPath);
    expect(explicitLoaded.config.allowWeb).toBe(false);
  });

  it("throws clear errors on missing explicit config, invalid JSON, or invalid schema", () => {
    const repo = makeTempDir();
    expect(() => loadConfigFile(repo, path.join(repo, "missing.json"))).toThrow(
      /Config file not found/,
    );

    const badJson = path.join(repo, "bad.json");
    writeFileSync(badJson, "{ not json");
    expect(() => loadConfigFile(repo, badJson)).toThrow(/Invalid JSON in config file/);

    const badSchema = path.join(repo, "bad-schema.json");
    writeFileSync(badSchema, JSON.stringify({ maxVerifyRounds: 0 }));
    expect(() => loadConfigFile(repo, badSchema)).toThrow(/Invalid config in/);
  });
});
