import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import type { ClockifyWebhookEvent } from "@apet97/clockify115-sdk/webhook-events";
import pg from "pg";
import { describe, expect, it, onTestFinished } from "vitest";
import { defineAddon, httpResponse, webhook, type CompiledAddon } from "../src/define";
import { recordOf } from "../src/define/deliveries";
import { createPostgresDatabase } from "../src/stores/postgres";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { sql, type SqlDatabase } from "../src/stores/sql";

const parentOrigin = "https://app.clockify.me";
const base = { key: "order", name: "Order", baseUrl: "https://order.example" };
const HOUR = 3_600_000;
const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;

async function postgres() {
  const schema = "order_" + crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pools = [0, 1].map(
    () => new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` }),
  );
  onTestFinished(async () => {
    await Promise.all(pools.map((pool) => pool.end()));
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  return pools.map((pool) => createPostgresDatabase(pool));
}

function sqlite() {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(() => db.close());
  return [db, db];
}

/** Two processes of one add-on over one database, or one process with the memory store. */
async function open(
  store: "memory" | "sqlite" | "postgres",
  build: () => CompiledAddon,
  clock: { now: number } = { now: 1_000_000_000_000 },
) {
  const databases: (SqlDatabase | undefined)[] =
    store === "memory" ? [undefined] : store === "sqlite" ? sqlite() : await postgres();
  const { manifest } = await build().compile();
  const apps: Awaited<ReturnType<CompiledAddon["instantiate"]>>[] = [];
  const errors: unknown[] = [];
  let next = 0;
  const emulator = emulateAddon({
    manifest,
    rateLimit: false,
    handler: (request) => apps[next++ % apps.length]!.fetchHandler(request),
  });
  for (const db of databases)
    apps.push(
      await build().instantiate({
        parentOrigin,
        publicKey: emulator.publicKeyPem,
        fetch: emulator.fetch,
        now: () => clock.now,
        onError: (error) => errors.push(error),
        db,
      }),
    );
  onTestFinished(async () => {
    await Promise.all(apps.map((app) => app.shutdown()));
    await emulator.close();
  });
  expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
  const { workspaceId, addonId } = emulator;
  const send = async (event: string, change: object = {}) =>
    (
      await emulator.sendWebhook(event, {
        workspaceId,
        id: "entry",
        userId: "user",
        description: "",
        billable: true,
        projectId: null,
        timeInterval: { start: "2026-01-01T00:00:00Z", end: null, duration: null },
        isLocked: false,
        hourlyRate: null,
        costRate: null,
        customFieldValues: [],
        ...change,
      })
    ).status;
  /** Values the kit keeps for this installation, the stored deliveries included. */
  const kept = async () => {
    const [app] = apps;
    if (store === "memory") return (await app!.residualData({ workspaceId, addonId })).data || 0;
    const rows = await databases[0]!.run(sql("SELECT 1 FROM clockify_addon_data"));
    return rows.length;
  };
  return { apps, clock, emulator, errors, ids: { workspaceId, addonId }, kept, send };
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

it("takes the record from the event, and lets an invitation share its turn with none", () => {
  const record = (payload: object) => recordOf(payload as ClockifyWebhookEvent);
  expect(record({ event: "TIME_ENTRY_UPDATED", id: "e", userId: "u" })).toBe("e");
  expect(record({ event: "TIME_OFF_REQUEST_APPROVED", id: "r", userId: "u" })).toBe("r");
  expect(record({ event: "EXPENSE_DELETED", expenseId: "x" })).toBe("x");
  expect(record({ event: "BALANCE_UPDATED", userId: "u" })).toBe("u");
  const invitation = { event: "USERS_INVITED_TO_WORKSPACE", workspaceId: "w" };
  expect(record(invitation)).not.toBe(record(invitation));
});

const stores = ["memory", "sqlite", ...(url ? (["postgres"] as const) : [])] as const;

describe.each(stores)("%s: deliveries about one record", (store) => {
  it("runs a deletion after the update that read the entry before it", async () => {
    const entered = gate();
    const resume = gate();
    const listed = new Set(["entry"]);
    const running = { now: 0, most: 0 };
    const order: string[] = [];
    const { send, kept } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
            async handler({ event, payload }) {
              running.most = Math.max(running.most, ++running.now);
              order.push(event);
              if (event === "TIME_ENTRY_DELETED") listed.delete(payload.id);
              else {
                entered.open();
                await resume.opened;
                listed.add(payload.id);
              }
              running.now--;
            },
          }),
        },
      }),
    );
    const update = send("TIME_ENTRY_UPDATED");
    await entered.opened;
    expect(await send("TIME_ENTRY_DELETED")).toBe(202);
    expect(order).toEqual(["TIME_ENTRY_UPDATED"]);
    resume.open();
    expect(await update).toBe(204);
    expect(order).toEqual(["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"]);
    expect([...listed]).toEqual([]);
    expect(running.most).toBe(1);
    expect(await kept()).toBe(0);
  });

  it("gives the next pass the newest payload, once for each event", async () => {
    const entered = gate();
    const resume = gate();
    const seen: string[] = [];
    const { clock, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIMER_STOPPED"],
            async handler({ event, payload }) {
              seen.push(`${event} ${payload.description}`);
              if (seen.length > 1) return;
              entered.open();
              await resume.opened;
            },
          }),
        },
      }),
    );
    const first = send("TIME_ENTRY_UPDATED", { description: "one" });
    await entered.opened;
    for (const [event, description] of [
      ["TIME_ENTRY_UPDATED", "two"],
      ["TIMER_STOPPED", "stopped"],
      ["TIME_ENTRY_UPDATED", "three"],
    ] as const) {
      clock.now++;
      expect(await send(event, { description })).toBe(202);
    }
    resume.open();
    expect(await first).toBe(204);
    expect(seen).toEqual([
      "TIME_ENTRY_UPDATED one",
      "TIMER_STOPPED stopped",
      "TIME_ENTRY_UPDATED three",
    ]);
  });

  it("orders two webhooks about one entry, and leaves another entry alone", async () => {
    const entered = gate();
    const resume = gate();
    const seen: string[] = [];
    const { send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          count: webhook({
            events: "TIME_ENTRY_UPDATED",
            async handler({ payload }) {
              seen.push("count " + payload.id);
              if (payload.id !== "entry") return;
              entered.open();
              await resume.opened;
            },
          }),
          changes: webhook({
            events: "TIME_ENTRY_DELETED",
            mode: "once",
            key: (payload) => payload.id,
            handler: ({ payload }) => void seen.push("changes " + payload.id),
          }),
        },
      }),
    );
    const update = send("TIME_ENTRY_UPDATED");
    await entered.opened;
    expect(await send("TIME_ENTRY_DELETED")).toBe(202);
    expect(await send("TIME_ENTRY_UPDATED", { id: "other" })).toBe(204);
    expect(await send("TIME_ENTRY_DELETED", { id: "other" })).toBe(204);
    expect(seen).toEqual(["count entry", "count other", "changes other"]);
    resume.open();
    expect(await update).toBe(204);
    expect(seen.at(-1)).toBe("changes entry");
    // The repeat of a once-only delivery finds it completed.
    expect(await send("TIME_ENTRY_DELETED")).toBe(204);
    expect(seen).toHaveLength(4);
  });

  it("runs both once-only deliveries of one event that arrive while the record is busy", async () => {
    const entered = gate();
    const resume = gate();
    const seen: string[] = [];
    const { send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: "TIME_ENTRY_UPDATED",
            mode: "once",
            key: (payload) => payload.id + payload.description,
            async handler({ payload }) {
              seen.push(payload.description!);
              if (seen.length > 1) return;
              entered.open();
              await resume.opened;
            },
          }),
        },
      }),
    );
    const first = send("TIME_ENTRY_UPDATED", { description: "one" });
    await entered.opened;
    expect(await send("TIME_ENTRY_UPDATED", { description: "one" })).toBe(202);
    expect(await send("TIME_ENTRY_UPDATED", { description: "two" })).toBe(202);
    expect(await send("TIME_ENTRY_UPDATED", { description: "three" })).toBe(202);
    resume.open();
    expect(await first).toBe(204);
    expect(seen.toSorted()).toEqual(["one", "three", "two"]);
  });

  it("orders deliveries by the author's key instead of the record", async () => {
    const entered = gate();
    const resume = gate();
    const seen: string[] = [];
    const { send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
            key: (payload) => payload.userId,
            async handler({ payload }) {
              seen.push(payload.id);
              if (seen.length > 1) return;
              entered.open();
              await resume.opened;
            },
          }),
        },
      }),
    );
    const first = send("TIME_ENTRY_UPDATED", { id: "one" });
    await entered.opened;
    expect(await send("TIME_ENTRY_DELETED", { id: "two" })).toBe(202);
    resume.open();
    expect(await first).toBe(204);
    expect(seen).toEqual(["one", "two"]);
  });

  it("keeps an accepted delivery until its handler accepts it, and asks Clockify to send again", async () => {
    const entered = gate();
    const resume = gate();
    const seen: string[] = [];
    let failing = true;
    const { apps, clock, errors, ids, kept, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
            async handler({ event }) {
              seen.push(event);
              if (seen.length === 1) {
                entered.open();
                await resume.opened;
              }
              const down = event === "TIME_ENTRY_DELETED" && failing;
              return httpResponse({ status: down ? 503 : 204 });
            },
          }),
        },
      }),
    );
    const update = send("TIME_ENTRY_UPDATED");
    await entered.opened;
    expect(await send("TIME_ENTRY_DELETED")).toBe(202);
    resume.open();
    expect(await update).toBe(503);
    expect(await kept()).toBe(1);
    // Clockify sends the refused update again, and the deletion runs with it.
    clock.now += 60_000;
    failing = false;
    expect(await send("TIME_ENTRY_UPDATED")).toBe(204);
    expect(seen.slice(2)).toEqual(["TIME_ENTRY_DELETED", "TIME_ENTRY_UPDATED"]);
    expect(await kept()).toBe(0);
    expect(errors).toEqual([]);
    expect(await apps[0]!.failedWebhooks(ids)).toMatchObject([{ event: "TIME_ENTRY_UPDATED" }]);
  });

  it("moves a delivery that fails for a day to the failed webhooks", async () => {
    const entered = gate();
    const resume = gate();
    let calls = 0;
    const { apps, clock, ids, kept, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
            async handler({ event }) {
              if (event === "TIME_ENTRY_DELETED") throw new Error("Never");
              if (calls++) return;
              entered.open();
              await resume.opened;
            },
          }),
        },
      }),
    );
    const update = send("TIME_ENTRY_UPDATED");
    await entered.opened;
    expect(await send("TIME_ENTRY_DELETED")).toBe(202);
    resume.open();
    expect(await update).toBe(503);
    clock.now += 25 * HOUR;
    expect(await send("TIME_ENTRY_UPDATED")).toBe(204);
    expect(await kept()).toBe(0);
    const failed = await apps[0]!.failedWebhooks(ids);
    expect(failed.map(({ event }) => event).toSorted()).toEqual([
      "TIME_ENTRY_DELETED",
      "TIME_ENTRY_UPDATED",
    ]);
    expect(await send("TIME_ENTRY_UPDATED")).toBe(204);
  });

  it("does not run a stored delivery after the add-on is switched off", async () => {
    const entered = gate();
    const resume = gate();
    const seen: string[] = [];
    const { emulator, kept, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
            async handler({ event }) {
              seen.push(event);
              if (seen.length > 1) return;
              entered.open();
              await resume.opened;
            },
          }),
        },
      }),
    );
    const update = send("TIME_ENTRY_UPDATED");
    await entered.opened;
    expect(await send("TIME_ENTRY_DELETED")).toBe(202);
    await emulator.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" });
    resume.open();
    expect(await update).toBe(403);
    expect(seen).toEqual(["TIME_ENTRY_UPDATED"]);
    expect(await kept()).toBe(1);
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    expect(await kept()).toBe(0);
  });

  it("does not replace a newer delivery by an old one that an operator replays", async () => {
    const entered = gate();
    const resume = gate();
    const seen: string[] = [];
    let failing = true;
    const { apps, clock, ids, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIMER_STOPPED"],
            async handler({ event, payload }) {
              if (failing) throw new Error("Down");
              seen.push(`${event} ${payload.description}`);
              if (seen.length > 1) return;
              entered.open();
              await resume.opened;
            },
          }),
        },
      }),
    );
    expect(await send("TIME_ENTRY_UPDATED", { description: "old" })).toBe(500);
    failing = false;
    clock.now += 1000;
    const first = send("TIMER_STOPPED", { description: "stop" });
    await entered.opened;
    expect(await send("TIME_ENTRY_UPDATED", { description: "new" })).toBe(202);
    clock.now += 1000;
    expect(await apps[0]!.replayWebhooks(ids)).toMatchObject([{ outcome: "done", status: 202 }]);
    resume.open();
    expect(await first).toBe(204);
    expect(seen).toEqual(["TIMER_STOPPED stop", "TIME_ENTRY_UPDATED new"]);
  });
});
