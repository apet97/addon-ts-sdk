import { brandClass } from "../shared/brand";
import { jobLeases, type SubjectRef } from "./leases";
import type { Storage } from "./subjects";

export type JobLifecycle = "accepting" | "draining" | "stopped";

type Slot =
  | { status: "starting"; settled: Promise<void> }
  | { status: "running"; interrupt(): void; force(): void; completion: Promise<unknown> };

type Lifecycle =
  | { status: "accepting" }
  | { status: "draining"; done: Promise<void> }
  | { status: "stopped"; done: Promise<void> };

/** Shutdown timed out during admission. Wait for settled before closing caller-owned storage. */
export class JobAdmissionTimeoutError extends Error {
  static {
    brandClass(this, "JobAdmissionTimeoutError");
  }

  override readonly name = "JobAdmissionTimeoutError";
  constructor(readonly settled: Promise<void>) {
    super("A job admission was still using storage at the shutdown deadline.");
  }
}

const MAX_FINALIZATION_MS = 1_000;

export function jobLifecycle(maxJobs: number, waitMs: number) {
  const slots = new Map<string, Slot>();
  const lookups = new Set<Promise<unknown>>();
  /** The jobs that only wait. Each lends its place to another job. */
  const idle = new Set<string>();
  const scheduled = new Set<string>();
  /**
   * So many places may the schedules take. They go on when a place is free, but a person whose start is refused has to
   * try again, so the schedules of many workspaces leave the other places free.
   */
  const scheduledJobs = Math.max(1, Math.floor(maxJobs / 2));
  let queue: (() => void)[] = [];
  let lifecycle: Lifecycle = { status: "accepting" };

  const busy = (ids: ReadonlySet<string>) => [...ids].filter((id) => !idle.has(id)).length;
  const full = (bySchedule: boolean) =>
    slots.size - idle.size >= maxJobs || (bySchedule && busy(scheduled) >= scheduledJobs);

  function wake() {
    const waiting = queue;
    queue = [];
    for (const go of waiting) go();
  }

  function reserve(id: string, settled: Promise<void>, bySchedule = false) {
    if (lifecycle.status !== "accepting") return "shutting-down";
    if (slots.has(id)) return "already-running";
    if (full(bySchedule)) return "too-many-jobs";
    slots.set(id, { status: "starting", settled });
    if (bySchedule) scheduled.add(id);
    return "reserved";
  }

  function release(id: string) {
    slots.delete(id);
    idle.delete(id);
    scheduled.delete(id);
    wake();
  }

  /** Lend the job's place to other jobs until `wait` ends. The job goes on when a place is free again. */
  async function pause(id: string, wait: Promise<void>) {
    idle.add(id);
    wake();
    try {
      await wait;
      while (idle.has(id) && lifecycle.status !== "stopped" && full(scheduled.has(id)))
        await new Promise<void>((go) => queue.push(go));
    } finally {
      idle.delete(id);
    }
  }

  function trackLookup<T>(task: Promise<T>) {
    lookups.add(task);
    const clear = () => lookups.delete(task);
    void task.then(clear, clear);
    return task;
  }

  function shutdown() {
    if (lifecycle.status !== "accepting") return lifecycle.done;
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const done = new Promise<void>((complete, fail) => {
      resolve = complete;
      reject = fail;
    });
    lifecycle = { status: "draining", done };
    const admissions = [...lookups];
    const running = [];
    for (const slot of slots.values()) {
      if (slot.status === "starting") admissions.push(slot.settled);
      else running.push(slot.completion);
    }
    let admitting = admissions.length > 0;
    const settled = Promise.allSettled(admissions).then(() => {
      admitting = false;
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
      idle.clear();
      scheduled.clear();
      lifecycle = { status: "stopped", done };
      wake();
      if (admitting) reject(new JobAdmissionTimeoutError(settled));
      else resolve();
    }
    function interrupt() {
      for (const slot of slots.values()) if (slot.status === "running") slot.interrupt();
    }
    if (!admitting && !running.length) finish();
    else {
      void Promise.allSettled([settled, ...running]).then(finish);
      const graceMs = waitMs - Math.min(MAX_FINALIZATION_MS, Math.ceil(waitMs / 3));
      if (graceMs) grace = setTimeout(interrupt, graceMs);
      else interrupt();
    }
    return done;
  }

  return {
    get state(): JobLifecycle {
      return lifecycle.status;
    },
    accepting: () => lifecycle.status === "accepting",
    reserve,
    trackLookup,
    release,
    pause,
    shutdown,
    running(id: string, slot: Extract<Slot, { status: "running" }>) {
      slots.set(id, slot);
    },
  };
}

export function renewLease(
  { db, now }: Pick<Storage, "db" | "now">,
  subject: SubjectRef,
  owner: string,
  intervalMs: number,
  leaseMs: number,
) {
  let phase: "waiting" | "renewing" | "stopped" = "waiting";
  const { leaseRenew } = jobLeases(db, now, leaseMs, () => phase !== "stopped");
  const timer = setInterval(() => {
    if (phase !== "waiting") return;
    phase = "renewing";
    void leaseRenew(subject, owner)
      .then((result) => {
        if (!result.ok) stop();
      })
      .catch(() => {})
      .finally(() => {
        if (phase !== "stopped") phase = "waiting";
      });
  }, intervalMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  function stop() {
    phase = "stopped";
    clearInterval(timer);
  }
  return stop;
}
