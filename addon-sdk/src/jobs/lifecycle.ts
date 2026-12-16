import type { JobLeases, SubjectRef } from "./leases";

export type JobLifecycle = "accepting" | "draining" | "stopped";

type Slot =
  | { status: "starting"; cancel(): Promise<void> }
  | { status: "running"; interrupt(): void; force(): void; completion: Promise<unknown> };

type Lifecycle =
  | { status: "accepting" }
  | { status: "draining"; done: Promise<void>; finish(): void }
  | { status: "stopped"; done: Promise<void> };

const MAX_FINALIZATION_MS = 1_000;

export function jobLifecycle(maxJobs: number, waitMs: number) {
  const slots = new Map<string, Slot>();
  let lifecycle: Lifecycle = { status: "accepting" };

  function reserve(id: string, cancel: () => Promise<void>) {
    if (lifecycle.status !== "accepting") return "shutting-down";
    if (slots.has(id)) return "already-running";
    if (slots.size >= maxJobs) return "too-many-jobs";
    slots.set(id, { status: "starting", cancel });
    return "reserved";
  }

  function release(id: string) {
    slots.delete(id);
    if (!slots.size && lifecycle.status === "draining") lifecycle.finish();
  }

  function shutdown() {
    if (lifecycle.status !== "accepting") return lifecycle.done;
    let resolve!: () => void;
    const done = new Promise<void>((complete) => {
      resolve = complete;
    });
    let grace: ReturnType<typeof setTimeout> | undefined;
    const deadline = setTimeout(() => {
      for (const slot of slots.values()) if (slot.status === "running") slot.force();
      finish();
    }, waitMs);
    function finish() {
      if (lifecycle.status !== "draining") return;
      clearTimeout(deadline);
      clearTimeout(grace);
      slots.clear();
      lifecycle = { status: "stopped", done };
      resolve();
    }
    function interrupt() {
      const pending = [];
      for (const slot of slots.values()) {
        if (slot.status === "starting") pending.push(slot.cancel());
        else {
          slot.interrupt();
          pending.push(slot.completion);
        }
      }
      void Promise.allSettled(pending).then(finish);
    }
    lifecycle = { status: "draining", done, finish };
    const graceMs = waitMs - Math.min(MAX_FINALIZATION_MS, Math.ceil(waitMs / 3));
    if (!slots.size) finish();
    else if (graceMs) grace = setTimeout(interrupt, graceMs);
    else interrupt();
    return done;
  }

  return {
    get state(): JobLifecycle {
      return lifecycle.status;
    },
    accepting: () => lifecycle.status === "accepting",
    reserve,
    release,
    shutdown,
    running(id: string, slot: Extract<Slot, { status: "running" }>) {
      slots.set(id, slot);
    },
  };
}

export function renewLease(
  store: JobLeases,
  subject: SubjectRef,
  owner: string,
  intervalMs: number,
) {
  let phase: "waiting" | "renewing" = "waiting";
  const timer = setInterval(() => {
    if (phase === "renewing") return;
    phase = "renewing";
    void store
      .leaseRenew(subject, owner)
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
