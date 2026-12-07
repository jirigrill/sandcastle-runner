import type { TicketNode } from "./github.js";

/**
 * Executes a DAG of tickets with bounded concurrency.
 * A ticket becomes eligible as soon as every ticket in `blockedBy` is completed.
 * One failing ticket does not cancel already-running sibling pipelines,
 * but throws an aggregated error once all in-flight work settles.
 */
export async function runDagScheduler(
  tickets: readonly TicketNode[],
  concurrency: number,
  worker: (ticket: TicketNode) => Promise<void>,
  alreadyCompleted: ReadonlySet<number> = new Set(),
): Promise<void> {
  const completed = new Set<number>([
    ...tickets.filter((t) => t.state === "CLOSED").map((t) => t.number),
    ...alreadyCompleted,
  ]);
  const failed = new Map<number, Error>();
  const active = new Map<number, Promise<void>>();

  while (true) {
    const remaining = tickets.filter(
      (t) => !completed.has(t.number) && !active.has(t.number) && !failed.has(t.number),
    );

    const ready = remaining.filter((t) =>
      t.blockedBy.every((blocker) => completed.has(blocker)),
    );

    for (const ticket of ready) {
      if (active.size >= concurrency) {
        break;
      }
      const task = worker(ticket)
        .then(() => {
          completed.add(ticket.number);
        })
        .catch((err: unknown) => {
          const error = err instanceof Error ? err : new Error(String(err));
          failed.set(ticket.number, error);
          console.error(`[ticket #${ticket.number}] FAILED:`, error.message);
        })
        .finally(() => {
          active.delete(ticket.number);
        });
      active.set(ticket.number, task);
    }

    if (active.size === 0) {
      if (failed.size > 0) {
        const details = [...failed.entries()]
          .map(([num, err]) => `#${num}: ${err.message}`)
          .join("\n\n");
        throw new Error(`One or more tickets failed:\n${details}`);
      }
      if (remaining.length > 0) {
        throw new Error(
          `Deadlock: remaining tickets (${remaining.map((t) => `#${t.number}`).join(", ")}) are blocked by unclosed dependencies.`,
        );
      }
      return;
    }

    await Promise.race(active.values());
  }
}
