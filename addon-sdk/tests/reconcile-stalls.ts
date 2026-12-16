import { expect, vi } from "vitest";
import { reconcile } from "../src/define/webhooks";
import { createClockifyStores, sql, type SqlDatabase } from "../src/stores/schema";

export async function reconcileStalls(db: SqlDatabase) {
  let time = 0;
  const options = { now: () => time };
  const { reconcileLeases } = createClockifyStores(db, options);
  for (const side of ["before", "after"]) {
    for (const gap of [1, 2]) {
      const key = side + gap;
      const input = { workspaceId: "W", addonId: "A", key, leaseMs: 10, owner: "A" };
      const deadline = time + input.leaseMs;
      expect(await reconcileLeases.startReconcile(input)).toBe("acquired");
      time += 9;
      const slow = createClockifyStores(
        {
          ...db,
          async run(statement) {
            if (side === "before") time += gap;
            const row = await db.run(statement);
            if (side === "after") time += gap;
            return row;
          },
        },
        options,
      );
      const work = vi.fn(async () => ({ status: 204 }));
      const delivery = { ...input, owner: "B" };
      expect(await reconcile(slow.reconcileLeases, delivery, work, vi.fn())).toEqual({
        status: 503,
      });
      expect(work).not.toHaveBeenCalled();
      const [row] = await db.run(
        sql(
          "SELECT owner, dirty, expires_at FROM clockify_installation_webhook_leases WHERE lease_key = ? AND mode = 'reconcile'",
          [key],
        ),
      );
      expect([row.owner, Number(row.dirty), Number(row.expires_at)]).toEqual(["A", 1, deadline]);
      expect(await reconcile(reconcileLeases, delivery, work, vi.fn())).toEqual({ status: 204 });
      expect(work).toHaveBeenCalledOnce();
    }
  }
}
