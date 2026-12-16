import type { JobLeases } from "./leases";

export type JobLifecycle = "accepting" | "draining" | "stopped";

type Slot =
  | { status: "starting"; owner: string }
  | { status: "running"; interrupt(): void; completion: Promise<unknown> };

export function jobLifecycle(
  maxJobs: number,
  waitMs: number,
  cancelStart: (id: string, owner: string) => Promise<void>,
) {
  const slots = new Map<string, Slot>();
  let lifecycle: JobLifecycle = "accepting";
  let drained: () => void = () => {};

  function reserve(id: string, owner: string) {
    if (lifecycle !== "accepting") return "shutting-down";
    if (slots.has(id)) return "already-running";
    if (slots.size >= maxJobs) return "too-many-jobs";
    slots.set(id, { status: "starting", owner });
    return "reserved";
  }

  function release(id: string) {
    slots.delete(id);
    if (!slots.size) drained();
  }

  async function shutdown() {
    if (lifecycle !== "accepting") return;
    lifecycle = "draining";
    try {
      if (slots.size && waitMs) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, waitMs);
          drained = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      const remaining = [];
      for (const [id, slot] of slots) {
        if (slot.status === "running") {
          slot.interrupt();
          remaining.push(slot.completion);
        } else {
          remaining.push(cancelStart(id, slot.owner));
        }
      }
      await Promise.allSettled(remaining);
    } finally {
      slots.clear();
      lifecycle = "stopped";
    }
  }

  return {
    get state(): JobLifecycle {
      return lifecycle;
    },
    accepting: () => lifecycle === "accepting",
    reserve,
    release,
    shutdown,
    running(id: string, interrupt: () => void, completion: Promise<unknown>) {
      slots.set(id, { status: "running", interrupt, completion });
    },
  };
}

export function renewLease(store: JobLeases, subjectId: string, owner: string, intervalMs: number) {
  let phase: "waiting" | "renewing" = "waiting";
  const timer = setInterval(() => {
    if (phase === "renewing") return;
    phase = "renewing";
    void store
      .leaseRenew(subjectId, owner)
      .then((result) => {
        if (!result.ok) clearInterval(timer);
      })
      .catch(() => {})
      .finally(() => {
        phase = "waiting";
      });
  }, intervalMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}
