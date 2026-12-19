import { expect } from "vitest";
import { openKit, type Kit } from "../src/define/kit";
import { initializeClockifyStores, type ClockifyStores } from "../src/stores/schema";
import { sql, type SqlDatabase } from "../src/stores/sql";

export const W1 = "0000000000000000000000d1";
export const W2 = "0000000000000000000000d2";
export const A1 = "addon-1";
export const A2 = "addon-2";
/** W1/A1 and two neighbours: one shares its add-on, the other its workspace. */
const identities = [
  [W1, A1],
  [W2, A1],
  [W1, A2],
] as const;
const neighbours = identities.slice(1);

export interface Installations {
  readonly kit: Kit;
  readonly db: SqlDatabase | undefined;
  readonly settings: ClockifyStores["settings"] | undefined;
  remove(workspaceId: string, addonId: string): Promise<void>;
}

/** A kit with the three installations, in memory or in `db`. */
export async function threeInstallations(db?: SqlDatabase): Promise<Installations> {
  if (!db) {
    const installed = new Set(identities.map(([w, a]) => w + a));
    const kit = await openKit(undefined, Date.now, async (w, a) => installed.has(w + a));
    return { kit, db, settings: undefined, remove: async (w, a) => void installed.delete(w + a) };
  }
  const stores = await initializeClockifyStores(db);
  for (const [workspaceId, addonId] of identities)
    await stores.installations.save({
      workspaceId,
      addonId,
      installedAt: 1,
      addonUserId: "user",
      asUser: "owner",
      apiUrl: "https://api.example.invalid",
      backendUrl: "https://backend.example.invalid",
      authToken: "installation-fixture",
      webhooks: [],
    });
  const kit = await openKit(
    db,
    Date.now,
    async (w, a) => !!(await stores.installations.load(w, a)),
  );
  return {
    kit,
    db,
    settings: stores.settings,
    remove: async (workspaceId, addonId) =>
      void (await stores.installations.delete({ workspaceId, addonId })),
  };
}

/** No read, write, job progress, settings or replay-queue call of one installation reaches another, and purge removes only its own rows. */
export async function expectIsolated({ kit, settings, remove }: Installations) {
  const own = (w: string, a: string) => (key: string) => `${w}/${a}/${key}`;
  const job = { id: "job", generation: "g" };
  for (const [w, a] of identities) {
    const data = kit.data(w, a);
    for (const key of ["a", "x:1", "x:2"]) await data.put("rows", key, own(w, a)(key));
    await kit.recordFailure(w, a, {
      path: "/hook",
      event: "E",
      payload: own(w, a)("hook"),
      error: "500",
    });
    await kit.setProgress(w, a, job, { done: w === W1 && a === A1 ? 1 : 7 });
  }
  expect(await kit.setDataVersion(W1, A1, 0, 3)).toBe(true);

  for (const [w, a] of identities) {
    const data = kit.data(w, a);
    const values = async (options?: { readonly prefix?: string }) =>
      (await data.list("rows", options)).items.map(({ value }) => value);
    expect((await data.get("rows", "a"))?.value).toBe(own(w, a)("a"));
    expect(await values()).toEqual(["a", "x:1", "x:2"].map(own(w, a)));
    expect(await values({ prefix: "x:" })).toEqual(["x:1", "x:2"].map(own(w, a)));
    expect(await data.list("rows", { after: "a", limit: 1 })).toEqual({
      items: [{ key: "x:1", value: own(w, a)("x:1"), revision: 1 }],
      next: "x:1",
    });
    expect((await kit.failures(w, a)).map(({ payload }) => payload)).toEqual([own(w, a)("hook")]);
  }

  const mine = kit.data(W1, A1);
  expect(await mine.put("rows", "a", "changed", { expectedRevision: 1 })).toEqual({
    ok: true,
    revision: 2,
  });
  expect(await mine.delete("rows", "x:1")).toBe(true);
  const [failure] = await kit.failures(W1, A1);
  for (const [w, a] of neighbours) {
    const data = kit.data(w, a);
    expect(await data.get("rows", "a")).toEqual({ key: "a", value: own(w, a)("a"), revision: 1 });
    expect(await data.get("rows", "x:1")).toMatchObject({ value: own(w, a)("x:1") });
    expect(await data.put("rows", "a", "stale", { expectedRevision: 2 })).toEqual({ ok: false });
    expect(await data.delete("rows", "x:2", { expectedRevision: 2 })).toBe(false);
    expect(await kit.dataVersion(w, a)).toBe(0);
    expect(await kit.progress(w, a, job)).toMatchObject({ done: 7 });
    // Another installation cannot clear or count an attempt on W1/A1's kept delivery.
    await kit.retried(w, a, failure!.id, "done");
    await kit.retried(w, a, failure!.id, "TypeError");
  }
  expect(await kit.failures(W1, A1)).toMatchObject([{ id: failure!.id, attempts: 1 }]);
  expect(await kit.progress(W1, A1, job)).toMatchObject({ done: 1 });

  if (settings) {
    const first = (await settings.load(W1, A1))!;
    expect(
      await settings.save({
        workspaceId: W1,
        addonId: A1,
        expectedGeneration: first.generation,
        expectedRevision: 0,
        values: { owner: "W1/A1" },
      }),
    ).toEqual({ ok: true, revision: 1 });
    for (const [w, a] of neighbours) {
      expect(await settings.load(w, a)).toMatchObject({ revision: 0, values: {} });
      // W1/A1's generation does not let a write land in a neighbour.
      expect(
        await settings.save({
          workspaceId: w,
          addonId: a,
          expectedGeneration: first.generation,
          expectedRevision: 0,
          values: { owner: "intruder" },
        }),
      ).toMatchObject({ ok: false });
    }
  }

  await remove(W1, A1);
  await kit.purge(W1, A1);
  expect(await kit.residual(W1, A1)).toEqual({});
  for (const [w, a] of neighbours) {
    expect((await kit.data(w, a).list("rows")).items).toHaveLength(3);
    expect(await kit.failures(w, a)).toHaveLength(1);
    expect(await kit.progress(w, a, job)).toMatchObject({ done: 7 });
    expect(Object.keys(await kit.residual(w, a)).length).toBeGreaterThan(0);
  }
}

/** Tables a purge must order (entries reference accounts without cascade) and one keyed by another column name. */
export const appSchema = [
  "CREATE TABLE accounts (workspace_id TEXT NOT NULL, id TEXT PRIMARY KEY)",
  `CREATE TABLE entries (workspace_id TEXT NOT NULL, id TEXT PRIMARY KEY,
     account_id TEXT NOT NULL REFERENCES accounts(id))`,
  "CREATE TABLE ledger (ws TEXT NOT NULL, note TEXT NOT NULL)",
  "CREATE TABLE events (id TEXT PRIMARY KEY, body TEXT NOT NULL)",
];

/** Purge deletes child rows before the rows they reference; residual finds the workspace in any column of any table. */
export async function expectCleanupObserved({ kit, db, remove }: Installations) {
  for (const statement of appSchema) await db!.run(sql(statement));
  for (const [w, i] of [
    [W1, "1"],
    [W2, "2"],
  ] as const) {
    await db!.run(sql("INSERT INTO accounts VALUES (?, ?)", [w, "acct-" + i]));
    await db!.run(sql("INSERT INTO entries VALUES (?, ?, ?)", [w, "entry-" + i, "acct-" + i]));
    await db!.run(sql("INSERT INTO ledger VALUES (?, ?)", [w, "kept"]));
    await db!.run(
      sql("INSERT INTO events VALUES (?, ?)", ["ev-" + i, JSON.stringify({ workspaceId: w })]),
    );
  }
  await remove(W1, A1);
  await remove(W1, A2);
  await kit.purge(W1, A1);
  // The kit cannot know that ws or a JSON body names the workspace, so it leaves those rows and residual names them.
  expect(await kit.residual(W1, A1)).toEqual({ ledger: 1, events: 1 });
  await db!.run(sql("DELETE FROM ledger WHERE ws = ?", [W1]));
  await db!.run(sql("DELETE FROM events WHERE id = ?", ["ev-1"]));
  expect(await kit.residual(W1, A1)).toEqual({});
  expect(await kit.residual(W2, A1)).toMatchObject({
    accounts: 1,
    entries: 1,
    ledger: 1,
    events: 1,
  });
}
