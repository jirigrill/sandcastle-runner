import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { loadSpecFile } from "../src/spec-file.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "sandcastle-spec-file-"));
  tempDirs.push(dir);
  return dir;
}

function writeSpecFile(dir: string, name: string, content: unknown): string {
  const filePath = path.join(dir, name);
  writeFileSync(filePath, typeof content === "string" ? content : JSON.stringify(content));
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("loadSpecFile", () => {
  it("loads a multi-ticket offline spec into the same SpecContext shape with defaults", () => {
    const dir = makeTempDir();
    const filePath = writeSpecFile(dir, "spec.json", {
      specNumber: 42,
      specTitle: "Offline Spec",
      specBody: "Spec body",
      tickets: [
        { number: 12, title: "Second", body: "second body", blockedBy: [11] },
        { number: 11, title: "First", body: "" },
      ],
    });

    const ctx = loadSpecFile(filePath);

    expect(ctx).toEqual({
      repoSlug: "local/offline",
      specNumber: 42,
      specTitle: "Offline Spec",
      specBody: "Spec body",
      specUrl: "",
      isStandalone: false,
      tickets: [
        {
          number: 11,
          title: "First",
          body: "",
          url: "",
          state: "OPEN",
          blockedBy: [],
        },
        {
          number: 12,
          title: "Second",
          body: "second body",
          url: "",
          state: "OPEN",
          blockedBy: [11],
        },
      ],
    });
  });

  it("preserves explicit optional fields on the spec and tickets", () => {
    const dir = makeTempDir();
    const filePath = writeSpecFile(dir, "spec.json", {
      specNumber: 7,
      specTitle: "Explicit Spec",
      specBody: "Body",
      repoSlug: "example/repo",
      specUrl: "https://example.test/issues/7",
      tickets: [
        {
          number: 3,
          title: "Done",
          body: "done body",
          state: "CLOSED",
          url: "https://example.test/issues/3",
          blockedBy: [],
        },
      ],
    });

    const ctx = loadSpecFile(filePath);

    expect(ctx.repoSlug).toBe("example/repo");
    expect(ctx.specUrl).toBe("https://example.test/issues/7");
    expect(ctx.tickets).toEqual([
      {
        number: 3,
        title: "Done",
        body: "done body",
        state: "CLOSED",
        url: "https://example.test/issues/3",
        blockedBy: [],
      },
    ]);
  });

  it("treats omitted or empty tickets as a standalone spec with one synthetic ticket", () => {
    const dir = makeTempDir();
    const omitted = loadSpecFile(
      writeSpecFile(dir, "omitted.json", {
        specNumber: 9,
        specTitle: "Solo",
        specBody: "Solo body",
      }),
    );
    const empty = loadSpecFile(
      writeSpecFile(dir, "empty.json", {
        specNumber: 9,
        specTitle: "Solo",
        specBody: "Solo body",
        tickets: [],
      }),
    );

    for (const ctx of [omitted, empty]) {
      expect(ctx.isStandalone).toBe(true);
      expect(ctx.tickets).toEqual([
        {
          number: 9,
          title: "Solo",
          body: "Solo body",
          url: "",
          state: "OPEN",
          blockedBy: [],
        },
      ]);
    }
  });

  it("rejects duplicate ticket numbers", () => {
    const dir = makeTempDir();
    const filePath = writeSpecFile(dir, "dupes.json", {
      specNumber: 1,
      specTitle: "Dupe",
      specBody: "",
      tickets: [
        { number: 2, title: "A", body: "" },
        { number: 2, title: "B", body: "" },
      ],
    });

    expect(() => loadSpecFile(filePath)).toThrow(/duplicate ticket number/i);
  });

  it("rejects blockedBy references to tickets missing from the spec", () => {
    const dir = makeTempDir();
    const filePath = writeSpecFile(dir, "unknown-blocker.json", {
      specNumber: 1,
      specTitle: "Unknown blocker",
      specBody: "",
      tickets: [{ number: 2, title: "A", body: "", blockedBy: [99] }],
    });

    expect(() => loadSpecFile(filePath)).toThrow(/blockedBy[\s\S]*#99/i);
  });

  it("reports missing, malformed JSON, and schema-invalid spec files clearly", () => {
    const dir = makeTempDir();
    const missing = path.join(dir, "missing.json");
    expect(() => loadSpecFile(missing)).toThrow(/Spec file not found/);

    const malformed = writeSpecFile(dir, "malformed.json", "{ not json");
    expect(() => loadSpecFile(malformed)).toThrow(/Invalid JSON in spec file/);

    const badSpec = writeSpecFile(dir, "bad-spec.json", {
      specNumber: 0,
      specTitle: "",
      specBody: 123,
      tickets: [{ number: 1, title: "A", body: "", state: "MAYBE" }],
    });
    expect(() => loadSpecFile(badSpec)).toThrow(/Invalid spec file/);
  });

  it("PBT: yields sorted tickets for arbitrary valid offline specs", () => {
    const dir = makeTempDir();
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.uniqueArray(fc.integer({ min: 1, max: 1000 }), { minLength: 0, maxLength: 8 }),
        (specNumber, ticketNumbers) => {
          const filePath = writeSpecFile(dir, "pbt.json", {
            specNumber,
            specTitle: `Spec ${specNumber}`,
            specBody: "body",
            tickets: ticketNumbers.map((number) => ({
              number,
              title: `Ticket ${number}`,
              body: "",
            })),
          });
          const ctx = loadSpecFile(filePath);
          const numbers = ctx.tickets.map((t) => t.number);
          expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
          expect(ctx.isStandalone).toBe(ticketNumbers.length === 0);
        },
      ),
      { numRuns: 25 },
    );
  });
});
