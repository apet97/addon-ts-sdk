import { expect } from "vitest";
import {
  createClockifyStores,
  sql,
  type SqlDatabase,
  WebhookLeaseExpiredError,
} from "../src/stores/schema";

export async function reconcileStalls(db: SqlDatabase) {
  let time = 0;
  const options = { now: () => time };
  const stores = createClockifyStores(db, options);
  const { reconcileLeases } = stores;
  const base = { workspaceId: "W", addonId: "A", leaseMs: 10, owner: "A" };
  for (const side of ["before", "after"]) {
    const stall = async <T>(run: () => Promise<T>) => {
      if (side === "before") time += 2;
      const result = await run();
      if (side === "after") time += 2;
      return result;
    };
    for (const finalPass of [false, true]) {
      for (const dirty of [false, true]) {
        const stages = dirty && !finalPass ? ["DELETE", "SELECT", "UPDATE"] : ["DELETE"];
        for (const stage of stages) {
          const key = [side, finalPass, dirty, stage].join("-");
          const lease = { ...base, key };
          const next = { ...lease, owner: "B" };
          const deadline = time + lease.leaseMs;
          expect(await reconcileLeases.startReconcile(lease)).toBe("acquired");
          if (dirty) expect(await reconcileLeases.startReconcile(next)).toBe("dirty");
          time += 9;
          const slow = createClockifyStores(
            {
              ...db,
              run: (query) =>
                query.sql.startsWith(stage) ? stall(() => db.run(query)) : db.run(query),
            },
            options,
          );
          expect(await slow.reconcileLeases.finishReconcile(lease, finalPass), key).toBe("lost");
          const rows = await db.run(
            sql(
              "SELECT dirty, expires_at FROM clockify_installation_webhook_leases WHERE lease_key = ?",
              [key],
            ),
          );
          if (dirty && !finalPass && stage !== "UPDATE") {
            expect([Number(rows[0].dirty), Number(rows[0].expires_at)]).toEqual([1, deadline]);
          } else expect(rows).toEqual([]);
          expect(await reconcileLeases.startReconcile(next)).toBe("acquired");
        }
      }
    }
    const lease = { ...base, key: "replacement-" + side };
    const dirty = () => reconcileLeases.startReconcile({ ...lease, owner: "B" });
    expect(await reconcileLeases.startReconcile(lease)).toBe("acquired");
    expect(await dirty()).toBe("dirty");
    time += 9;
    const replace = async () => {
      time += 2;
      if (side === "after") expect(await reconcileLeases.finishReconcile(lease, true)).toBe("idle");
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
      options,
    );
    expect(await racing.reconcileLeases.finishReconcile(lease)).toBe("lost");
    expect(await reconcileLeases.finishReconcile(lease)).toBe("again");
    expect(await reconcileLeases.finishReconcile(lease, true)).toBe("idle");
    expect(await reconcileLeases.finishReconcile(lease, true)).toBe("lost");

    const slow = createClockifyStores(
      { ...db, atomic: (queries) => stall(() => db.atomic(queries)) },
      options,
    );
    for (const select of [
      (s: typeof stores) => s.webhookLeases,
      (s: typeof stores) => s.reconcileLeases.once("W", "A"),
    ]) {
      const key = "once-" + side;
      expect(await select(stores).claimState(key, "A", 10)).toBe("acquired");
      time += 9;
      await expect(select(slow).claimState(key, "B", 10)).rejects.toBeInstanceOf(
        WebhookLeaseExpiredError,
      );
      expect(await select(stores).claimState(key, "B", 10)).toBe("acquired");
      expect(await select(stores).complete(key, "B")).toBe(true);
      expect(await select(slow).claimState(key, "C", 10)).toBe("completed");
    }
  }
}
