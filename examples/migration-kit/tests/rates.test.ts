import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  DataItem,
  JsonValue,
  WorkspaceData,
} from "@apet97/clockify-addon-sdk/define";
import type {
  Destination,
  DestProject,
  EntryBody,
  ListedEntry,
} from "../src/lib/clockify.js";
import type { JobRow } from "@apet97/clockify-addon-sdk/jobs";
import type * as Engine from "../src/lib/engine.js";
import type * as PlanModule from "../src/lib/plan.js";
import { reconcile, runImport, type EngineRuntime } from "../src/lib/engine.js";
import { plantBreaks } from "./plant.js";
import { buildPlan, Grouper, preImportRates } from "../src/lib/plan.js";
import type { SourceEntry } from "../src/lib/source.js";
import type { Migration } from "../src/lib/store.js";

/**
 * Historical rates against a model of Clockify's rate rule: a new billable entry takes its project member's hourly rate
 * and every entry its cost rate. The twin does not admit billable entries or rate writes for members other than the
 * owner, so these tests run the same engine against this small model.
 */
function rateModel(project: DestProject) {
  const members = new Map(project.members.map((m) => [m.userId, { ...m }]));
  const entries: (EntryBody & { id: string; hourly: number; cost: number })[] =
    [];
  const writes: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const destination: Destination = {
    async createEntry(body, signal) {
      signals.push(signal);
      const member = members.get(body.userId);
      const id = `e${entries.length + 1}`;
      entries.push({
        ...body,
        id,
        hourly: body.billable ? (member?.hourlyCents ?? 0) : 0,
        cost: member?.costCents ?? 0,
      });
      return { status: "created", value: { id } };
    },
    findEntry: async () => undefined,
    createProject: () =>
      Promise.reject(new Error("No project is created here.")),
    findProject: async () => undefined,
    projects: async () => [{ ...project, members: [...members.values()] }],
    async setMemberRates(projectId, userId, rates) {
      const member = members.get(userId)!;
      if (rates.hourlyCents !== null) member.hourlyCents = rates.hourlyCents;
      if (rates.costCents !== null) member.costCents = rates.costCents;
      writes.push(`${rates.hourlyCents}/${rates.costCents}`);
    },
  };
  return { destination, entries, writes, members, signals };
}

function memoryData(): WorkspaceData {
  const items = new Map<string, { value: JsonValue; revision: number }>();
  return {
    async get<T>(collection: string, key: string) {
      const item = items.get(`${collection}/${key}`);
      return (
        item &&
        ({
          key,
          value: item.value as T,
          revision: item.revision,
        } as DataItem<T>)
      );
    },
    async put(collection, key, value, options) {
      const id = `${collection}/${key}`;
      const revision = items.get(id)?.revision ?? 0;
      if (
        options?.expectedRevision !== undefined &&
        options.expectedRevision !== revision
      )
        return { ok: false };
      items.set(id, { value, revision: revision + 1 });
      return { ok: true, revision: revision + 1 };
    },
    async delete(collection, key) {
      return items.delete(`${collection}/${key}`);
    },
    async list() {
      return { items: [] };
    },
  };
}

const USER = "u1";
const PROJECT: DestProject = {
  id: "p1",
  name: "Client work",
  archived: false,
  members: [
    { userId: USER, active: true, hourlyCents: 4_000, costCents: null },
  ],
};

function entry(
  id: string,
  date: string,
  billable: boolean,
  rate?: number,
  cost?: number,
): SourceEntry {
  return {
    id,
    personId: "h1",
    projectId: "hp1",
    notes: id,
    date,
    start: `${date}T09:00:00Z`,
    end: `${date}T10:00:00Z`,
    billable,
    ...(rate !== undefined && { billableRateCents: rate }),
    ...(cost !== undefined && { costRateCents: cost }),
  };
}

const ENTRIES = [
  entry("jan", "2026-01-05", true, 5_000, 2_000),
  entry("feb", "2026-02-05", true, 6_000, 2_500),
  entry("mar", "2026-03-05", false, undefined, 2_000),
  entry("apr", "2026-04-05", true, 5_000, 2_000),
];

async function run(project: DestProject) {
  const model = rateModel(project);
  const plan = buildPlan({
    entries: ENTRIES,
    people: [{ id: "h1", name: "Harvest person" }],
    projects: [{ id: "hp1", name: "Client work" }],
    mapping: {
      revision: 1,
      people: { h1: USER },
      projects: { hp1: project.id },
    },
    users: [
      { id: USER, name: "Member", email: "m@example.com", status: "ACTIVE" },
    ],
    destProjects: [project],
    receipts: new Map(),
    migrationId: "m1",
  });
  assert.deepEqual(plan.blockers, []);
  const migration = {
    id: "m1",
    source: "harvest",
    accountId: "42",
    preRates: preImportRates(plan, [project]),
  } as Migration;
  // A stand-in for the job context: each row key is sent once and its outcome kept.
  const outcomes = new Map<string, JobRow>();
  const given: AbortSignal[] = [];
  const runtime: EngineRuntime = {
    storage: memoryData(),
    jobs: { rows: async () => [...outcomes.values()] },
    now: () => 0,
    fence: async () => undefined,
    sleep: async () => undefined,
    progress: async () => undefined,
    async processRow({ rowKey, marker, send }) {
      const known = outcomes.get(rowKey);
      if (known?.status === "created") return known;
      const { signal } = new AbortController();
      given.push(signal);
      const sent = await send(marker, { signal });
      assert.equal(sent.status, "created", "The rate model creates every row.");
      const row = {
        subjectId: "s",
        generation: "g",
        rowKey,
        marker,
        owner: null,
        updatedAt: 0,
        status: "created",
        targetId: (sent as { value: { id: string } }).value.id,
      } as const;
      outcomes.set(rowKey, row);
      return row;
    },
    releaseRow: async (rowKey) => outcomes.delete(rowKey),
    getRow: async (rowKey) => outcomes.get(rowKey),
  };
  const result = await runImport(runtime, model.destination, migration, plan);
  assert.equal(result.status, "imported");
  return { ...model, runtime, plan, migration, given };
}

test("rate periods group by rate pair whatever the order, and a non-billable row joins its cost's period", () => {
  const grouper = new Grouper();
  assert.deepEqual(
    [
      grouper.add(true, 5_000, 2_000),
      grouper.add(true, 6_000, 2_500),
      grouper.add(false, 0, 2_000),
      grouper.add(true, 5_000, 2_000),
    ],
    [0, 1, 0, 0],
  );
});

test("each entry carries its historical rate, and the member's rate before the import is restored", async () => {
  const model = await run(PROJECT);
  const rates = Object.fromEntries(
    model.entries.map((e) => [e.description, [e.hourly, e.cost]]),
  );
  assert.deepEqual(rates, {
    jan: [5_000, 2_000],
    mar: [0, 2_000],
    apr: [5_000, 2_000],
    feb: [6_000, 2_500],
  });
  assert.equal(
    model.members.get(USER)?.hourlyCents,
    4_000,
    "The hourly rate before the import is back.",
  );
  assert.equal(
    model.members.get(USER)?.costCents,
    2_000,
    "Without an earlier cost rate, the latest source cost stays.",
  );
});

test("each create gets the send signal of its row, so a lost lease ends the write", async () => {
  const model = await run(PROJECT);
  assert.equal(model.signals.length, ENTRIES.length);
  assert.deepEqual(model.signals, model.given);
});

test("a member without a rate before the import keeps the latest source rate", async () => {
  const model = await run({
    ...PROJECT,
    members: [
      { userId: USER, active: true, hourlyCents: null, costCents: null },
    ],
  });
  assert.equal(model.members.get(USER)?.hourlyCents, 5_000);
  assert.deepEqual(model.writes.at(-1), "5000/2000");
});

/** The preview's blockers for the rate rows on a project with these members. */
function rateBlockers(
  members: DestProject["members"],
  buildPlanWith: typeof buildPlan = buildPlan,
) {
  return buildPlanWith({
    entries: ENTRIES,
    people: [{ id: "h1", name: "Harvest person" }],
    projects: [{ id: "hp1", name: "Client work" }],
    mapping: {
      revision: 1,
      people: { h1: USER },
      projects: { hp1: PROJECT.id },
    },
    users: [
      { id: USER, name: "Member", email: "m@example.com", status: "ACTIVE" },
    ],
    destProjects: [{ ...PROJECT, members }],
    receipts: new Map(),
    migrationId: "m1",
  }).blockers.map((b) => b.code);
}

/** A member who left the project can't take rates either. */
async function checkInactiveMember(buildPlanWith: typeof buildPlan) {
  assert.deepEqual(
    rateBlockers([{ ...PROJECT.members[0]!, active: false }], buildPlanWith),
    ["RATE_MEMBER"],
  );
  assert.deepEqual(rateBlockers(PROJECT.members, buildPlanWith), []);
}

test("rates for a member whose project membership is inactive block the preview", () =>
  checkInactiveMember(buildPlan));

test("a preview that takes an inactive project member for an active one fails the membership check", () =>
  plantBreaks<typeof PlanModule>(
    "lib/plan.ts",
    "m.userId === stream.userId && m.active)",
    "m.userId === stream.userId)",
    "lib/plan.ts",
    (planted) => checkInactiveMember(planted.buildPlan),
  ));

test("rates on a project without the member block the preview", () => {
  const plan = buildPlan({
    entries: ENTRIES,
    people: [{ id: "h1", name: "Harvest person" }],
    projects: [{ id: "hp1", name: "Client work" }],
    mapping: {
      revision: 1,
      people: { h1: USER },
      projects: { hp1: PROJECT.id },
    },
    users: [
      { id: USER, name: "Member", email: "m@example.com", status: "ACTIVE" },
    ],
    destProjects: [{ ...PROJECT, members: [] }],
    receipts: new Map(),
    migrationId: "m1",
  });
  assert.deepEqual(
    plan.blockers.map((b) => b.code),
    ["RATE_MEMBER"],
  );
});

/**
 * The final check reads each written entry back from Clockify: person, times, billable flag and hourly rate. The twin
 * only admits non-billable rows, so here the rate model's entries are read back, first as written, then with one
 * field of the January entry changed in Clockify, against totals worked out by hand: 4 h, and 1 h each at 50, 60 and
 * 50 per hour billable.
 */
async function checkFinal(reconcileWith: typeof reconcile) {
  const done = await run(PROJECT);
  const check = (change: (entry: ListedEntry) => ListedEntry = (e) => e) =>
    reconcileWith(done.runtime, done.migration, done.plan, async (id) => {
      const e = done.entries.find((item) => item.id === id)!;
      const listed: ListedEntry = {
        id,
        userId: e.userId,
        description: e.description,
        projectId: e.projectId,
        billable: e.billable,
        hourlyRate: { amount: e.hourly },
        timeInterval: { start: e.start, end: e.end },
      };
      return e.description === "jan" ? change(listed) : listed;
    });
  const asWritten = { seconds: 4 * 3_600, billableCents: 16_000 };
  const same = await check();
  assert.equal(same.status, "passed");
  assert.deepEqual([same.expected, same.actual], [asWritten, asWritten]);
  for (const [field, change, actual] of [
    ["person", (e: ListedEntry) => ({ ...e, userId: "u2" }), asWritten],
    [
      "entry",
      (e: ListedEntry) => ({
        ...e,
        timeInterval: { ...e.timeInterval, end: "2026-01-05T10:30:00Z" },
      }),
      { seconds: 4.5 * 3_600, billableCents: 18_500 },
    ],
    [
      "billable",
      (e: ListedEntry) => ({ ...e, billable: false }),
      { ...asWritten, billableCents: 11_000 },
    ],
    [
      "rate",
      (e: ListedEntry) => ({ ...e, hourlyRate: { amount: 4_000 } }),
      { ...asWritten, billableCents: 15_000 },
    ],
  ] as const) {
    const found = await check(change);
    assert.equal(found.status, "failed", field);
    assert.deepEqual(
      found.issues.map((issue) => issue.field),
      [field],
      field,
    );
    assert.deepEqual(found.actual, actual, field);
  }
}

test("the final check compares the person, times, billable flag and hourly rate Clockify shows", () =>
  checkFinal(reconcile));

for (const [ignored, original, replacement] of [
  [
    "the person",
    "    if (entry.userId && entry.userId !== row.userId)",
    "    if (false)",
  ],
  [
    "the times",
    'const end = entry.timeInterval?.end ?? "";',
    "const end = source.end;",
  ],
  [
    "the billable flag",
    "        entry.billable && start && end",
    "        source.billable && start && end",
  ],
  [
    "the hourly rate",
    "    const hourly = hourlyOf(entry);",
    "    const hourly = undefined as number | undefined;",
  ],
] as const)
  test(`a final check that ignores ${ignored} Clockify shows fails the final-check test`, () =>
    plantBreaks<typeof Engine>(
      "lib/engine.ts",
      original,
      replacement,
      "lib/engine.ts",
      (planted) => checkFinal(planted.reconcile),
    ));
