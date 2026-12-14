import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildSpecContext,
  formatClosesFooter,
  type SpecIssue,
  type TicketNode,
} from "../src/github.js";

function makeSpec(number: number, state: "OPEN" | "CLOSED" = "OPEN"): SpecIssue {
  return {
    number,
    title: `Spec #${number}`,
    body: `Body for #${number}`,
    url: `https://github.com/example/repo/issues/${number}`,
    state,
  };
}

function makeSubIssue(number: number, blockedBy: readonly number[] = []): TicketNode {
  return {
    number,
    title: `Sub-issue #${number}`,
    body: `Sub body #${number}`,
    url: `https://github.com/example/repo/issues/${number}`,
    state: "OPEN",
    blockedBy,
  };
}

describe("buildSpecContext", () => {
  it("wraps a standalone issue (0 sub-issues) as a single unblocked ticket", () => {
    const spec = makeSpec(30, "OPEN");
    const ctx = buildSpecContext("example/repo", spec, []);

    expect(ctx.isStandalone).toBe(true);
    expect(ctx.tickets).toEqual([
      {
        number: 30,
        title: "Spec #30",
        body: "Body for #30",
        url: "https://github.com/example/repo/issues/30",
        state: "OPEN",
        blockedBy: [],
      },
    ]);
  });

  it("preserves sub-issues sorted by number and marks isStandalone=false", () => {
    const spec = makeSpec(10);
    const ctx = buildSpecContext("example/repo", spec, [makeSubIssue(14), makeSubIssue(11, [14])]);

    expect(ctx.isStandalone).toBe(false);
    expect(ctx.tickets.map((t) => t.number)).toEqual([11, 14]);
  });

  it("PBT: always produces at least one ticket sorted ascending by issue number", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.constantFrom<"OPEN" | "CLOSED">("OPEN", "CLOSED"),
        fc.uniqueArray(fc.integer({ min: 1001, max: 2000 }), { minLength: 0, maxLength: 10 }),
        (specNum, state, subNums) => {
          const ctx = buildSpecContext(
            "example/repo",
            makeSpec(specNum, state),
            subNums.map((n) => makeSubIssue(n)),
          );
          expect(ctx.tickets.length).toBeGreaterThanOrEqual(1);
          expect(ctx.isStandalone).toBe(subNums.length === 0);
          const numbers = ctx.tickets.map((t) => t.number);
          expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
          if (subNums.length === 0) {
            expect(ctx.tickets[0]?.number).toBe(specNum);
            expect(ctx.tickets[0]?.state).toBe(state);
            expect(ctx.tickets[0]?.blockedBy).toEqual([]);
          }
        },
      ),
    );
  });
});

describe("formatClosesFooter", () => {
  it("deduplicates Closes line when a standalone issue completes", () => {
    expect(formatClosesFooter(30, [30], true)).toBe("Closes #30");
  });

  it("lists spec first followed by sorted sub-issues when spec is complete", () => {
    expect(formatClosesFooter(10, [13, 11, 12], true)).toBe(
      "Closes #10\nCloses #11\nCloses #12\nCloses #13",
    );
  });

  it("omits spec when spec is incomplete", () => {
    expect(formatClosesFooter(10, [12, 11], false)).toBe("Closes #11\nCloses #12");
  });

  it("PBT: never emits duplicate Closes lines", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50 }),
        fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 0, maxLength: 15 }),
        fc.boolean(),
        (specNumber, completed, specComplete) => {
          const footer = formatClosesFooter(specNumber, completed, specComplete);
          const lines = footer.length === 0 ? [] : footer.split("\n");
          expect(new Set(lines).size).toBe(lines.length);
          if (specComplete) {
            expect(lines[0]).toBe(`Closes #${specNumber}`);
          }
        },
      ),
    );
  });
});
