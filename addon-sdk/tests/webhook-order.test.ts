import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import type {
  ClockifyWebhookEvent,
  WebhookEventBillableRateUpdated,
} from "@apet97/clockify115-sdk/webhook-events";
import pg from "pg";
import { describe, expect, it, onTestFinished } from "vitest";
import { defineAddon, httpResponse, webhook, type CompiledAddon } from "../src/define";
import { recordOf, recordTurn, type Delivery } from "../src/define/delivery-order";
import type { WorkspaceData } from "../src/define/kit";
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
  webhookLeaseMs?: number,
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
        webhookLeaseMs,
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

type Lab = Awaited<ReturnType<typeof open>>;

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/**
 * The rate deliveries that Clockify sent: of a member on a project, and of a project itself
 * (spec/evidence/webhook-log/entries.json, steps 29 and 31).
 */
const rates = {
  member: (targetId: string, amount: number, userId = "ann"): WebhookEventBillableRateUpdated => ({
    event: "BILLABLE_RATE_UPDATED",
    workspaceId: "w",
    rateChangeSource: "PROJECT_MEMBER",
    modifiedEntity: {
      userId,
      hourlyRate: { amount },
      costRate: null,
      targetId,
      membershipType: "PROJECT",
      membershipStatus: "ACTIVE",
    },
    currency: { id: "usd", code: "USD" },
    amount,
    since: "2023-01-01T00:00:00Z",
  }),
  project: (id: string, amount: number): WebhookEventBillableRateUpdated => ({
    event: "BILLABLE_RATE_UPDATED",
    workspaceId: "w",
    rateChangeSource: "PROJECT",
    modifiedEntity: {
      id,
      name: id,
      hourlyRate: { amount },
      costRate: null,
      clientId: "",
      workspaceId: "w",
      billable: true,
      memberships: [{ userId: "ann", targetId: id, membershipType: "PROJECT" }],
    },
    currency: { id: "usd", code: "USD" },
    amount,
    since: "2026-12-22T00:00:00Z",
  }),
};

it("takes the record from the event, and lets an invitation share its turn with none", () => {
  const record = (payload: object) => recordOf(payload as ClockifyWebhookEvent);
  expect(record({ event: "TIME_ENTRY_UPDATED", id: "e", userId: "u" })).toBe("e");
  expect(record({ event: "TIME_OFF_REQUEST_APPROVED", id: "r", userId: "u" })).toBe("r");
  expect(record({ event: "EXPENSE_DELETED", expenseId: "x" })).toBe("x");
  expect(record({ event: "BALANCE_UPDATED", userId: "u" })).toBe("u");
  expect(record(rates.member("p", 1, "ann"))).not.toBe(record(rates.member("p", 1, "ben")));
  // The change of a project's own rate is about the project, as PROJECT_UPDATED is.
  expect(record(rates.project("p", 1))).toBe(record({ event: "PROJECT_UPDATED", id: "p" }));
  const invitation = { event: "USERS_INVITED_TO_WORKSPACE", workspaceId: "w" };
  expect(record(invitation)).not.toBe(record(invitation));
});

it("stores a delivery again when another one was stored at the same moment", async () => {
  const delivery = (at: number, description: string) =>
    ({ at, path: "/p", event: "e", claims: {}, payload: { description } }) as unknown as Delivery;
  let kept: { value: Delivery; revision: number } | undefined;
  const puts: (number | undefined)[] = [];
  const settled: Delivery[] = [];
  const storage = {
    get: async () => kept,
    async put(_: string, __: string, value: unknown, options?: { expectedRevision?: number }) {
      puts.push(options?.expectedRevision);
      if (puts.length === 1) kept = { value: delivery(1, "old"), revision: 7 };
      if (options?.expectedRevision !== kept?.revision) return { ok: false };
      kept = { value: value as Delivery, revision: 8 };
      return { ok: true, revision: 8 };
    },
  } as unknown as WorkspaceData;
  const unused = () => Promise.reject(new Error("Not used."));
  const turn = await recordTurn({
    storage,
    record: "record",
    slot: "slot",
    own: delivery(2, "new"),
    owner: "own:1",
    holder: async () => "other:1",
    mark: unused,
    renew: unused,
    now: () => 2,
    handle: unused,
    isActive: unused,
    list: unused,
    settle: async (replaced) => void settled.push(replaced),
    report: () => undefined,
  });
  expect(await turn.hold()).toBe(true);
  expect(puts).toEqual([0, 7]);
  expect(kept?.value.payload).toEqual({ description: "new" });
  // The old one never runs, so the failed webhooks do not list it any longer.
  expect(settled).toEqual([delivery(1, "old")]);
});

it("drops a stored delivery whose handler the add-on no longer has", async () => {
  const entered = gate();
  const resume = gate();
  const seen: string[] = [];
  let builds = 0;
  const { apps, ids, kept, send } = await open("sqlite", () => {
    // The first process still has the handler of the deletion. The second one runs a newer version.
    const old = ++builds < 3;
    return defineAddon({
      ...base,
      webhooks: {
        entries: webhook({
          events: old ? ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"] : ["TIME_ENTRY_UPDATED"],
          async handler({ event }) {
            seen.push(event);
            entered.open();
            await resume.opened;
          },
        }),
      },
    });
  });
  const update = send("TIME_ENTRY_UPDATED");
  await entered.opened;
  expect(await send("TIME_ENTRY_DELETED")).toBe(202);
  resume.open();
  expect(await update).toBe(204);
  expect(seen).toEqual(["TIME_ENTRY_UPDATED"]);
  expect(await kept()).toBe(0);
  expect(await apps[0]!.failedWebhooks(ids)).toEqual([]);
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

  it("gives the next pass the last payload to arrive, once for each event", async () => {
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
    // A repeat of the running delivery is not accepted: only that one can say that it was handled.
    expect(await send("TIME_ENTRY_UPDATED", { description: "one" })).toBe(503);
    expect(await send("TIME_ENTRY_UPDATED", { description: "two" })).toBe(202);
    expect(await send("TIME_ENTRY_UPDATED", { description: "three" })).toBe(202);
    resume.open();
    expect(await first).toBe(204);
    expect(seen.toSorted()).toEqual(["one", "three", "two"]);
  });

  it.each(["member", "project"] as const)(
    "gives the handler the rate changes of two projects that arrive together, one after another for one project (%s)",
    async (kind) => {
      const entered = gate();
      const resume = gate();
      const seen: number[] = [];
      const { emulator, ids } = await open(store, () =>
        defineAddon({
          ...base,
          webhooks: {
            rates: webhook({
              events: "BILLABLE_RATE_UPDATED",
              async handler({ payload }) {
                seen.push(payload.amount);
                if (seen.length > 1) return;
                entered.open();
                await resume.opened;
              },
            }),
          },
        }),
      );
      const send = async (project: string, amount: number) => {
        const { event, ...rate } = rates[kind](project, amount);
        return (await emulator.sendWebhook(event, { ...rate, ...ids })).status;
      };
      const first = send("one", 1000);
      await entered.opened;
      expect(await send("one", 2000)).toBe(202);
      expect(await send("two", 3000)).toBe(204);
      resume.open();
      expect(await first).toBe(204);
      expect(seen).toEqual([1000, 3000, 2000]);
    },
  );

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

  it.each(["reconcile", "once"] as const)(
    "loses no accepted delivery when the process that has the turn dies (%s)",
    async (mode) => {
      const entered = gate();
      const never = gate();
      onTestFinished(never.open);
      const seen: string[] = [];
      const { apps, clock, ids, kept, send } = await open(store, () =>
        defineAddon({
          ...base,
          webhooks: {
            entries: webhook({
              events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
              ...(mode === "once" ? { mode, key: () => "one" } : { mode }),
              async handler({ event }) {
                seen.push(event);
                if (seen.length > 1) return;
                entered.open();
                await never.opened;
              },
            }),
          },
        }),
      );
      void send("TIME_ENTRY_UPDATED");
      await entered.opened;
      clock.now += 3_000;
      expect(await send("TIME_ENTRY_DELETED")).toBe(202);
      // Clockify sends the first one again after 19 seconds. The lease still runs, and nobody else will come.
      clock.now += 16_000;
      expect(await send("TIME_ENTRY_UPDATED")).toBe(503);
      expect(seen).toEqual(["TIME_ENTRY_UPDATED"]);
      expect(await apps[0]!.failedWebhooks(ids)).toEqual([]);
      // The next attempt comes 11 minutes later.
      clock.now += 660_000;
      expect(await send("TIME_ENTRY_UPDATED")).toBe(204);
      expect(seen.slice(1)).toEqual(["TIME_ENTRY_DELETED", "TIME_ENTRY_UPDATED"]);
      expect(await kept()).toBe(0);
    },
  );

  it("runs a delivery that arrives while an earlier one of its event runs, with its own request", async () => {
    const entered = gate();
    const resume = gate();
    const seen: unknown[] = [];
    let second: number | undefined;
    const lab: Lab = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
            async handler({ event, payload, request }) {
              if (event === "TIME_ENTRY_UPDATED") {
                entered.open();
                return void (await resume.opened);
              }
              const { description } = request.body as typeof payload;
              seen.push([payload.description, description, Object.keys(request.headers)]);
              if (payload.description !== "one") return;
              lab.clock.now++;
              second = await lab.send("TIME_ENTRY_DELETED", { description: "two" });
            },
          }),
        },
      }),
    );
    const update = lab.send("TIME_ENTRY_UPDATED");
    await entered.opened;
    expect(await lab.send("TIME_ENTRY_DELETED", { description: "one" })).toBe(202);
    resume.open();
    expect(await update).toBe(204);
    expect(second).toBe(202);
    expect(seen).toEqual([
      ["one", "one", []],
      ["two", "two", []],
    ]);
    expect(await lab.kept()).toBe(0);
  });

  it("runs a stored delivery and not an older one that an operator replays", async () => {
    const entered = gate();
    const never = gate();
    onTestFinished(never.open);
    const seen: string[] = [];
    let failing = true;
    const { apps, clock, ids, kept, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIMER_STOPPED"],
            async handler({ event, payload }) {
              if (failing) throw new Error("Down");
              seen.push(`${event} ${payload.description}`);
              if (event !== "TIMER_STOPPED") return;
              entered.open();
              await never.opened;
            },
          }),
        },
      }),
    );
    expect(await send("TIME_ENTRY_UPDATED", { description: "old" })).toBe(500);
    failing = false;
    clock.now += 1000;
    // The process that has the turn dies.
    void send("TIMER_STOPPED", { description: "stop" });
    await entered.opened;
    expect(await send("TIME_ENTRY_UPDATED", { description: "new" })).toBe(202);
    clock.now += 61_000;
    expect(await apps[0]!.replayWebhooks(ids)).toMatchObject([{ outcome: "done", status: 204 }]);
    expect(seen).toEqual(["TIMER_STOPPED stop", "TIME_ENTRY_UPDATED new"]);
    expect(await kept()).toBe(0);
  });

  const waiting = ["a", "b", "c", "d", "e"];
  /** Deliveries that wait behind a first one, with a lease of 1 second. `work` runs in each waiting one. */
  async function queue(
    work: (description: string, lab: Lab) => unknown,
    descriptions: readonly string[] = waiting,
  ) {
    const entered = gate();
    const resume = gate();
    const seen: string[] = [];
    const running = { now: 0, most: 0 };
    const lab: Lab = await open(
      store,
      () =>
        defineAddon({
          ...base,
          webhooks: {
            entries: webhook({
              events: "TIME_ENTRY_UPDATED",
              mode: "once",
              key: (payload) => payload.description!,
              async handler({ payload }) {
                running.most = Math.max(running.most, ++running.now);
                seen.push(payload.description!);
                if (seen.length === 1) {
                  entered.open();
                  await resume.opened;
                } else await work(payload.description!, lab);
                running.now--;
              },
            }),
          },
        }),
      { now: 1_000_000_000_000 },
      1000,
    );
    const first = lab.send("TIME_ENTRY_UPDATED", { description: "first" });
    await entered.opened;
    for (const description of descriptions) {
      lab.clock.now++;
      expect(await lab.send("TIME_ENTRY_UPDATED", { description })).toBe(202);
    }
    resume.open();
    return { status: await first, seen, most: running.most, lab };
  }

  it("runs more stored deliveries than one page of the storage has", async () => {
    const many = Array.from({ length: 101 }, (_, index) => "n" + index);
    const { status, seen, lab } = await queue(() => undefined, many);
    expect(status).toBe(204);
    expect(seen).toEqual(["first", ...many]);
    expect(await lab.kept()).toBe(0);
  }, 20_000);

  it("gives each stored delivery a whole lease", async () => {
    let late: number | undefined;
    const { status, seen, most } = await queue(async (description, { clock, send }) => {
      clock.now += 400;
      if (description === "d") late = await send("TIME_ENTRY_UPDATED", { description: "late" });
    });
    // The later renewals do not hide the delivery that came during the pass.
    expect({ status, late, most }).toEqual({ status: 204, late: 202, most: 1 });
    expect(seen).toEqual(["first", "a", "b", "c", "d", "e", "late"]);
  });

  it("stops the pass when a handler outlived the lease and another delivery took the turn", async () => {
    const taken = gate();
    const release = gate();
    let next: Promise<number> | undefined;
    const { status, seen, lab } = await queue(async (_, { clock, send }) => {
      if (!next) {
        clock.now += 1500;
        next = send("TIME_ENTRY_UPDATED", { description: "next" });
        await taken.opened;
      } else {
        taken.open();
        await release.opened;
      }
    });
    // The first delivery runs none of "b" to "e" beside the one that has the turn now.
    expect({ status, seen: [...seen] }).toEqual({ status: 503, seen: ["first", "a", "a"] });
    release.open();
    expect(await next).toBe(204);
    expect(seen).toEqual(["first", "a", "a", "b", "c", "d", "e", "next"]);
    expect(await lab.kept()).toBe(0);
  });

  it("reports the error of its own handler when the turn is lost before the next stored delivery", async () => {
    const entered = gate();
    const resume = gate();
    const taken = gate();
    const release = gate();
    let updates = 0;
    let next: Promise<number> | undefined;
    const lab: Lab = await open(
      store,
      () =>
        defineAddon({
          ...base,
          webhooks: {
            entries: webhook({
              events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED", "TIMER_STOPPED"],
              async handler({ event }) {
                if (event === "TIME_ENTRY_DELETED") return;
                if (event === "TIMER_STOPPED") {
                  taken.open();
                  return void (await release.opened);
                }
                if (++updates === 1) {
                  entered.open();
                  await resume.opened;
                } else {
                  // The handler outlives its lease of 1 second, and another delivery takes the turn.
                  lab.clock.now += 1500;
                  next = lab.send("TIMER_STOPPED");
                  await taken.opened;
                }
                throw new Error("Attempt " + updates);
              },
            }),
          },
        }),
      { now: 1_000_000_000_000 },
      1000,
    );
    const update = lab.send("TIME_ENTRY_UPDATED");
    await entered.opened;
    lab.clock.now++;
    expect(await lab.send("TIME_ENTRY_DELETED")).toBe(202);
    resume.open();
    // The second pass runs the update again, and its turn is lost before the deletion.
    expect(await update).toBe(503);
    expect(lab.errors.map(String)).toEqual(["Error: Attempt 1", "Error: Attempt 2"]);
    release.open();
    expect(await next).toBe(204);
  });

  it("asks for a once-only repeat again while the run that has its key can still fail", async () => {
    const entered = gate();
    const resume = gate();
    const seen: string[] = [];
    const { apps, ids, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: "TIME_ENTRY_UPDATED",
            mode: "once",
            key: (payload) => payload.userId,
            async handler({ payload }) {
              seen.push(payload.id);
              if (seen.length > 1) return;
              entered.open();
              await resume.opened;
              throw new Error("Down");
            },
          }),
        },
      }),
    );
    // Both deliveries have the user's key, but they are about two entries, so the turn of the second one is free.
    const first = send("TIME_ENTRY_UPDATED", { id: "one" });
    await entered.opened;
    expect(await send("TIME_ENTRY_UPDATED", { id: "two" })).toBe(503);
    expect(await apps[0]!.failedWebhooks(ids)).toEqual([]);
    resume.open();
    expect(await first).toBe(500);
    expect(await send("TIME_ENTRY_UPDATED", { id: "two" })).toBe(204);
    expect(seen).toEqual(["one", "two"]);
  });

  it("accepts nothing on the word of a replay, because Clockify does not send that one again", async () => {
    const entered = gate();
    const resume = gate();
    let calls = 0;
    const { apps, ids, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
            async handler() {
              if (!calls++) throw new Error("Down");
              if (calls > 2) return;
              entered.open();
              await resume.opened;
            },
          }),
        },
      }),
    );
    expect(await send("TIME_ENTRY_UPDATED")).toBe(500);
    const replay = apps[0]!.replayWebhooks(ids);
    await entered.opened;
    expect(await send("TIME_ENTRY_DELETED")).toBe(503);
    resume.open();
    expect(await replay).toMatchObject([{ outcome: "done", status: 204 }]);
    expect(await send("TIME_ENTRY_DELETED")).toBe(204);
  });

  it.each([409, 429])(
    "keeps a failure listed until a handler accepts it, when the handler answers %i",
    async (refusal) => {
      let answer = 500;
      const { apps, ids, send } = await open(store, () =>
        defineAddon({
          ...base,
          webhooks: {
            entries: webhook({
              events: ["TIME_ENTRY_DELETED"],
              handler: () => httpResponse({ status: answer }),
            }),
          },
        }),
      );
      const [app] = apps;
      expect(await send("TIME_ENTRY_DELETED")).toBe(500);
      answer = refusal;
      // Clockify sends it again, and the handler still does not take it.
      expect(await send("TIME_ENTRY_DELETED")).toBe(refusal);
      expect(await app!.failedWebhooks(ids)).toMatchObject([{ error: "HTTP 500", attempts: 1 }]);
      expect(await app!.replayWebhooks(ids)).toMatchObject([
        { outcome: "failed", status: refusal },
      ]);
      expect(await app!.failedWebhooks(ids)).toMatchObject([
        { error: `HTTP ${refusal}`, attempts: 2 },
      ]);
      answer = 204;
      expect(await app!.replayWebhooks(ids)).toMatchObject([{ outcome: "done", status: 204 }]);
      expect(await app!.failedWebhooks(ids)).toEqual([]);
    },
  );

  it("keeps a failure listed when its replay finds the record busy with another replay", async () => {
    const entered = gate();
    const resume = gate();
    let failing = true;
    const { apps, clock, ids, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
            async handler() {
              if (failing) throw new Error("Down");
              entered.open();
              await resume.opened;
            },
          }),
        },
      }),
    );
    expect(await send("TIME_ENTRY_UPDATED")).toBe(500);
    clock.now += 1000;
    expect(await send("TIME_ENTRY_DELETED")).toBe(500);
    failing = false;
    const events = [{ event: "TIME_ENTRY_UPDATED" }, { event: "TIME_ENTRY_DELETED" }];
    const first = apps[0]!.replayWebhooks(ids);
    await entered.opened;
    // Clockify does not send a replayed delivery again, so only the list still knows the two refused ones.
    expect(await apps.at(-1)!.replayWebhooks(ids)).toMatchObject(
      events.map((failure) => ({ ...failure, outcome: "failed", status: 503 })),
    );
    expect(await apps[0]!.failedWebhooks(ids)).toMatchObject(events);
    resume.open();
    expect(await first).toMatchObject(events.map((failure) => ({ ...failure, outcome: "done" })));
    expect(await apps[0]!.failedWebhooks(ids)).toEqual([]);
  });

  it.each([503, 429])(
    "keeps an accepted delivery until its handler accepts it, and asks Clockify to send again after a %i",
    async (refusal) => {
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
                return httpResponse({ status: down ? refusal : 204 });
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
      expect(await apps[0]!.failedWebhooks(ids)).toMatchObject([
        { event: "TIME_ENTRY_DELETED", error: `HTTP ${refusal}` },
      ]);
      // Clockify sends the refused update again, and the deletion runs with it.
      clock.now += 60_000;
      failing = false;
      expect(await send("TIME_ENTRY_UPDATED")).toBe(204);
      expect(seen.slice(2)).toEqual(["TIME_ENTRY_DELETED", "TIME_ENTRY_UPDATED"]);
      expect(await kept()).toBe(0);
      // Only the deletion failed: the update was accepted each time.
      expect(errors.map(String)).toEqual([
        `Error: Stored webhook TIME_ENTRY_DELETED on /webhooks/time-entry-deleted returned HTTP ${refusal}.`,
      ]);
      expect(await apps[0]!.failedWebhooks(ids)).toEqual([]);
    },
  );

  it("lists a delivery until an attempt succeeds, and tells each attempt when the first one that failed came", async () => {
    let failures = 2;
    const received: number[] = [];
    const { apps, clock, ids, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: "TIME_ENTRY_UPDATED",
            handler({ receivedAt }) {
              received.push(receivedAt);
              if (failures-- > 0) throw new TypeError("Down");
            },
          }),
        },
      }),
    );
    const began = clock.now;
    const failed = () => apps.at(-1)!.failedWebhooks(ids);
    expect(await send("TIME_ENTRY_UPDATED", { description: "one" })).toBe(500);
    const [first] = await failed();
    expect(first).toMatchObject({ attempts: 1, error: "TypeError", failedAt: began });
    clock.now += 60_000;
    expect(await send("TIME_ENTRY_UPDATED", { description: "one" })).toBe(500);
    expect(await failed()).toEqual([{ ...first, attempts: 2 }]);
    clock.now += 660_000;
    // Another change of the entry is another delivery.
    expect(await send("TIME_ENTRY_UPDATED", { description: "two" })).toBe(204);
    expect(await failed()).toHaveLength(1);
    expect(await send("TIME_ENTRY_UPDATED", { description: "one" })).toBe(204);
    expect(await failed()).toEqual([]);
    expect(received).toEqual([began, began, began + 720_000, began]);
  });

  it("lists a failed delivery until its handler ran, also while its next attempt waits", async () => {
    const entered = gate();
    const resume = gate();
    let failures = 1;
    const { apps, clock, ids, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIMER_STOPPED", "TIME_ENTRY_UPDATED"],
            async handler({ event }) {
              if (event === "TIME_ENTRY_UPDATED") {
                if (failures-- > 0) throw new TypeError("Down");
                return;
              }
              entered.open();
              await resume.opened;
            },
          }),
        },
      }),
    );
    const failed = () => apps[0]!.failedWebhooks(ids);
    expect(await send("TIME_ENTRY_UPDATED")).toBe(500);
    clock.now += 60_000;
    const running = send("TIMER_STOPPED");
    await entered.opened;
    expect(await send("TIME_ENTRY_UPDATED")).toBe(202);
    expect(await failed()).toMatchObject([{ event: "TIME_ENTRY_UPDATED", attempts: 1 }]);
    resume.open();
    expect(await running).toBe(204);
    expect(await failed()).toEqual([]);
  });

  it("lists a failed stored delivery no longer when a newer one of its event takes its place", async () => {
    const entered = gate();
    const resume = gate();
    const seen: string[] = [];
    const { apps, clock, ids, kept, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIMER_STOPPED", "TIME_ENTRY_UPDATED"],
            async handler({ payload }) {
              seen.push(payload.description!);
              if (seen.length === 1) {
                entered.open();
                await resume.opened;
              }
              return httpResponse({ status: payload.description === "old" ? 503 : 204 });
            },
          }),
        },
      }),
    );
    const first = send("TIMER_STOPPED", { description: "stop" });
    await entered.opened;
    clock.now += 1000;
    expect(await send("TIME_ENTRY_UPDATED", { description: "old" })).toBe(202);
    resume.open();
    expect(await first).toBe(503);
    expect(await apps[0]!.failedWebhooks(ids)).toMatchObject([{ event: "TIME_ENTRY_UPDATED" }]);
    clock.now += 1000;
    expect(await send("TIME_ENTRY_UPDATED", { description: "new" })).toBe(204);
    expect(seen).toEqual(["stop", "old", "new"]);
    expect(await kept()).toBe(0);
    expect(await apps[0]!.failedWebhooks(ids)).toEqual([]);
  });

  it("lists a stored delivery that fails once, and drops it after a day", async () => {
    const entered = gate();
    const resume = gate();
    let calls = 0;
    const { apps, clock, errors, ids, kept, send } = await open(store, () =>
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
    expect(await send("TIME_ENTRY_UPDATED")).toBe(503);
    clock.now += 25 * HOUR;
    expect(await send("TIME_ENTRY_UPDATED")).toBe(204);
    expect(await kept()).toBe(0);
    expect(await apps[0]!.failedWebhooks(ids)).toMatchObject([
      { event: "TIME_ENTRY_DELETED", error: "Error" },
    ]);
    expect(errors.map(String)).toEqual(Array(3).fill("Error: Never"));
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

  it("takes no delivery from a new installation when a run of the removed one ends", async () => {
    const seen: string[] = [];
    const held = new Map(
      ["old update", "old deletion", "new update"].map((name) => [
        name,
        { entered: gate(), resume: gate() },
      ]),
    );
    const { apps, emulator, ids, kept, send } = await open(store, () =>
      defineAddon({
        ...base,
        webhooks: {
          entries: webhook({
            events: ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"],
            async handler({ payload }) {
              seen.push(payload.description!);
              const run = held.get(payload.description!);
              run?.entered.open();
              await run?.resume.opened;
            },
          }),
        },
      }),
    );
    /** Deliver an update that runs and a deletion that waits for it. */
    async function deliverBoth(name: string) {
      const update = send("TIME_ENTRY_UPDATED", { description: `${name} update` });
      await held.get(`${name} update`)!.entered.opened;
      expect(await send("TIME_ENTRY_DELETED", { description: `${name} deletion` })).toBe(202);
      return { update };
    }
    const removed = await deliverBoth("old");
    held.get("old update")!.resume.open();
    await held.get("old deletion")!.entered.opened;
    // Clockify gives a reinstall a new add-on ID. With the same one, only the generation tells the two apart.
    const { installations } = apps[0]!.stores;
    const installed = (await installations.load(ids.workspaceId, ids.addonId))!;
    expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
    await installations.save(installed);
    const current = await deliverBoth("new");
    held.get("old deletion")!.resume.open();
    expect(await removed.update).toBe(503);
    held.get("new update")!.resume.open();
    expect(await current.update).toBe(204);
    expect(seen).toEqual(["old update", "old deletion", "new update", "new deletion"]);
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
