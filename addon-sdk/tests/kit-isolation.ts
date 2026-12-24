import { expect } from "vitest";
import { InstallationRemoved } from "../src/define/context";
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
  /** Install again after `remove`: the installation gets a new generation. */
  reinstall(workspaceId: string, addonId: string): Promise<void>;
  generation(workspaceId: string, addonId: string): Promise<string>;
  /** Writes the kit refused because their installation generation is gone. */
  readonly refused: InstallationRemoved[];
}

/** A kit with the three installations, in memory or in `db`. */
export async function threeInstallations(
  db?: SqlDatabase,
  now: () => number = Date.now,
): Promise<Installations> {
  const refused: InstallationRemoved[] = [];
  const report = (error: InstallationRemoved) => void refused.push(error);
  if (!db) {
    const installed = new Map(identities.map(([w, a]) => [w + a, crypto.randomUUID()]));
    const kit = await openKit(
      undefined,
      now,
      async (w, a, generation) =>
        installed.has(w + a) && (generation === undefined || installed.get(w + a) === generation),
      report,
    );
    return {
      kit,
      db,
      settings: undefined,
      refused,
      remove: async (w, a) => void installed.delete(w + a),
      reinstall: async (w, a) => void installed.set(w + a, crypto.randomUUID()),
      generation: async (w, a) => installed.get(w + a)!,
    };
  }
  const stores = await initializeClockifyStores(db);
  const install = (workspaceId: string, addonId: string, installedAt: number) =>
    stores.installations.save({
      workspaceId,
      addonId,
      installedAt,
      addonUserId: "user",
      asUser: "owner",
      apiUrl: "https://api.example.invalid",
      backendUrl: "https://backend.example.invalid",
      authToken: "installation-fixture",
      webhooks: [],
    });
  for (const [workspaceId, addonId] of identities) await install(workspaceId, addonId, 1);
  const kit = await openKit(
    db,
    now,
    async (w, a, generation) => (await stores.installations.getStatus(w, a, generation)) !== null,
    report,
  );
  return {
    kit,
    db,
    settings: stores.settings,
    refused,
    remove: async (workspaceId, addonId) =>
      void (await stores.installations.delete({ workspaceId, addonId })),
    reinstall: (workspaceId, addonId) => install(workspaceId, addonId, 2),
    generation: async (w, a) => (await stores.settings.load(w, a))!.generation,
  };
}

/**
 * A handler bound to one installation generation outlives an uninstall and a reinstall (TLA-TS-01 V2):
 * every write it makes is refused and reported, and the new installation sees none of it.
 */
export async function expectStaleWritesRefused(installations: Installations) {
  const { kit, remove, reinstall, generation, refused } = installations;
  const job = { id: "job", generation: "g" };
  const old = await generation(W1, A1);
  const stale = kit.data(W1, A1, old);
  expect(await stale.put("rows", "before", 1)).toEqual({ ok: true, revision: 1 });

  await remove(W1, A1);
  await kit.purge(W1, A1);
  await reinstall(W1, A1);
  const current = await generation(W1, A1);
  expect(current).not.toBe(old);

  await expect(stale.put("rows", "late", "stale")).rejects.toBeInstanceOf(InstallationRemoved);
  await expect(stale.put("rows", "late", "stale", { expectedRevision: 0 })).rejects.toBeInstanceOf(
    InstallationRemoved,
  );
  await expect(stale.delete("rows", "late")).rejects.toBeInstanceOf(InstallationRemoved);
  await expect(kit.setProgress(W1, A1, job, { done: 1 }, old)).rejects.toBeInstanceOf(
    InstallationRemoved,
  );
  const failure = {
    id: "stale",
    path: "/hook",
    event: "E",
    payload: "stale",
    error: "500",
    failedAt: Date.now(),
  };
  await expect(kit.recordFailure(W1, A1, failure, old)).rejects.toBeInstanceOf(InstallationRemoved);
  expect(refused).toHaveLength(5);
  expect(refused[0]!.message).toMatch(/removed or reinstalled; its write was refused/);

  // The new installation sees nothing the stale handler tried to write.
  const fresh = kit.data(W1, A1, current);
  expect((await fresh.list("rows")).items).toEqual([]);
  expect(await kit.progress(W1, A1, job)).toBeUndefined();
  expect(await kit.failures(W1, A1)).toEqual([]);
  // A handler bound to the new generation writes normally.
  expect(await fresh.put("rows", "now", 2)).toEqual({ ok: true, revision: 1 });
  await kit.setProgress(W1, A1, job, { done: 3 }, current);
  await kit.recordFailure(W1, A1, failure, current);
  expect(await kit.progress(W1, A1, job)).toMatchObject({ done: 3 });
  expect(await kit.failures(W1, A1)).toHaveLength(1);
  expect(refused).toHaveLength(5);
}

/** A failed webhook is kept for 30 days, whichever installation of the database fails next. */
export async function expectOldFailuresForgotten(db?: SqlDatabase) {
  const day = 86_400_000;
  const clock = { now: 1_800_000_000_000 };
  const { kit } = await threeInstallations(db, () => clock.now);
  const fail = (w: string, id: string) =>
    kit.recordFailure(w, A1, {
      id,
      path: "/hook",
      event: "E",
      payload: id,
      error: "500",
      failedAt: clock.now,
    });
  const kept = async (w: string) => (await kit.failures(w, A1)).map(({ id }) => id);
  await fail(W1, "old");
  clock.now += 2 * day;
  await fail(W1, "newer");
  clock.now += 28 * day;
  await fail(W2, "first");
  expect(await kept(W1)).toEqual(["old", "newer"]);
  clock.now += day;
  await fail(W2, "second");
  expect(await kept(W1)).toEqual(["newer"]);
  clock.now += 2 * day;
  await kit.forgetOldFailures();
  expect([await kept(W1), await kept(W2)]).toEqual([[], ["first", "second"]]);
}

/** No read, write, job progress, settings or replay-queue call of one installation reaches another, and purge removes only its own rows. */
export async function expectIsolated({ kit, settings, remove }: Installations) {
  const own = (w: string, a: string) => (key: string) => `${w}/${a}/${key}`;
  const job = { id: "job", generation: "g" };
  for (const [w, a] of identities) {
    const data = kit.data(w, a);
    for (const key of ["a", "x:1", "x:2"]) await data.put("rows", key, own(w, a)(key));
    await kit.recordFailure(w, a, {
      id: own(w, a)("failure"),
      path: "/hook",
      event: "E",
      payload: own(w, a)("hook"),
      error: "500",
      failedAt: Date.now(),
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
  // A write that names a revision does not bring a deleted value back.
  expect(await mine.put("rows", "x:1", "back", { expectedRevision: 1 })).toEqual({ ok: false });
  expect(await mine.get("rows", "x:1")).toBeUndefined();
  const [failure] = await kit.failures(W1, A1);
  for (const [w, a] of neighbours) {
    const data = kit.data(w, a);
    expect(await data.get("rows", "a")).toEqual({ key: "a", value: own(w, a)("a"), revision: 1 });
    expect(await data.get("rows", "x:1")).toMatchObject({ value: own(w, a)("x:1") });
    expect(await data.put("rows", "a", "stale", { expectedRevision: 2 })).toEqual({ ok: false });
    expect(await data.delete("rows", "x:2", { expectedRevision: 2 })).toBe(false);
    expect(await kit.dataVersion(w, a)).toBe(0);
    expect(await kit.progress(w, a, job)).toMatchObject({ done: 7 });
    // Another installation cannot see or clear W1/A1's kept delivery, or count an attempt on it.
    expect(await kit.failedAt(w, a, failure!.id)).toBeUndefined();
    await kit.recordFailure(w, a, { ...failure!, error: "TypeError" });
    await kit.settleFailure(w, a, failure!.id);
  }
  expect(await kit.failures(W1, A1)).toEqual([failure]);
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
