import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, expect, it } from "vitest";
import { action, defineAddon, dropdown, json, webhook } from "../src/define";
import { REQUEST_BUDGET_TABLE_SQL, sqlRequestBudget } from "../src/define/shared-budget";
import { createD1Database, sql } from "../src/stores/d1";
import {
  expectCleanupObserved,
  expectIsolated,
  expectOldFailuresForgotten,
  expectStaleWritesRefused,
  threeInstallations,
} from "./kit-isolation";
import { installedVersions } from "./saved-settings";

const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } }',
    d1Databases: {
      DB: "clockify-kit-test",
      ISOLATION: "clockify-kit-isolation",
      FAILURES: "clockify-kit-failures",
      CLEANUP: "clockify-kit-cleanup",
      STALE: "clockify-kit-stale",
      BUDGET: "clockify-kit-budget",
      ORDER: "clockify-kit-order",
      SETTINGS: "clockify-kit-settings",
    },
  }),
);
afterAll(() => mf.dispose());

it(
  "keeps installation storage, migrations and the uninstall sweep on D1",
  { timeout: 30_000 },
  async () => {
    const db = createD1Database(await mf.getD1Database("DB"));
    const addon = defineAddon({
      key: "kit-d1",
      name: "Kit on D1",
      baseUrl: "https://kit.example",
      runtime: "worker",
      store: "d1",
      migrations: [
        {
          version: 1,
          statements: ["CREATE TABLE app_marks (workspace_id TEXT NOT NULL, mark TEXT NOT NULL)"],
        },
      ],
      installMigrations: [{ version: 1, run: (ctx) => ctx.storage.put("meta", "v", 1) }],
      actions: {
        mark: action({
          async handler(ctx) {
            await ctx.db!.run(sql("INSERT INTO app_marks VALUES (?, ?)", [ctx.workspaceId, "x"]));
            const written = await ctx.storage.put("marks", "x", { at: 1 }, { expectedRevision: 0 });
            return json({ written, listed: await ctx.storage.list("marks") });
          },
        }),
      },
    });
    const { manifest } = await addon.compile();
    const late: { app?: Awaited<ReturnType<typeof addon.instantiate>> } = {};
    const emulator = emulateAddon({
      manifest,
      handler: (request) => late.app!.fetchHandler(request),
    });
    const app = (late.app = await addon.instantiate({
      parentOrigin: "https://app.clockify.me",
      publicKey: emulator.publicKeyPem,
      fetch: emulator.fetch,
      db,
    }));
    const ids = { workspaceId: emulator.workspaceId, addonId: emulator.addonId };
    try {
      expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      const response = await emulator.sendFromComponent("/actions/mark", { method: "POST" });
      expect(await response.json()).toEqual({
        written: { ok: true, revision: 1 },
        listed: { items: [{ key: "x", value: { at: 1 }, revision: 1 }] },
      });
      expect(await app.residualData(ids)).toMatchObject({
        clockify_installations: 1,
        // The mark, the value that the migration wrote, and the kit's claim for the migration.
        clockify_addon_data: 3,
        clockify_addon_versions: 1,
        app_marks: 1,
      });
      expect((await emulator.sendLifecycle("DELETED")).status).toBe(204);
      expect(await app.residualData(ids)).toEqual({});
      expect(app.metrics().uninstalledRows).toBeGreaterThan(0);
    } finally {
      await app.shutdown();
      await emulator.close();
    }
  },
);

it(
  "keeps each installation's rows, progress, settings and failed webhooks to itself on D1",
  { timeout: 60_000 },
  async () => {
    await expectIsolated(
      await threeInstallations(createD1Database(await mf.getD1Database("ISOLATION"))),
    );
  },
);

it("refuses a stale handler's writes after a reinstall on D1", { timeout: 60_000 }, async () => {
  await expectStaleWritesRefused(
    await threeInstallations(createD1Database(await mf.getD1Database("STALE"))),
  );
});

it("refuses a stale handler's writes after a reinstall on D1", { timeout: 60_000 }, async () => {
  await expectStaleWritesRefused(
    await threeInstallations(createD1Database(await mf.getD1Database("STALE"))),
  );
});

it("forgets a failed webhook after 30 days on D1", { timeout: 60_000 }, async () => {
  await expectOldFailuresForgotten(createD1Database(await mf.getD1Database("FAILURES")));
});

it(
  "purges child tables first and reports rows tied to the workspace by any column on D1",
  { timeout: 60_000 },
  async () => {
    await expectCleanupObserved(
      await threeInstallations(createD1Database(await mf.getD1Database("CLEANUP"))),
    );
  },
);

it("tells the owner once of a saved value that an update does not take, with two instances on D1", async () => {
  const db = createD1Database(await mf.getD1Database("SETTINGS"));
  const { start } = installedVersions(db, "d1");
  const period = (...allowedValues: string[]) => ({
    period: dropdown({ name: "Period", value: "week", allowedValues }),
  });
  const old = await start(period("week", "year"));
  expect((await old.save({ period: "year" })).status).toBe(204);
  const instances = [
    await start(period("week", "month")),
    await start(period("week", "month")),
  ] as const;
  const read = () => Promise.all(instances.map((instance) => instance.read()));
  expect(await read()).toEqual([{ period: "week" }, { period: "week" }]);
  expect(await read()).toEqual([{ period: "week" }, { period: "week" }]);
  expect(instances.flatMap((instance) => instance.told())).toEqual([
    expect.stringContaining('setting "period" does not fit the manifest'),
  ]);
  expect(await (await start(period("week", "year"))).read()).toEqual({ period: "year" });
});

it("gives each request of two budgets that share a D1 database a slot of its own", async () => {
  const binding = await mf.getD1Database("BUDGET");
  const budgets = [createD1Database(binding), createD1Database(binding)].map(sqlRequestBudget);
  await createD1Database(binding).run(sql(REQUEST_BUDGET_TABLE_SQL));
  const slots = await Promise.all(
    Array.from({ length: 10 }, (_, index) => budgets[index % 2]!.take("w", 500)),
  );
  const times = slots.map((slot) => slot!.at).sort((x, y) => x - y);
  expect(times).toEqual(times.map((_, index) => times[0]! + index * 500));
  expect(slots.filter((slot) => slot!.wait === 0)).toHaveLength(1);
});

it(
  "runs the deliveries about one record one after another on D1",
  { timeout: 30_000 },
  async () => {
    let open!: () => void;
    let entered!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    const running = new Promise<void>((resolve) => (entered = resolve));
    const seen: string[] = [];
    const addon = defineAddon({
      key: "order-d1",
      name: "Order on D1",
      baseUrl: "https://order.example",
      runtime: "worker",
      store: "d1",
      webhooks: {
        tags: webhook({
          events: ["TAG_UPDATED", "TAG_DELETED"],
          async handler({ event, payload }) {
            if (!seen.length) {
              entered();
              await opened;
            }
            seen.push(`${event} ${payload.name}`);
          },
        }),
      },
    });
    const { manifest } = await addon.compile();
    const late: { app?: Awaited<ReturnType<typeof addon.instantiate>> } = {};
    const emulator = emulateAddon({
      manifest,
      handler: (request) => late.app!.fetchHandler(request),
    });
    const app = (late.app = await addon.instantiate({
      parentOrigin: "https://app.clockify.me",
      publicKey: emulator.publicKeyPem,
      fetch: emulator.fetch,
      db: createD1Database(await mf.getD1Database("ORDER")),
    }));
    try {
      expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
      const { workspaceId } = emulator;
      const send = async (event: string, name: string) =>
        (await emulator.sendWebhook(event, { workspaceId, id: "tag", name })).status;
      const first = send("TAG_UPDATED", "one");
      await running;
      expect(await send("TAG_UPDATED", "two")).toBe(202);
      expect(await send("TAG_DELETED", "gone")).toBe(202);
      open();
      expect(await first).toBe(204);
      expect(seen).toEqual(["TAG_UPDATED one", "TAG_UPDATED two", "TAG_DELETED gone"]);
    } finally {
      await app.shutdown();
      await emulator.close();
    }
  },
);
