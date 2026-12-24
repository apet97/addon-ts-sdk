import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { jobsEnded } from "./job-runs.mjs";
import { memoryCodec } from "./link-pages.mjs";
import { capture, database } from "./probe.mjs";
import { keepLocal, unmet, watchTraffic } from "./traffic.mjs";

/**
 * Runs in a process of its own, in the folder of the project. The add-on gets events about two time entries or two
 * expenses of one person, and this writes how many records it made, as JSON. `look-alikes.mjs` starts it and judges the answer.
 */

const minuteMs = 60_000;
const keyBytes = 32;
/** Noon of a Wednesday, so the entries of the day before are in the same week and month. */
const now = "2026-12-16T12:00:00Z";
/**
 * Work for which an add-on can make a record: a long entry that ends on the next day, and a short one. No start is on a
 * round minute, so one minute later is still in the same hour, quarter and six minutes, and on the same day in each zone.
 */
const work = [
  { start: "2026-12-15T20:02:00Z", minutes: 600 },
  { start: "2026-12-15T09:02:00Z", minutes: 50 },
];
const iso = (at) => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");
/**
 * The records that can look alike. `events` report one that is there. `records` are those of which one is tried after the
 * other, `alike` has the same facts and another text, and `later` differs in one fact, but not in its day: an add-on can
 * make one record for each day on purpose. `row` is the record in the state of the emulator.
 */
const kinds = {
  entry: {
    events: /^(?:NEW_TIME_ENTRY|TIMER_STOPPED|TIME_ENTRY_UPDATED)$/,
    table: "entries",
    records: work.map((each) => ({ ...each, text: "First work" })),
    alike: (entry) => ({ ...entry, text: "Other work" }),
    later: (entry) => ({
      ...entry,
      text: "Other work",
      start: iso(Date.parse(entry.start) + minuteMs),
    }),
    row: ({ start, minutes, text }, { example, state }) => ({
      ...example,
      description: text,
      projectId: state.projects[0].id,
      tagIds: [state.tags[0].id],
      billable: true,
      timeInterval: {
        start,
        end: iso(Date.parse(start) + minutes * minuteMs),
        duration: `PT${minutes}M`,
      },
    }),
  },
  expense: {
    events: /^EXPENSE_(?:CREATED|UPDATED)$/,
    table: "expenses",
    // Cents: a small one, and one that is above each limit that an add-on may have.
    records: [1_250, 1_250_000].map((total) => ({
      total,
      text: "First expense",
    })),
    alike: (expense) => ({ ...expense, text: "Other expense" }),
    later: (expense) => ({
      text: "Other expense",
      total: expense.total + 100,
    }),
    row: ({ total, text }, { state }) => ({
      workspaceId: state.projects[0].workspaceId,
      projectId: state.projects[0].id,
      taskId: null,
      categoryId: state.expenseCategories?.[0]?.id ?? null,
      date: "2026-12-15T00:00:00Z",
      notes: text,
      quantity: 1,
      total,
      billable: true,
      fileId: null,
      locked: false,
    }),
  },
};

export async function main(load, output, { operations, kinds: wanted }) {
  const directory = process.cwd();
  const file = (name) => pathToFileURL(join(directory, name)).href;
  const json = async (name) =>
    JSON.parse(await readFile(join(directory, name), "utf8"));
  const [{ clockifyAddon: target }, manifest] = await Promise.all([
    json("package.json"),
    json("manifest.json"),
  ]);
  keepLocal();
  const [
    { emulateAddon },
    { exampleDeliveries, openTwin },
    { addon },
    { webhookExamples },
  ] = await Promise.all([
    load("@apet97/clockify115-testkit/addon"),
    load("@apet97/clockify-addon-sdk/testing"),
    import(file("src/generated/addon.ts")),
    import(file("src/generated/fixtures.ts")),
  ]);
  const codec =
    target.store === "memory"
      ? await memoryCodec(load)
      : (await import(file("src/generated/codec.ts"))).tokenCodec(
          Buffer.from(
            crypto.getRandomValues(new Uint8Array(keyBytes)),
          ).toString("base64"),
        );
  const storage = await database(target.store, load);
  if (storage.skip)
    return writeFile(output, JSON.stringify({ skip: storage.skip }));
  const hasJobs = Object.keys(addon.definition.jobs ?? {}).length > 0;
  let worlds = 0;

  /**
   * Install the add-on in a new workspace, deliver `event` about each of these records of one kind, and let the scheduled
   * jobs run once. A record that comes twice is one record. Gives the number of records that are there then and that nobody but the
   * add-on made, and whether something went wrong, because such a number says nothing.
   */
  async function recordsAfter({ table, row: rowFor }, records, event) {
    // The code can keep something in memory between two runs, so no run has an ID of another one.
    const world = (++worlds).toString(16).padStart(4, "0");
    const id = (kind, index = 0) =>
      `a11ce${kind}${world}${index.toString(16).padStart(14, "0")}`;
    const userId = id("b");
    const problems = [];
    let clock;
    const traffic = watchTraffic(
      () => clock.requests,
      () => false,
    );
    const { value: twin } = await traffic.during("INSTALLED", () =>
      openTwin({
        addon,
        emulate: (options) => (clock = emulateAddon({ ...options, manifest })),
        emulator: { now, timeZone: "UTC", workspaceId: id("a"), userId },
        // One database serves all runs: to open one takes a second with D1.
        ...(storage.db && { database: async () => ({ db: storage.db }) }),
        transport: traffic.transport,
        env: { codec, onError: (error) => problems.push(String(error)) },
      }),
    );
    const { state } = clock;
    const rows = () => Object.values(state).filter(Array.isArray).flat();
    const settle = async () => hasJobs && jobsEnded(storage.db);
    try {
      // The add-on would also work on the entries that every emulator starts with.
      const [example] = state.entries.splice(0);
      const known = new Set(rows().map((row) => row.id));
      const rowOf = new Map();
      for (const record of records) {
        if (rowOf.has(record)) continue;
        const row = {
          ...rowFor(record, { example, state }),
          id: id("e", rowOf.size),
          userId,
        };
        known.add(row.id);
        // What comes again is the event as it was, also when the add-on has changed the entry since.
        rowOf.set(record, { row, reported: structuredClone(row) });
      }
      const { calls } = await traffic.during("the events", async () => {
        for (const record of records) {
          const { row, reported } = rowOf.get(record);
          if (!state[table].includes(row)) state[table].push(row);
          if (!event) continue;
          const { payload: named } = exampleDeliveries(
            event.event,
            event.payload,
            { [table]: [reported] },
          ).at(-1);
          // A delivery about an expense holds the whole expense, and "" for the receipt that it does not have.
          const payload =
            table === "expenses"
              ? {
                  ...named,
                  ...reported,
                  fileId: "",
                  ...("expenseId" in named && { expenseId: reported.id }),
                }
              : named;
          const { ok, status } = await clock.sendWebhook(
            event.event,
            { ...payload, workspaceId: clock.workspaceId },
            { path: event.path },
          );
          if (!ok) problems.push(`${event.event} answered ${status}`);
          await settle();
        }
        await twin.runSchedules();
        await settle();
      });
      const missing = unmet(calls);
      if (missing) problems.push(missing);
      return {
        made: calls.some(
          ({ operation, ok }) => ok && operations.includes(operation),
        ),
        count: rows().filter((row) => !known.has(row.id)).length,
        problems,
      };
    } finally {
      // Else the schedules of the next run would start the jobs of this workspace too.
      await clock.sendLifecycle("DELETED");
      await twin.close();
    }
  }

  const trials = [];
  const logs = capture();
  try {
    for (const name of wanted) {
      const kind = kinds[name];
      const events = webhookExamples.filter(({ event }) =>
        kind.events.test(event),
      );
      for (const record of kind.records)
        for (const event of events.length ? events : [undefined]) {
          const after = (...records) => recordsAfter(kind, records, event);
          const first = await after(record);
          trials.push({
            kind: name,
            event: event?.event,
            first,
            ...(first.made && {
              equal: await after(record, { ...record }),
              again: await after(record, record),
              alike: await after(record, kind.alike(record)),
              later: await after(record, kind.later(record)),
            }),
          });
        }
    }
  } finally {
    logs.restore();
    await storage.close?.();
  }
  await writeFile(output, JSON.stringify({ trials }));
}
