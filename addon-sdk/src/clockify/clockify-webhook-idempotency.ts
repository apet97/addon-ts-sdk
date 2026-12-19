import { addon } from "../generated/behavior-policy";

export type ClockifyLeaseClaimState = "acquired" | "in_progress" | "completed";

export interface ClockifyIdempotencyLeaseStore {
  claim(key: string, owner: string, leaseMs: number): Promise<boolean>;
  claimState?(
    key: string,
    owner: string,
    leaseMs: number,
  ): ClockifyLeaseClaimState | Promise<ClockifyLeaseClaimState>;
  complete(key: string, owner: string, completedTtlMs?: number): Promise<boolean>;
  release(key: string, owner: string): Promise<boolean>;
}

interface Lease {
  readonly key: string;
  heapIndex: number;
  readonly owner: string;
  readonly expiresAt: number;
  readonly completed: boolean;
}

function assertDuration(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${field} must be a positive safe integer.`);
}

function deadline(now: number, duration: number): number {
  const result = now + duration;
  if (!Number.isFinite(result) || !(result > now))
    throw new Error("Lease deadline must advance past the current time.");
  return result;
}

class LeaseExpirations {
  private readonly heap: Lease[] = [];

  first(): Lease | undefined {
    return this.heap[0];
  }

  add(lease: Lease): void {
    if (!Number.isFinite(lease.expiresAt)) return;
    lease.heapIndex = this.heap.length;
    this.heap.push(lease);
    this.moveUp(lease);
  }

  remove(lease: Lease): void {
    const index = lease.heapIndex;
    if (index < 0) return;
    lease.heapIndex = -1;
    const last = this.heap.pop()!;
    if (last === lease) return;
    this.place(index, last);
    if (last.expiresAt < lease.expiresAt) {
      this.moveUp(last);
      return;
    }
    let parent = index;
    while (2 * parent + 1 < this.heap.length) {
      let child = 2 * parent + 1;
      const right = this.heap.at(child + 1);
      if (right && right.expiresAt < this.heap[child].expiresAt) child++;
      if (last.expiresAt <= this.heap[child].expiresAt) break;
      this.place(parent, this.heap[child]);
      parent = child;
    }
    this.place(parent, last);
  }

  private moveUp(lease: Lease): void {
    let index = lease.heapIndex;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.heap[parent].expiresAt <= lease.expiresAt) break;
      this.place(index, this.heap[parent]);
      index = parent;
    }
    this.place(index, lease);
  }

  private place(index: number, lease: Lease): void {
    this.heap[index] = lease;
    lease.heapIndex = index;
  }
}

export interface ClockifyIdempotencyLeaseStoreOptions {
  readonly maxCompletedEntries?: number;
  readonly completedTtlMs?: number;
}

export class InMemoryClockifyIdempotencyLeaseStore implements ClockifyIdempotencyLeaseStore {
  private readonly leases = new Map<string, Lease>();
  private readonly expirations = new LeaseExpirations();
  private readonly completedOrder = new Set<string>();
  private readonly now: () => number;
  private readonly options: ClockifyIdempotencyLeaseStoreOptions;

  constructor(now: () => number = Date.now, options: ClockifyIdempotencyLeaseStoreOptions = {}) {
    if (
      options.maxCompletedEntries !== undefined &&
      (!Number.isSafeInteger(options.maxCompletedEntries) || options.maxCompletedEntries < 0)
    ) {
      throw new Error("maxCompletedEntries must be a nonnegative safe integer.");
    }
    if (options.completedTtlMs !== undefined)
      assertDuration(options.completedTtlMs, "completedTtlMs");
    this.now = now;
    this.options = { ...options };
  }

  size(): number {
    this.pruneExpired(this.now());
    return this.leases.size;
  }

  private remove(lease: Lease): void {
    this.expirations.remove(lease);
    this.leases.delete(lease.key);
    this.completedOrder.delete(lease.key);
  }

  private pruneExpired(now: number): void {
    let first = this.expirations.first();
    while (first && first.expiresAt <= now) {
      this.remove(first);
      first = this.expirations.first();
    }
  }

  async claim(key: string, owner: string, leaseMs: number): Promise<boolean> {
    return this.claimState(key, owner, leaseMs) === "acquired";
  }

  claimState(key: string, owner: string, leaseMs: number): ClockifyLeaseClaimState {
    if (key.trim() === "" || owner.trim() === "")
      throw new Error("Lease key and owner must not be empty.");
    assertDuration(leaseMs, "leaseMs");
    const now = this.now();
    this.pruneExpired(now);
    const current = this.leases.get(key);
    if (current) return current.completed ? "completed" : "in_progress";
    const lease = {
      key,
      owner,
      expiresAt: deadline(now, leaseMs),
      completed: false,
      heapIndex: -1,
    };
    this.leases.set(key, lease);
    this.expirations.add(lease);
    return "acquired";
  }

  async complete(
    key: string,
    owner: string,
    completedTtlMs = this.options.completedTtlMs,
  ): Promise<boolean> {
    if (completedTtlMs !== undefined) assertDuration(completedTtlMs, "completedTtlMs");
    const now = this.now();
    this.pruneExpired(now);
    const current = this.leases.get(key);
    if (!current || current.completed || current.owner !== owner) return false;
    const expiresAt = completedTtlMs === undefined ? Infinity : deadline(now, completedTtlMs);
    this.remove(current);
    const completed = { ...current, expiresAt, completed: true };
    this.leases.set(key, completed);
    this.expirations.add(completed);
    const { maxCompletedEntries } = this.options;
    if (maxCompletedEntries !== undefined) {
      this.completedOrder.add(key);
      if (this.completedOrder.size > maxCompletedEntries) {
        const oldest = this.completedOrder.values().next().value!;
        this.remove(this.leases.get(oldest)!);
      }
    }
    return true;
  }

  async release(key: string, owner: string): Promise<boolean> {
    this.pruneExpired(this.now());
    const current = this.leases.get(key);
    if (!current || current.completed || current.owner !== owner) return false;
    this.remove(current);
    return true;
  }
}

export interface ClockifyIdempotentWebhookOptions {
  readonly key: string;
  readonly owner?: string;
  readonly leaseMs: number;
  readonly completedTtlMs?: number;
  readonly distinguishInProgress?: boolean;
}

export type ClockifyIdempotentWebhookResult<T> =
  | { readonly status: "duplicate"; readonly duplicateReason?: "in_progress" | "completed" }
  | { readonly status: "completed"; readonly value: T; readonly released?: boolean };

function isRetryableResponse(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    typeof value.status === "number" &&
    (value.status === 429 || value.status >= 500)
  );
}

export async function runClockifyIdempotentWebhook<T>(
  store: ClockifyIdempotencyLeaseStore,
  options: ClockifyIdempotentWebhookOptions,
  work: () => Promise<T>,
): Promise<ClockifyIdempotentWebhookResult<T>> {
  const {
    key,
    owner = crypto.randomUUID(),
    leaseMs,
    completedTtlMs,
    distinguishInProgress,
  } = options;
  assertDuration(leaseMs, "leaseMs");
  if (completedTtlMs !== undefined) assertDuration(completedTtlMs, "completedTtlMs");
  if (distinguishInProgress && store.claimState) {
    const state = await store.claimState(key, owner, leaseMs);
    if (state !== "acquired") return { status: "duplicate", duplicateReason: state };
  } else if (!(await store.claim(key, owner, leaseMs))) {
    return { status: "duplicate" };
  }
  let releaseAttempted = false;
  try {
    const value = await work();
    if ((addon.releaseOnRetry as boolean) && isRetryableResponse(value)) {
      releaseAttempted = true;
      return { status: "completed", value, released: await store.release(key, owner) };
    }
    const completed =
      completedTtlMs === undefined
        ? await store.complete(key, owner)
        : await store.complete(key, owner, completedTtlMs);
    if (!completed) {
      throw new Error("Clockify webhook lease ownership was lost before completion.");
    }
    return { status: "completed", value };
  } catch (error) {
    if (!releaseAttempted) {
      try {
        await store.release(key, owner);
      } catch {
        throw error;
      }
    }
    throw error;
  }
}
