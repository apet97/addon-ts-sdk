// Source and Clockify inputs that the invariant runs hold fixed (the twin admits only some shapes), each varied here
// against values worked out by hand, with a planted change that ignores the input and must fail.
import assert from "node:assert/strict";
import { test } from "node:test";
import type * as Csv from "../src/lib/adapters/csv.js";
import { csvAdapter } from "../src/lib/adapters/csv.js";
import type * as Harvest from "../src/lib/adapters/harvest.js";
import { harvestAdapter } from "../src/lib/adapters/harvest.js";
import type * as PlanModule from "../src/lib/plan.js";
import { suggest } from "../src/lib/plan.js";
import { isRefusal } from "../src/lib/source.js";
import { plantBreaks } from "./plant.js";

/** CSV cost rates, and a person without an email known by name. */
async function checkCsv(adapter: typeof csvAdapter) {
  const read = await adapter.read({
    csv: [
      "person,email,project,notes,start,end,billable,billable_rate,cost_rate",
      "Ann,ann@example.com,Site,A,2026-11-02T09:00Z,2026-11-02T10:00Z,yes,100,40.5",
      "Bob Lee,,Site,B,2026-11-02T11:00Z,2026-11-02T12:00Z,no,,",
    ].join("\n"),
    timeZone: "UTC",
  });
  assert.ok(!isRefusal(read));
  assert.deepEqual(
    read.entries.map((e) => [e.notes, e.personId, e.costRateCents]),
    [
      ["A", "ann@example.com", 4_050],
      ["B", "bob lee", undefined],
    ],
  );
  assert.deepEqual(
    read.people.map((p) => [p.id, p.name, p.email]),
    [
      ["ann@example.com", "Ann", "ann@example.com"],
      ["bob lee", "Bob Lee", undefined],
    ],
  );
}

test("csv: cost rates, and a person without an email known by name", () =>
  checkCsv(csvAdapter));

for (const [why, original, replacement] of [
  [
    "ignores the cost rate column",
    'const costRate = rate(cell("cost_rate"));',
    'const costRate = rate("");',
  ],
  [
    "keys people by email only",
    "const personId = email ? fold(email) : fold(name);",
    "const personId = fold(email);",
  ],
] as const)
  test(`a CSV adapter that ${why} fails the CSV check`, () =>
    plantBreaks<typeof Csv>(
      "lib/adapters/csv.ts",
      original,
      replacement,
      "lib/adapters/csv.ts",
      (planted) => checkCsv(planted.csvAdapter),
    ));

/** Harvest projects named as Clockify will: the client in brackets, and the code on a name already taken. */
async function checkHarvestProjects(adapter: typeof harvestAdapter) {
  const lists: Record<string, object[]> = {
    users: [{ id: 1, first_name: "Ann", last_name: "Lee", email: null }],
    projects: [
      { id: 3, name: "Site", code: null, client: null },
      { id: 1, name: "Site", code: "S1", client: { name: "Acme" } },
      { id: 2, name: "Site", code: "S2", client: { name: "Acme" } },
    ],
    time_entries: [],
  };
  const read = await adapter({
    fetch: async (path) => {
      const key = path.split("?")[0]!.split("/").at(-1)!;
      return Response.json({ [key]: lists[key] ?? [], next_page: null });
    },
  }).read({
    token: "t",
    accountId: "42",
    timeZone: "UTC",
    now: Date.parse("2026-12-01T00:00:00Z"),
  });
  assert.ok(!isRefusal(read));
  assert.deepEqual(
    read.projects.map((p) => [p.id, p.name]),
    [
      ["1", "Site (Acme)"],
      ["2", "Site (Acme) [S2]"],
      ["3", "Site"],
    ],
  );
  assert.deepEqual(
    read.people.map((p) => [p.id, p.name]),
    [["1", "Ann Lee"]],
  );
}

test("harvest: a project's client and code name it as Clockify will", () =>
  checkHarvestProjects(harvestAdapter));

for (const [why, original, replacement] of [
  [
    "leaves the client out of a project's name",
    "const base = project.client?.name",
    "const base = false",
  ],
  [
    "numbers a taken name instead of using the project's code",
    "${project.code || String(seen + 1)}",
    "${String(seen + 1)}",
  ],
] as const)
  test(`a Harvest adapter that ${why} fails the Harvest check`, () =>
    plantBreaks<typeof Harvest>(
      "lib/adapters/harvest.ts",
      original,
      replacement,
      "lib/adapters/harvest.ts",
      (planted) => checkHarvestProjects(planted.harvestAdapter),
    ));

/** The suggested mapping: a person by email before name, and never an archived project. */
async function checkSuggest(suggestWith: typeof suggest) {
  const mapping = suggestWith(
    [
      { id: "ann", name: "Ann", email: "ann@example.com" },
      { id: "bob", name: "Bob Lee" },
    ],
    [
      { id: "site", name: "Site" },
      { id: "old", name: "Old" },
    ],
    [
      {
        id: "u1",
        name: "Ann Smith",
        email: "ANN@example.com",
        status: "ACTIVE",
      },
      { id: "u2", name: "bob  lee", email: "b@example.com", status: "ACTIVE" },
    ],
    [
      { id: "p1", name: "Site", archived: false, members: [] },
      { id: "p2", name: "Old", archived: true, members: [] },
    ],
  );
  assert.deepEqual(mapping.people, { ann: "u1", bob: "u2" });
  assert.deepEqual(mapping.projects, { site: "p1", old: "create" });
}

test("the suggested mapping matches a person by email, then by name, and never an archived project", () =>
  checkSuggest(suggest));

for (const [why, original, replacement] of [
  [
    "matches people by name only",
    "      (person.email &&\n",
    "      (false &&\n",
  ],
  [
    "maps a source project to an archived one",
    "(p) => !p.archived && fold(p.name) === fold(project.name),",
    "(p) => fold(p.name) === fold(project.name),",
  ],
] as const)
  test(`a mapping suggestion that ${why} fails the suggestion check`, () =>
    plantBreaks<typeof PlanModule>(
      "lib/plan.ts",
      original,
      replacement,
      "lib/plan.ts",
      async (planted) => checkSuggest(planted.suggest),
    ));
