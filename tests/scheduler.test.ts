import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TicketNode } from "../src/github.js";
import { runDagScheduler } from "../src/scheduler.js";

function makeTicket(
  number: number,
  blockedBy: readonly number[] = [],
  state: "OPEN" | "CLOSED" = "OPEN",
): TicketNode {
  return {
    number,
    title: `Ticket #${number}`,
    body: "",
    url: `https://github.com/example/repo/issues/${number}`,
    state,
    blockedBy,
  };
}

/**
 * Generates acyclic ticket graphs where node i can only depend on nodes j < i,
 * guaranteeing non-trivial multi-edge DAGs with varying depths and fan-outs.
 */
const dagArb = fc
  .integer({ min: 1, max: 12 })
  .chain((count) =>
    fc.tuple(
      fc.constant(count),
      fc.array(
        fc.tuple(
          fc.integer({ min: 0, max: count - 1 }),
          fc.integer({ min: 0, max: count - 1 }),
        ),
        { minLength: 0, maxLength: count * 2 },
      ),
      fc.integer({ min: 1, max: 5 }),
    ),
  )
  .map(([count, rawEdges, concurrency]) => {
    const deps = Array.from({ length: count }, () => new Set<number>());
    for (const [a, b] of rawEdges) {
      if (a !== b) {
        const hi = Math.max(a, b);
        const lo = Math.min(a, b);
        deps[hi]!.add(lo + 1);
      }
    }
    const tickets = deps.map((set, idx) => makeTicket(idx + 1, [...set].sort((x, y) => x - y)));
    return { tickets, concurrency };
  });

describe("runDagScheduler", () => {
  it("preserves topological order, bounded concurrency, and single execution across random DAGs", async () => {
    await fc.assert(
      fc.asyncProperty(dagArb, async ({ tickets, concurrency }) => {
        const started = new Set<number>();
        const finished = new Set<number>();
        let inFlight = 0;
        let maxInFlight = 0;

        await runDagScheduler(tickets, concurrency, async (ticket) => {
          expect(started.has(ticket.number)).toBe(false);
          started.add(ticket.number);

          for (const blocker of ticket.blockedBy) {
            expect(finished.has(blocker)).toBe(true);
          }

          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await Promise.resolve();
          inFlight--;
          finished.add(ticket.number);
        });

        expect(maxInFlight).toBeLessThanOrEqual(concurrency);
        expect(finished.size).toBe(tickets.length);
      }),
      { numRuns: 50 },
    );
  });

  it("throws on deadlocked cycles", async () => {
    const tickets = [makeTicket(1, [2]), makeTicket(2, [1])];
    await expect(runDagScheduler(tickets, 2, async () => {})).rejects.toThrow(/Deadlock/);
  });

  it("lets healthy sibling tickets finish when one ticket fails", async () => {
    const tickets = [makeTicket(1), makeTicket(2), makeTicket(3, [1])];
    const completed: number[] = [];

    await expect(
      runDagScheduler(tickets, 2, async (ticket) => {
        if (ticket.number === 1) {
          throw new Error("boom");
        }
        await Promise.resolve();
        completed.push(ticket.number);
      }),
    ).rejects.toThrow(/#1: boom/);

    expect(completed).toEqual([2]);
  });
});
