import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatClosesFooter,
  loadSpec,
  loadSpecFile,
  loadSpecFromGitHub,
  parseSpecFile,
  topoSortTickets,
  type ExecFn,
  type TicketNode,
} from "../src/spec.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sandcastle-spec-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeTicket(number: number, blockedBy: readonly number[] = []): TicketNode {
  return {
    number,
    title: `Ticket ${number}`,
    body: `Body for #${number}`,
    url: "",
    state: "OPEN",
    blockedBy,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("topoSortTickets", () => {
  it("sorts tickets respecting blockedBy and breaks ties by ascending ticket number", () => {
    const tickets = [
      makeTicket(10, [3]),
      makeTicket(5, []),
      makeTicket(3, []),
      makeTicket(4, [3]),
      makeTicket(2, [5]),
    ];

    const sorted = topoSortTickets(tickets);
    expect(sorted.map((t) => t.number)).toEqual([3, 4, 5, 2, 10]);
  });

  it("ignores external blockers not present in the spec", () => {
    const tickets = [makeTicket(2, [999]), makeTicket(1, [2])];
    expect(topoSortTickets(tickets).map((t) => t.number)).toEqual([2, 1]);
  });

  it("rejects self-cycles, 2-cycles, and multi-node cycles clearly", () => {
    expect(() => topoSortTickets([makeTicket(7, [7])])).toThrow(/cycle|cyclic/i);
    expect(() =>
      topoSortTickets([makeTicket(1, [2]), makeTicket(2, [1])]),
    ).toThrow(/#1.*#2|#2.*#1/);
    expect(() =>
      topoSortTickets([makeTicket(1, []), makeTicket(2, [3]), makeTicket(3, [4]), makeTicket(4, [2])]),
    ).toThrow(/cycle|cyclic/i);
  });

  it("rejects duplicate ticket numbers", () => {
    expect(() => topoSortTickets([makeTicket(1), makeTicket(1)])).toThrow(/duplicate/i);
  });

  it("satisfies DAG topological invariants for arbitrary random DAGs (PBT)", () => {
    const dagArb = fc
      .uniqueArray(fc.integer({ min: 1, max: 500 }), { minLength: 1, maxLength: 15 })
      .chain((nums) =>
        fc.tuple(
          fc.constant(nums),
          fc.array(
            fc.tuple(
              fc.integer({ min: 0, max: nums.length - 1 }),
              fc.integer({ min: 0, max: nums.length - 1 }),
            ),
            { maxLength: 25 },
          ),
          fc.shuffledSubarray(nums, { minLength: nums.length, maxLength: nums.length }),
        ),
      );

    fc.assert(
      fc.property(dagArb, ([order, rawEdges, shuffled]) => {
        // Direct edges strictly forward along `order` to guarantee acyclicity
        const blockers = new Map<number, Set<number>>(order.map((n) => [n, new Set<number>()]));
        for (const [a, b] of rawEdges) {
          if (a === b) continue;
          const lo = Math.min(a, b);
          const hi = Math.max(a, b);
          blockers.get(order[hi]!)!.add(order[lo]!);
        }

        const input = shuffled.map((n) => makeTicket(n, [...blockers.get(n)!]));
        const sorted = topoSortTickets(input);

        expect(sorted).toHaveLength(input.length);
        const indexByNum = new Map(sorted.map((t, idx) => [t.number, idx]));
        for (const t of sorted) {
          for (const dep of t.blockedBy) {
            expect(indexByNum.get(dep)!).toBeLessThan(indexByNum.get(t.number)!);
          }
        }
        // Determinism: re-running on reversed input yields identical order
        const sortedRev = topoSortTickets([...input].reverse());
        expect(sortedRev.map((t) => t.number)).toEqual(sorted.map((t) => t.number));
      }),
      { numRuns: 100 },
    );
  });

  it("rejects arbitrary graphs containing a cycle (PBT)", () => {
    const cyclicArb = fc.uniqueArray(fc.integer({ min: 1, max: 200 }), {
      minLength: 2,
      maxLength: 8,
    });

    fc.assert(
      fc.property(cyclicArb, (nums) => {
        const tickets = nums.map((n, i) =>
          makeTicket(n, [nums[(i + 1) % nums.length]!]),
        );
        expect(() => topoSortTickets(tickets)).toThrow(/cycle|cyclic/i);
      }),
      { numRuns: 50 },
    );
  });
});

describe("offline spec file loading", () => {
  it("parses multi-ticket offline spec JSON and topo-sorts tickets", () => {
    const raw = JSON.stringify({
      specNumber: 30,
      specTitle: "Thin v2",
      specBody: "Spec body",
      tickets: [
        { number: 32, title: "Pipeline", body: "P", blockedBy: [31] },
        { number: 31, title: "Core", body: "C" },
      ],
    });

    const ctx = parseSpecFile(raw, "spec.json");
    expect(ctx.repoSlug).toBe("local/offline");
    expect(ctx.isStandalone).toBe(false);
    expect(ctx.tickets.map((t) => t.number)).toEqual([31, 32]);
  });

  it("normalizes empty tickets array into a standalone SpecContext", () => {
    const dir = makeTempDir();
    const specPath = path.join(dir, "standalone.json");
    writeFileSync(
      specPath,
      JSON.stringify({
        specNumber: 9,
        specTitle: "Standalone task",
        specBody: "Do the thing",
      }),
    );

    const ctx = loadSpecFile(specPath);
    expect(ctx.isStandalone).toBe(true);
    expect(ctx.tickets).toHaveLength(1);
    expect(ctx.tickets[0]?.number).toBe(9);
  });

  it("rejects missing file, invalid JSON, unknown blockers, duplicates, and cycles", () => {
    expect(() => loadSpecFile("/nonexistent/spec.json")).toThrow(/Spec file not found/);
    expect(() => parseSpecFile("{bad", "bad.json")).toThrow(/Invalid JSON/);
    expect(() =>
      parseSpecFile(
        JSON.stringify({ specNumber: 1, specTitle: "  ", specBody: "" }),
        "blank.json",
      ),
    ).toThrow(/specTitle/);
    expect(() =>
      parseSpecFile(
        JSON.stringify({
          specNumber: 1,
          specTitle: "Dup",
          specBody: "",
          tickets: [
            { number: 2, title: "A", body: "" },
            { number: 2, title: "B", body: "" },
          ],
        }),
      ),
    ).toThrow(/duplicate/i);
    expect(() =>
      parseSpecFile(
        JSON.stringify({
          specNumber: 1,
          specTitle: "Bad dep",
          specBody: "",
          tickets: [{ number: 2, title: "A", body: "", blockedBy: [99] }],
        }),
      ),
    ).toThrow(/unknown ticket #99/);
    expect(() =>
      parseSpecFile(
        JSON.stringify({
          specNumber: 1,
          specTitle: "Cycle",
          specBody: "",
          tickets: [
            { number: 2, title: "A", body: "", blockedBy: [3] },
            { number: 3, title: "B", body: "", blockedBy: [2] },
          ],
        }),
      ),
    ).toThrow(/cycle|cyclic/i);
  });
});

describe("GitHub Spec loading via injected exec seam", () => {
  it("loads multi-ticket Spec with blockedBy and sorts topologically without real gh", async () => {
    const exec: ExecFn = vi.fn(async (_cmd, args) => {
      if (args[0] === "repo") return "owner/repo";
      if (args[0] === "api") return "32\n31\n";
      if (args[0] === "issue" && args[2] === "30") {
        return JSON.stringify({
          number: 30,
          title: "Spec 30",
          body: "Parent",
          url: "https://github.com/owner/repo/issues/30",
          state: "OPEN",
        });
      }
      if (args[0] === "issue" && args[2] === "31") {
        return JSON.stringify({
          number: 31,
          title: "Foundation",
          body: "T31",
          url: "https://github.com/owner/repo/issues/31",
          state: "OPEN",
          blockedBy: { nodes: [] },
        });
      }
      if (args[0] === "issue" && args[2] === "32") {
        return JSON.stringify({
          number: 32,
          title: "Pipeline",
          body: "T32",
          url: "https://github.com/owner/repo/issues/32",
          state: "OPEN",
          blockedBy: { nodes: [{ number: 31 }] },
        });
      }
      throw new Error(`Unexpected gh args: ${args.join(" ")}`);
    });

    const ctx = await loadSpecFromGitHub("/tmp/repo", 30, exec);
    expect(ctx.repoSlug).toBe("owner/repo");
    expect(ctx.isStandalone).toBe(false);
    expect(ctx.tickets.map((t) => t.number)).toEqual([31, 32]);
  });

  it("falls back to standalone when GitHub Spec has no sub-issues", async () => {
    const exec: ExecFn = vi.fn(async (_cmd, args) => {
      if (args[0] === "repo") return "owner/repo";
      if (args[0] === "api") return "";
      return JSON.stringify({
        number: 7,
        title: "Solo issue",
        body: "Fix bug",
        url: "https://github.com/owner/repo/issues/7",
        state: "OPEN",
      });
    });

    const ctx = await loadSpecFromGitHub("/tmp/repo", 7, exec);
    expect(ctx.isStandalone).toBe(true);
    expect(ctx.tickets).toHaveLength(1);
    expect(ctx.tickets[0]?.number).toBe(7);
  });

  it("makes zero gh calls when loadSpec is given a specFile", async () => {
    const dir = makeTempDir();
    const specPath = path.join(dir, "offline.json");
    writeFileSync(
      specPath,
      JSON.stringify({ specNumber: 42, specTitle: "Offline", specBody: "Body" }),
    );
    const exec: ExecFn = vi.fn(async () => {
      throw new Error("gh must not be called");
    });

    const ctx = await loadSpec(dir, 42, specPath, exec);
    expect(ctx.specNumber).toBe(42);
    expect(exec).not.toHaveBeenCalled();
  });
});

describe("formatClosesFooter", () => {
  it("formats Closes lines for complete, standalone, and partial specs", () => {
    expect(formatClosesFooter(30, [32, 31], true)).toBe("Closes #30\nCloses #31\nCloses #32");
    expect(formatClosesFooter(7, [7], true)).toBe("Closes #7");
    expect(formatClosesFooter(30, [31], false)).toBe("Closes #31");
  });
});
