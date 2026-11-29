import { describe, expect, it, vi } from "vitest";
import { InMemoryClockifyIdempotencyLeaseStore, runClockifyIdempotentWebhook } from "../src";

describe("webhook idempotency leases", () => {
  it("enforces lease ownership and permits reclaim after expiry", async () => {
    let now = 100;
    const store = new InMemoryClockifyIdempotencyLeaseStore(() => now);
    await expect(store.claim("key", "owner-a", 10)).resolves.toBe(true);
    await expect(store.claim("key", "owner-b", 10)).resolves.toBe(false);
    await expect(store.complete("key", "owner-b")).resolves.toBe(false);
    await expect(store.release("key", "owner-b")).resolves.toBe(false);
    now = 111;
    await expect(store.claim("key", "owner-b", 10)).resolves.toBe(true);
    await expect(store.complete("key", "owner-b")).resolves.toBe(true);
    await expect(store.claim("key", "owner-c", 10)).resolves.toBe(false);
  });

  it("releases failed work and completes successful work", async () => {
    const store = new InMemoryClockifyIdempotencyLeaseStore();
    await expect(
      runClockifyIdempotentWebhook(
        store,
        { key: "throws", owner: "one", leaseMs: 1000 },
        async () => {
          throw new Error("boom");
        },
      ),
    ).rejects.toThrow("boom");
    await expect(store.claim("throws", "two", 1000)).resolves.toBe(true);

    await expect(
      runClockifyIdempotentWebhook(
        store,
        { key: "server-error", owner: "one", leaseMs: 1000 },
        async () => ({ status: 503 }),
      ),
    ).resolves.toMatchObject({ status: "completed", value: { status: 503 } });
    await expect(store.claim("server-error", "two", 1000)).resolves.toBe(true);

    await expect(
      runClockifyIdempotentWebhook(store, { key: "ok", owner: "one", leaseMs: 1000 }, async () => ({
        status: 204,
      })),
    ).resolves.toMatchObject({ status: "completed", value: { status: 204 } });
    await expect(store.claim("ok", "two", 1000)).resolves.toBe(false);
  });

  it("returns duplicate without invoking work", async () => {
    const store = new InMemoryClockifyIdempotencyLeaseStore();
    await store.claim("key", "first", 1000);
    const result = await runClockifyIdempotentWebhook(
      store,
      { key: "key", owner: "second", leaseMs: 1000 },
      async () => ({ status: 200 }),
    );
    expect(result).toEqual({ status: "duplicate" });
  });

  it("releases and reports lost ownership when completion fails", async () => {
    const store = {
      claim: vi.fn(async () => true),
      complete: vi.fn(async () => false),
      release: vi.fn(async () => true),
    };

    await expect(
      runClockifyIdempotentWebhook(
        store,
        { key: "key", owner: "owner", leaseMs: 1000 },
        async () => ({ status: 204 }),
      ),
    ).rejects.toThrow(/ownership was lost/i);
    expect(store.release).toHaveBeenCalledExactlyOnceWith("key", "owner");
  });

  it("preserves the work error when releasing the lease also fails", async () => {
    const workError = new Error("work failed");
    const store = {
      claim: vi.fn(async () => true),
      complete: vi.fn(async () => true),
      release: vi.fn(async () => {
        throw new Error("release failed");
      }),
    };

    await expect(
      runClockifyIdempotentWebhook(
        store,
        { key: "key", owner: "owner", leaseMs: 1000 },
        async () => {
          throw workError;
        },
      ),
    ).rejects.toBe(workError);
    expect(store.release).toHaveBeenCalledExactlyOnceWith("key", "owner");
  });

  it("does not retry a release that rejects after a server-error response", async () => {
    const releaseError = new Error("release failed");
    const store = {
      claim: vi.fn(async () => true),
      complete: vi.fn(async () => true),
      release: vi.fn(async () => {
        throw releaseError;
      }),
    };

    await expect(
      runClockifyIdempotentWebhook(
        store,
        { key: "key", owner: "owner", leaseMs: 1000 },
        async () => ({ status: 503 }),
      ),
    ).rejects.toBe(releaseError);
    expect(store.release).toHaveBeenCalledExactlyOnceWith("key", "owner");
  });

  it("evicts the oldest completed entry once maxCompletedEntries is exceeded", async () => {
    const store = new InMemoryClockifyIdempotencyLeaseStore(Date.now, { maxCompletedEntries: 2 });
    for (const key of ["a", "b", "c"]) {
      await store.claim(key, "owner", 1000);
      await store.complete(key, "owner");
    }

    expect(store.size()).toBe(2);
    await expect(store.claim("a", "owner", 1000)).resolves.toBe(true);
    await expect(store.claim("b", "owner", 1000)).resolves.toBe(false);
    await expect(store.claim("c", "owner", 1000)).resolves.toBe(false);
  });

  it("lets a completed entry expire and become claimable again once completedTtlMs elapses", async () => {
    let now = 0;
    const store = new InMemoryClockifyIdempotencyLeaseStore(() => now, { completedTtlMs: 10 });
    await store.claim("key", "owner", 1000);
    await store.complete("key", "owner");

    now = 5;
    await expect(store.claim("key", "other-owner", 1000)).resolves.toBe(false);

    now = 11;
    await expect(store.claim("key", "other-owner", 1000)).resolves.toBe(true);
  });

  it("removes every expired lease before reporting its size", async () => {
    let now = 0;
    const store = new InMemoryClockifyIdempotencyLeaseStore(() => now, { completedTtlMs: 10 });
    await store.claim("completed", "owner", 10);
    await store.complete("completed", "owner");
    await store.claim("active", "owner", 10);

    now = 11;

    expect(store.size()).toBe(0);
  });

  it("removes an expired active lease when completion or release arrives late", async () => {
    let now = 0;
    const store = new InMemoryClockifyIdempotencyLeaseStore(() => now);
    await store.claim("complete", "owner", 10);
    await store.claim("release", "owner", 10);

    now = 11;

    await expect(store.complete("complete", "owner")).resolves.toBe(false);
    await expect(store.release("release", "owner")).resolves.toBe(false);
    expect(store.size()).toBe(0);
  });

  it("does not let an old FIFO position evict a newly completed lease for the same key", async () => {
    let now = 0;
    const store = new InMemoryClockifyIdempotencyLeaseStore(() => now, {
      completedTtlMs: 10,
      maxCompletedEntries: 2,
    });
    await store.claim("a", "owner", 10);
    await store.complete("a", "owner");
    now = 11;
    await store.claim("a", "new-owner", 10);
    await store.complete("a", "new-owner");
    await store.claim("b", "owner", 10);
    await store.complete("b", "owner");

    await expect(store.claim("a", "third-owner", 10)).resolves.toBe(false);
    await expect(store.claim("b", "other-owner", 10)).resolves.toBe(false);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid maxCompletedEntries %s",
    (maxCompletedEntries) => {
      expect(
        () => new InMemoryClockifyIdempotencyLeaseStore(Date.now, { maxCompletedEntries }),
      ).toThrow(/maxCompletedEntries/);
    },
  );

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid completedTtlMs %s",
    (completedTtlMs) => {
      expect(() => new InMemoryClockifyIdempotencyLeaseStore(Date.now, { completedTtlMs })).toThrow(
        /completedTtlMs/,
      );
    },
  );

  it("allows a zero completed-entry cap", async () => {
    const store = new InMemoryClockifyIdempotencyLeaseStore(Date.now, { maxCompletedEntries: 0 });
    await store.claim("key", "owner", 1000);
    await expect(store.complete("key", "owner")).resolves.toBe(true);
    expect(store.size()).toBe(0);
  });

  it("keeps a validated copy of its retention options", async () => {
    const options = { maxCompletedEntries: 1 };
    const store = new InMemoryClockifyIdempotencyLeaseStore(Date.now, options);
    options.maxCompletedEntries = 0;
    await store.claim("key", "owner", 1000);
    await store.complete("key", "owner");

    expect(store.size()).toBe(1);
  });

  it("reports the tracked key count via size()", async () => {
    const store = new InMemoryClockifyIdempotencyLeaseStore();
    expect(store.size()).toBe(0);
    await store.claim("key", "owner", 1000);
    expect(store.size()).toBe(1);
    await store.complete("key", "owner");
    expect(store.size()).toBe(1);
  });

  it("reports duplicate state on request while retaining legacy claim-only support", async () => {
    const store = new InMemoryClockifyIdempotencyLeaseStore(() => 0);
    const options = { key: "item", leaseMs: 1, distinguishInProgress: true };
    const work = vi.fn(async () => ({ status: 204 }));
    await store.claim("item", "first", 1);
    expect(await runClockifyIdempotentWebhook(store, options, work)).toEqual({
      status: "duplicate",
      duplicateReason: "in_progress",
    });
    await store.complete("item", "first");
    expect(await runClockifyIdempotentWebhook(store, options, work)).toEqual({
      status: "duplicate",
      duplicateReason: "completed",
    });
    const legacy = { claim: vi.fn(async () => false), complete: vi.fn(), release: vi.fn() };
    expect(await runClockifyIdempotentWebhook(legacy, options, work)).toEqual({
      status: "duplicate",
    });
    expect(work).not.toHaveBeenCalled();
  });

  it("snapshots completion TTL and uses a unique owner on each attempt", async () => {
    let now = 10;
    const store = new InMemoryClockifyIdempotencyLeaseStore(() => now);
    const claim = vi.spyOn(store, "claim");
    const options = { key: "item", leaseMs: 2, completedTtlMs: 4 };
    await runClockifyIdempotentWebhook(store, options, async () => {
      options.key = "other";
      options.completedTtlMs = 10;
      return { status: 200 };
    });
    now = 13;
    expect(store.claimState("item", "other", 1)).toBe("completed");
    now = 14;
    options.key = "item";
    expect(
      await runClockifyIdempotentWebhook(store, options, async () => ({ status: 503 })),
    ).toMatchObject({ released: true });
    expect(claim.mock.calls[0][1]).toBeTruthy();
    expect(claim.mock.calls[0][1]).not.toBe(claim.mock.calls[1][1]);
  });

  it.each([0.00001, 1.5, 0, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid duration %s before changing ownership",
    async (duration) => {
      const store = new InMemoryClockifyIdempotencyLeaseStore(() => 1700000000000);
      await expect(store.claim("item", "A", duration)).rejects.toThrow(/leaseMs/);
      expect(
        () => new InMemoryClockifyIdempotencyLeaseStore(Date.now, { completedTtlMs: duration }),
      ).toThrow(/completedTtlMs/);
      expect(await store.claim("item", "A", 1)).toBe(true);
      await expect(store.complete("item", "A", duration)).rejects.toThrow(/completedTtlMs/);
      expect(await store.claim("item", "B", 1)).toBe(false);
    },
  );

  it("holds one-millisecond active and completed leases until the next epoch millisecond", async () => {
    let now = 1700000000000;
    const store = new InMemoryClockifyIdempotencyLeaseStore(() => now, { completedTtlMs: 1 });
    expect(await store.claim("item", "A", 1)).toBe(true);
    expect(store.claimState("item", "B", 1)).toBe("in_progress");
    now++;
    expect(await store.claim("item", "B", 1)).toBe(true);
    expect(await store.complete("item", "B")).toBe(true);
    expect(store.claimState("item", "C", 1)).toBe("completed");
    now++;
    expect(await store.claim("item", "C", 1)).toBe(true);
  });

  it("rejects a deadline that fails to advance at the clock's precision", async () => {
    const store = new InMemoryClockifyIdempotencyLeaseStore(() => 2 ** 54);
    await expect(store.claim("item", "A", 1)).rejects.toThrow(/advance/);
    expect(await store.claim("item", "A", 16)).toBe(true);
    await expect(store.complete("item", "A", 1)).rejects.toThrow(/advance/);
    expect(await store.release("item", "A")).toBe(true);
  });

  it("expires mixed deadlines across arbitrary releases, completions and key reuse", async () => {
    let now = 0;
    const store = new InMemoryClockifyIdempotencyLeaseStore(() => now);
    const deadlines = new Map<string, number>();
    for (let i = 0; i < 89; i++) {
      const key = String(i);
      const ttl = ((i * 31) % 89) + 1;
      await store.claim(key, "owner", ttl);
      deadlines.set(key, ttl);
    }
    for (let i = 0; i < 89; i += 3) {
      const key = String(i);
      await store.release(key, "owner");
      await store.claim(key, "next", 90);
      await store.complete(key, "next", 90 - i);
      deadlines.set(key, 90 - i);
    }
    for (now = 1; now <= 90; now++) {
      expect(store.size()).toBe(
        [...deadlines.values()].filter((deadline) => deadline > now).length,
      );
    }
  });
});
