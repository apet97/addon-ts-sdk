import { expect, it } from "vitest";
import {
  createClockifyStores,
  sql,
  type SqlDatabase,
  WebhookLeaseExpiredError,
} from "../src/stores/schema";

const publications = [
  ["check", 1, "lost", [["C", 0, 21, 21]]],
  ["replace", 2, "lost", [["C", 0, 21, 21]]],
  ["publish", 2, "again", [["A", 1, 19, 19]]],
  ["expire-dirty", 2, "lost", [["A", 1, 19, 19]]],
  ["expire-clean", 2, "lost", []],
] as const;

async function delayedPublication(
  db: SqlDatabase,
  [phase, step, outcome, expected]: (typeof publications)[number],
) {
  let time = 0;
  const options = { now: () => time };
  const peer = createClockifyStores(db, options).reconcileLeases;
  const lease = { workspaceId: "W", addonId: "A", key: phase, owner: "A", leaseMs: 10 };
  expect(await peer.startReconcile(lease)).toBe("acquired");
  expect(await peer.startReconcile({ ...lease, owner: "B" })).toBe("dirty");
  time = 9;
  let updates = 0;
  const slow = createClockifyStores(
    {
      ...db,
      async run(query) {
        if (!query.sql.startsWith("UPDATE") || ++updates !== step) return db.run(query);
        const rows = phase === "replace" ? undefined : await db.run(query);
        time = 11;
        if (phase !== "expire-clean") {
          expect(await peer.startReconcile({ ...lease, owner: "C" })).toBe(
            phase === "check" || phase === "replace" ? "acquired" : "dirty",
          );
        }
        if (phase.startsWith("expire")) time = 19;
        return rows ?? db.run(query);
      },
    },
    options,
  );
  const result = await slow.reconcileLeases.finishReconcile(lease);
  expect(result).toBe(outcome);
  expect(updates).toBe(step);
  const rows = await db.run(
    sql(
      "SELECT owner, dirty, expires_at, confirmed_until FROM clockify_installation_webhook_leases WHERE lease_key = ?",
      [phase],
    ),
  );
  expect(
    rows.map((row) => [
      row.owner,
      Number(row.dirty),
      Number(row.expires_at),
      Number(row.confirmed_until),
    ]),
  ).toEqual(expected);
  if (phase === "publish") {
    expect(await peer.finishReconcile(lease)).toBe("again");
    expect(await peer.finishReconcile(lease)).toBe("idle");
  }
}

const base = { workspaceId: "W", addonId: "A", leaseMs: 10, owner: "A" };
const sides = ["before", "after"] as const;
const finishes = sides.flatMap((side) =>
  [false, true].flatMap((finalPass) =>
    [false, true].flatMap((dirty) =>
      (dirty && !finalPass ? ["DELETE", "SELECT", "UPDATE"] : ["DELETE"]).map((stage) => ({
        side,
        finalPass,
        dirty,
        stage,
      })),
    ),
  ),
);

function stallClock(side: (typeof sides)[number]) {
  let time = 0;
  return {
    options: { now: () => time },
    advance(ms: number) {
      time += ms;
    },
    async stall<T>(run: () => Promise<T>) {
      if (side === "before") time += 2;
      const result = await run();
      if (side === "after") time += 2;
      return result;
    },
  };
}

async function stalledFinish(
  db: SqlDatabase,
  { side, finalPass, dirty, stage }: (typeof finishes)[number],
) {
  const clock = stallClock(side);
  const { reconcileLeases } = createClockifyStores(db, clock.options);
  const lease = { ...base, key: "finish" };
  const next = { ...lease, owner: "B" };
  const deadline = clock.options.now() + lease.leaseMs;
  expect(await reconcileLeases.startReconcile(lease)).toBe("acquired");
  if (dirty) expect(await reconcileLeases.startReconcile(next)).toBe("dirty");
  clock.advance(9);
  const slow = createClockifyStores(
    {
      ...db,
      run: (query) =>
        query.sql.startsWith(stage) ? clock.stall(() => db.run(query)) : db.run(query),
    },
    clock.options,
  );
  expect(await slow.reconcileLeases.finishReconcile(lease, finalPass)).toBe("lost");
  const rows = await db.run(
    sql("SELECT dirty, expires_at FROM clockify_installation_webhook_leases WHERE lease_key = ?", [
      lease.key,
    ]),
  );
  if (dirty && !finalPass) {
    expect([Number(rows[0].dirty), Number(rows[0].expires_at)]).toEqual([1, deadline]);
  } else expect(rows).toEqual([]);
  expect(await reconcileLeases.startReconcile(next)).toBe("acquired");
}

async function stalledReplacement(db: SqlDatabase, side: (typeof sides)[number]) {
  const clock = stallClock(side);
  const { reconcileLeases } = createClockifyStores(db, clock.options);
  const lease = { ...base, key: "replacement" };
  const dirty = () => reconcileLeases.startReconcile({ ...lease, owner: "B" });
  expect(await reconcileLeases.startReconcile(lease)).toBe("acquired");
  expect(await dirty()).toBe("dirty");
  clock.advance(9);
  const replace = async () => {
    clock.advance(2);
    if (side === "after") expect(await reconcileLeases.finishReconcile(lease, true)).toBe("lost");
    expect(await reconcileLeases.startReconcile(lease)).toBe("acquired");
    expect(await dirty()).toBe("dirty");
  };
  const racing = createClockifyStores(
    {
      ...db,
      async run(query) {
        if (!query.sql.startsWith("UPDATE")) return db.run(query);
        if (side === "before") await replace();
        const rows = await db.run(query);
        if (side === "after") await replace();
        return rows;
      },
    },
    clock.options,
  );
  expect(await racing.reconcileLeases.finishReconcile(lease)).toBe("lost");
  expect(await reconcileLeases.finishReconcile(lease)).toBe("again");
  expect(await reconcileLeases.finishReconcile(lease, true)).toBe("idle");
  expect(await reconcileLeases.finishReconcile(lease, true)).toBe("lost");
}

async function stalledOnce(db: SqlDatabase, side: (typeof sides)[number]) {
  const clock = stallClock(side);
  const stores = createClockifyStores(db, clock.options);
  const slow = createClockifyStores(
    { ...db, atomic: (queries) => clock.stall(() => db.atomic(queries)) },
    clock.options,
  );
  for (const select of [
    (s: typeof stores) => s.webhookLeases,
    (s: typeof stores) => s.reconcileLeases.once("W", "A"),
  ]) {
    expect(await select(stores).claimState("once", "A", 10)).toBe("acquired");
    clock.advance(9);
    await expect(select(slow).claimState("once", "B", 10)).rejects.toBeInstanceOf(
      WebhookLeaseExpiredError,
    );
    expect(await select(stores).claimState("once", "B", 10)).toBe("acquired");
    expect(await select(stores).complete("once", "B")).toBe(true);
    expect(await select(slow).claimState("once", "C", 10)).toBe("completed");
  }
}

export function stalledReconciliationTests(installed: () => Promise<SqlDatabase>) {
  for (const publication of publications)
    it(`preserves peer work when a reconciliation publication stalls at its ${publication[0]} step`, async () =>
      delayedPublication(await installed(), publication));
  for (const finish of finishes) {
    const { side, stage, finalPass, dirty } = finish;
    it(`loses a finishing reconciliation when time passes ${side} its ${stage} (final pass ${finalPass}, dirty ${dirty})`, async () =>
      stalledFinish(await installed(), finish));
  }
  for (const side of sides) {
    it(`loses a reconciliation that a peer replaces ${side} its UPDATE`, async () =>
      stalledReplacement(await installed(), side));
    it(`checks once deadlines when time passes ${side} the claim`, async () =>
      stalledOnce(await installed(), side));
  }
}
