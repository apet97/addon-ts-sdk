import { spawn } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { format } from "prettier";
import { checkAddonReadiness, checkAddonScopes, generateFromSpec } from "create-clockify-addon";
import { recipeProjects } from "../../scripts/agent-docs.mjs";

// Each test runs a recipe's own code in a generated project against the emulator, in a child process.
const timeoutMs = 300_000;
const projects = recipeProjects() as Record<string, Record<string, string>>;

// The tests run at the same time, and the global onTestFinished cannot tell which of them calls it.
const directories: string[] = [];
afterAll(() =>
  Promise.all(directories.map((directory) => rm(directory, { recursive: true, force: true }))),
);

/**
 * Write the recipe's project, with this test beside its generated tests. `written` holds the handlers that the recipe
 * leaves as stubs, by file.
 */
async function recipe(name: string, test = "", written: Record<string, string> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "recipe-"));
  directories.push(directory);
  const project = projects[name]!;
  const spec = JSON.parse(project["addon.spec.json"]!) as never;
  await generateFromSpec({ directory, spec });
  const files = Object.entries(project).filter(([file]) => file.startsWith("src/handlers/"));
  const own = Object.entries(written).map(
    ([file, text]) => [`src/handlers/${file}`, text] as const,
  );
  for (const [file, text] of [...files, ...own, ["tests/recipe.test.ts", test] as const])
    await writeFile(join(directory, file), await format(text, { parser: "typescript" }));
  // The recipe with a form asks for this step: such a page needs no generated button.
  await generateFromSpec({ directory });
  await symlink(
    resolve(import.meta.dirname, "../../node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
  return directory;
}

const run = (directory: string, ...args: string[]) =>
  new Promise<{ status: number | null; output: string }>((done) => {
    const child = spawn("npm", ["run", "--silent", ...args], {
      cwd: directory,
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined },
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => (output += String(chunk)));
    child.on("close", (status) => done({ status, output }));
  });

/** The project's type check, its scope check, lint and tests, the generated ones included. */
async function passes(directory: string) {
  const results = await Promise.all(
    [["typecheck"], ["spec:check", "--", "--strict"], ["lint"], ["test"]].map((args) =>
      run(directory, ...args),
    ),
  );
  for (const { status, output } of results) expect(status, output).toBe(0);
}

const imports = `import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";
`;

it("each recipe passes the creator's own check", { timeout: timeoutMs }, async () => {
  for (const name of Object.keys(projects)) {
    const { findings } = await checkAddonScopes({ directory: await recipe(name) });
    // A recipe shows some handlers as the generated stub.
    expect(
      findings.filter(({ stub }) => !stub),
      name,
    ).toEqual([]);
  }
});

it(
  "the add-on at the head of the skill serves its two routes at the paths of its spec",
  { timeout: timeoutMs },
  async () => {
    await passes(
      await recipe(
        "first",
        `${imports}
test("a view and an action at one path, each with its status", async (t) => {
  const twin = await startTwin(t);
  const made = await twin.call("/api/tags", { method: "POST", body: { name: "Travel" } });
  assert.equal(made.status, 201);
  assert.equal(made.body.name, "Travel");
  const list = await twin.call("/api/tags");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.tags.at(-1), made.body);
});
`,
      ),
    );
  },
);

describe("the recipes about records and people", () => {
  it.concurrent(
    "webhook-handler.md follows a new, a late, a split, a restored and a deleted entry",
    async () => {
      const directory = await recipe(
        "webhook",
        `${imports}import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
async function start(t: Parameters<typeof startTwin>[0]) {
  const twin = await startTwin(t);
  const { clock, db, user } = twin;
  return {
    ...twin,
    table: async () => {
      const rows = await db!.run(sql("SELECT entry_id, start_at, end_at FROM seen_entries ORDER BY start_at"));
      return rows.map((row) => [row.entry_id, row.start_at, row.end_at]);
    },
    add: async (start: string, end?: string) =>
      (await user("POST", "/time-entries", { start, ...(end && { end }), description: "Work" })).body.id as string,
    held: (id: string) => clock.state.entries.find((entry) => entry.id === id)!,
    /** Send an event about an entry with the body that Clockify's recorded deliveries have. */
    send: async (event: string, id: string, entry = clock.state.entries.find((row) => row.id === id)!) => {
      const { taskId, tagIds, ...fields } = entry;
      const ids = event === "TIME_ENTRY_SPLIT" ? { taskId, tagIds } : {};
      const body = { ...fields, ...ids, id, hourlyRate: null, costRate: null, customFieldValues: [], isLocked: false, task: null, tags: [] };
      return (await clock.sendWebhook(event, body)).status;
    },
  };
}
const nine = "2026-11-02T09:00:00Z", ten = "2026-11-02T10:00:00Z", one = "2026-11-02T13:00:00Z";
const SECOND = "00000000000000000000beef";

for (const [name, end, events] of [
  ["a finished entry", one, ["TIME_ENTRY_UPDATED", "TIME_ENTRY_SPLIT", "NEW_TIME_ENTRY"]],
  ["a running timer", undefined, ["TIME_ENTRY_UPDATED", "NEW_TIME_ENTRY", "TIME_ENTRY_SPLIT"]],
] as const)
  test("the table has both parts after a split of " + name, async (t) => {
    const { clock, table, add, held, send } = await start(t);
    const id = await add(nine, end);
    // What Clockify does in a split: the first part keeps the ID and gets an end, the second part is a new entry.
    const first = held(id);
    clock.state.entries.push({ ...structuredClone(first), id: SECOND, timeInterval: { start: ten, end: end ?? null, duration: null } });
    first.timeInterval = { start: nine, end: ten, duration: "PT1H" };
    // The recipe does not subscribe to TIME_ENTRY_SPLIT: the other two events are enough.
    for (const event of events)
      if (event !== "TIME_ENTRY_SPLIT") assert.equal(await send(event, event === "NEW_TIME_ENTRY" ? SECOND : id), 204);
    assert.deepEqual(await table(), [[id, nine, ten], [SECOND, ten, end ?? null]]);
  });

test("a deleted entry leaves the table, and an undo brings it back once", async (t) => {
  const { clock, table, add, held, send } = await start(t);
  const id = await add(nine, ten);
  const entry = structuredClone(held(id));
  clock.state.entries.splice(clock.state.entries.indexOf(held(id)), 1);
  // An older update arrives after the deletion. The emulator answers 400 for an ID that it does not hold.
  assert.equal(await send("TIME_ENTRY_UPDATED", id, entry), 204);
  assert.deepEqual(await table(), []);
  clock.state.entries.push(entry);
  // The undo sends NEW_TIME_ENTRY with the old ID, also when the add-on never saw the deletion.
  for (let sent = 0; sent < 2; sent++) assert.equal(await send("NEW_TIME_ENTRY", id), 204);
  assert.deepEqual(await table(), [[id, nine, ten]]);
});

for (const status of [404, 400] as const)
  test("a new entry that Clockify does not show yet is not lost after " + status, async (t) => {
    const { clock, table, add } = await start(t);
    const late = (remaining: number) => clock.inject({ kind: "not-visible", resource: "timeEntries", status, remaining, caller: "addon" });
    const last = () => clock.events.at(-1)!;
    late(1);
    const soon = await add(nine, ten);
    assert.equal(last().attempts.length, 1);
    assert.deepEqual(await table(), [[soon, nine, ten]]);
    // Longer than the handler waits: the delivery fails, and Clockify sends it again.
    late(5);
    const later = await add(ten, one);
    assert.equal(last().status, "RETRYING");
    await clock.advance(60_000);
    assert.equal(last().status, "SUCCEEDED");
    assert.deepEqual(await table(), [[soon, nine, ten], [later, ten, one]]);
  });`,
      );
      await passes(directory);
      // The audit's example deliveries name a record that the emulator holds, so the handler finds it.
      const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
      expect(checks.find(({ id }) => id === "webhooks")).toMatchObject({ status: "pass" });
    },
    timeoutMs,
  );

  it.concurrent(
    "import-job.md follows moved, shortened and repeated events, and leaves what a person changed",
    async () => {
      const directory = await recipe(
        "sync",
        `import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import manifest from "../manifest.json" with { type: "json" };

type Occurrence = { uid: string; originalStart?: string; title: string; start: string; end: string };
const NOW = "2026-11-02T06:00:00Z";
const event = (uid: string, start: string, end: string, originalStart?: string): Occurrence =>
  ({ uid, title: uid, start, end, originalStart });

async function office(t: TestContext) {
  let read = 0;
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(NOW) });
  const clock = emulateAddon({ manifest, now: NOW, decisions: "model", handler: (request: Request) => fetch(server.url + new URL(request.url).pathname, request) } as never);
  const server = await serve(addon, {
    env: {}, port: 0, publicOrigin: manifest.baseUrl, parentOrigin: "https://app.clockify.me",
    publicKey: clock.publicKeyPem, fetch: send, databasePath: ":memory:", allowEphemeralStorage: true,
    codec: tokenCodec(Buffer.alloc(32, 1).toString("base64")), schedule: "manual",
  });
  t.after(async () => { await server.close(); await clock.close(); });
  const db = server.addon.stores.db!;
  const stopped = () => Promise.reject(new Error("The process has stopped."));
  let next: { method: string; what: "refuse" | "stop" } | undefined;
  async function send(input: string | URL | Request, init?: RequestInit) {
    const what = next?.method === (init?.method ?? (input as Request).method) ? next.what : undefined;
    if (what) next = undefined;
    if (what === "refuse") return Response.json({ code: 501, message: "You can't delete this entry." }, { status: 400 });
    const answer = await clock.fetch(input, init);
    if (what === "stop") Object.assign(db, { atomic: stopped, run: stopped });
    return answer;
  }
  /** Clockify refuses the next request with this method, or the process stops after it, before the job stores the outcome. */
  const fault = async <T>(method: string, what: "refuse" | "stop", work: () => Promise<T>) => {
    const { atomic, run } = db;
    next = { method, what };
    return work().finally(() => Object.assign(db, { atomic, run }));
  };
  clock.state.entries.length = 0;
  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
  const workspace = clock.backendUrl + "/workspaces/" + clock.workspaceId + "/time-entries";
  const entries = () => clock.state.entries
    .map((entry) => { const { start, end } = entry.timeInterval as { start: string; end: string }; return [entry.description, start.slice(5, 16), end.slice(5, 16)].join(" "); }).sort();
  /** Set the calendar and run the job, as the schedule does an hour later. */
  const follow = (...occurrences: Occurrence[]) => run({ occurrences });
  const undo = () => run({ occurrences: [third, fifth], undone: true });
  const run = async (source: { occurrences: Occurrence[]; undone?: boolean; timeZone?: string }) => {
    const calendar = JSON.stringify({ userId: clock.userId, timeZone: "UTC", ...source });
    // What ctx.storage.put("source", "calendar", …) writes.
    await db.run(sql("INSERT INTO clockify_addon_data (workspace_id, addon_id, collection, item_key, value_json, revision, updated_at) VALUES (?, ?, 'source', 'calendar', ?, 1, 0) ON CONFLICT DO UPDATE SET value_json = excluded.value_json", [clock.workspaceId, clock.addonId, calendar]));
    t.mock.timers.setTime(Date.parse(NOW) + ++read * 65 * 60_000);
    await clock.advance(65 * 60_000);
    const [outcome] = await server.addon.runSchedules();
    assert.equal(outcome!.status, "started");
    const done = await (outcome as { completion: Promise<{ status: string; result?: unknown }> }).completion;
    assert.equal(done.status, "succeeded", JSON.stringify(done));
    return (done as { result: { created: number; updated: number; removed: number; left: number; deleted: number; held: number; theirs: number; unresolved: number } }).result;
  };
  const find = (title: string, time = "") => clock.state.entries.find((entry) => entry.description === title && (entry.timeInterval as { start: string }).start.includes(time))!.id as string;
  const person = async (method: string, path: string, body?: unknown) => {
    const { ok, status } = await clock.fetch(workspace + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    assert.ok(ok, String(status));
  };
  return { clock, entries, follow, run, undo, find, person, fault };
}

test("the entries follow the calendar", async (t) => {
  const { entries, follow, find, person } = await office(t);
  const trip = event("trip", "2026-11-03T20:00:00Z", "2026-11-05T10:00:00Z");
  const monday = event("standup", "2026-11-04T09:00:00Z", "2026-11-04T09:30:00Z", "2026-11-04T09:00:00Z");
  // The next occurrence of the series, which a person moved to the same day.
  const moved = event("standup", "2026-11-04T15:00:00Z", "2026-11-04T15:30:00Z", "2026-11-05T09:00:00Z");
  const first = ["standup 11-04T09:00 11-04T09:30", "standup 11-04T15:00 11-04T15:30", "trip 11-03T20:00 11-04T00:00", "trip 11-04T00:00 11-05T00:00", "trip 11-05T00:00 11-05T10:00"];
  await follow(trip, monday, moved);
  assert.deepEqual(entries(), first);
  await follow(trip, monday, moved);
  assert.deepEqual(entries(), first);

  // The trip starts a day later, and becomes shorter: two days are left.
  const later = { ...trip, start: "2026-11-04T20:00:00Z" };
  await follow(later, monday, moved);
  assert.deepEqual(entries(), [first[0], first[1], "trip 11-04T20:00 11-05T00:00", "trip 11-05T00:00 11-05T10:00"]);

  // A person shortens one entry and deletes another. The calendar changes both, and then loses them.
  await person("PUT", "/" + find("standup", "T09:00"), { start: "2026-11-04T09:00:00Z", end: "2026-11-04T09:10:00Z", description: "standup" });
  await person("DELETE", "/" + find("standup", "T15:00"));
  const mine = ["standup 11-04T09:00 11-04T09:10", "trip 11-04T20:00 11-05T00:00", "trip 11-05T00:00 11-05T10:00"];
  const longer = { ...monday, end: "2026-11-04T10:00:00Z" };
  assert.equal((await follow(later, longer, { ...moved, end: "2026-11-04T16:00:00Z" })).left, 2);
  assert.deepEqual(entries(), mine);
  assert.equal((await follow(later)).left, 2);
  assert.deepEqual(entries(), mine);
  await follow();
  assert.deepEqual(entries(), [mine[0]]);
});

const third = event("mtg", "2026-11-03T09:00:00Z", "2026-11-03T10:00:00Z");
const fifth = event("mtg", "2026-11-05T09:00:00Z", "2026-11-05T10:00:00Z");

test("an event that nobody changed moves to another day with its entry", async (t) => {
  const { clock, entries, follow, find } = await office(t);
  await follow(third);
  const id = find("mtg");
  const entry = clock.state.entries.find((held) => held.id === id)!;
  entry.billable = true;
  await follow(fifth);
  assert.deepEqual(entries(), ["mtg 11-05T09:00 11-05T10:00"]);
  assert.deepEqual([find("mtg"), clock.state.entries[0]!.billable], [id, true]);
  // The piece is stored at its new place.
  assert.equal((await follow()).removed, 1);
  assert.deepEqual(entries(), []);
});

test("a series that moves is not booked twice, also when a person changed or deleted an entry of it", async (t) => {
  const { entries, follow, find, person } = await office(t);
  const at = (day: string, hour = "09") => {
    const start = \`2026-11-\${day}T\${hour}\`;
    return event("standup", start + ":00:00Z", start + ":30:00Z", start + ":00:00Z");
  };
  await follow(at("03"), at("05"), at("07"), at("09"));
  await person("PUT", "/" + find("standup", "-05T"), { start: "2026-11-05T09:00:00Z", end: "2026-11-05T09:10:00Z", description: "standup" });
  await person("DELETE", "/" + find("standup", "-07T"));
  const theirs = "standup 11-05T09:00 11-05T09:10";
  // The whole series moves to another hour. Then all but the first event move to the next day.
  for (const [source, own] of [
    [[at("03", "14"), at("05", "14"), at("07", "14"), at("09", "14")], ["standup 11-03T14:00 11-03T14:30", theirs, "standup 11-09T14:00 11-09T14:30"]],
    [[at("03", "14"), at("06", "14"), at("08", "14"), at("10", "14")], ["standup 11-03T14:00 11-03T14:30", theirs, "standup 11-10T14:00 11-10T14:30"]],
  ] as const)
    for (let run = 0; run < 2; run++) {
      const { created, removed, left, deleted, held } = await follow(...source);
      assert.deepEqual({ created, removed, left, deleted, held }, { created: 0, removed: 0, left: 2, deleted: 1, held: 0 });
      assert.deepEqual(entries(), own);
    }
});

test("an event is not booked twice when it moves away from an entry that a person changed or deleted", async (t) => {
  const { entries, follow, find, person } = await office(t);
  const other = { ...third, uid: "call", title: "call" };
  await follow(third, other);
  await person("PUT", "/" + find("mtg"), { start: third.start, end: third.end, description: "mtg with Acme" });
  await person("DELETE", "/" + find("call"));
  for (let run = 0; run < 2; run++) {
    const { created, left, held } = await follow(fifth, { ...fifth, uid: "call", title: "call" });
    assert.deepEqual({ created, left, held }, { created: 0, left: 2, held: 0 });
  }
  assert.deepEqual(entries(), ["mtg with Acme 11-03T09:00 11-03T10:00"]);
});

test("an event is not booked twice when it is postponed after its day", async (t) => {
  const { clock, entries, follow } = await office(t);
  const today = event("mtg", "2026-11-02T09:00:00Z", "2026-11-02T10:00:00Z");
  const long = event("trip", "2026-11-02T09:00:00Z", "2026-11-04T10:00:00Z");
  await follow(today, long);
  for (let hour = 0; hour < 24; hour++) await follow(today, long);
  assert.equal(new Date(clock.now()).toISOString().slice(0, 10), "2026-11-03");
  const { created, held } = await follow(fifth, { ...long, end: "2026-11-05T10:00:00Z" });
  // The trip still covers yesterday, so its new day is not a move.
  assert.deepEqual({ created, held }, { created: 1, held: 1 });
  assert.deepEqual(entries().filter((entry) => entry.startsWith("mtg")), ["mtg 11-02T09:00 11-02T10:00"]);
});

test("an equal entry that the person made stays theirs", async (t) => {
  const { entries, follow, person } = await office(t);
  await person("POST", "", { start: third.start, end: third.end, description: "mtg" });
  const { created, theirs } = await follow(third);
  assert.deepEqual({ created, theirs }, { created: 0, theirs: 1 });
  assert.equal((await follow()).removed, 0);
  assert.deepEqual(entries(), ["mtg 11-03T09:00 11-03T10:00"]);
});

test("an entry whose create lost its answer is found again and followed", async (t) => {
  const { clock, entries, follow } = await office(t);
  clock.inject({ kind: "disconnect-after-write", operation: "timeEntries.createForUser", remaining: 1 });
  assert.equal((await follow(third)).unresolved, 1);
  const { created, theirs, left } = await follow(third);
  assert.deepEqual({ created, theirs, left }, { created: 0, theirs: 0, left: 0 });
  assert.equal(entries().length, 1);
  assert.equal((await follow()).removed, 1);
  assert.deepEqual(entries(), []);
});

test("an entry that a person edits after its create lost the answer is not booked twice", async (t) => {
  const { clock, entries, follow, undo, find, person } = await office(t);
  const call = { ...fifth, uid: "call", title: "call" };
  const other = { ...third, uid: "other", title: "other" };
  const edits = [
    { start: third.start, end: third.end, description: "mtg with Ann" },
    { start: "2026-11-03T09:15:00Z", end: third.end, description: "mtg" },
  ];
  for (const edit of edits) {
    clock.inject({ kind: "disconnect-after-write", operation: "timeEntries.createForUser", remaining: 1 });
    assert.equal((await follow(third)).unresolved, 1);
    await person("PUT", "/" + find("mtg"), edit);
    const theirs = entries();
    // Each run names it again, also when the event moves, and the other events go on.
    for (const [mtg, created] of [[third, 1], [third, 0], [fifth, 0]] as const) {
      const run = await follow(mtg, call, other);
      assert.deepEqual([run.created, run.unresolved], [created * 2, 1]);
    }
    assert.equal(entries().length, 3);
    // An undo takes back the others and leaves the entry of the person.
    const undone = await undo();
    assert.deepEqual([undone.removed, undone.unresolved], [2, 1]);
    assert.deepEqual(entries(), theirs);
    // The person deletes it: the event gets an entry again.
    await person("DELETE", "/" + clock.state.entries[0]!.id);
    assert.equal((await follow(third)).created, 1);
    assert.deepEqual(entries(), ["mtg 11-03T09:00 11-03T10:00"]);
    assert.equal((await undo()).removed, 1);
  }
});

test("an entry without a title is not taken for the one of an untitled event", async (t) => {
  const { clock, entries, follow, find, person } = await office(t);
  const untitled = { ...third, title: "" };
  clock.inject({ kind: "disconnect-after-write", operation: "timeEntries.createForUser", remaining: 1 });
  assert.equal((await follow(untitled)).unresolved, 1);
  await person("DELETE", "/" + find(""));
  await person("POST", "", { start: "2026-11-03T14:00:00Z", end: "2026-11-03T15:00:00Z", description: "" });
  const { created, unresolved } = await follow(untitled);
  assert.deepEqual([created, unresolved, entries().length], [1, 0, 2]);
});

test("a person who adds the missing entry beside other work gives it to the import", async (t) => {
  const { clock, entries, follow, undo, find, person } = await office(t);
  clock.inject({ kind: "disconnect-after-write", operation: "timeEntries.createForUser", remaining: 1 });
  assert.equal((await follow(third)).unresolved, 1);
  await person("PUT", "/" + find("mtg"), { start: third.start, end: third.end, description: "other work" });
  assert.equal((await follow(third)).unresolved, 1);
  await person("POST", "", { start: third.start, end: third.end, description: "mtg" });
  const { created, unresolved } = await follow(third);
  assert.deepEqual([created, unresolved, entries().length], [0, 0, 2]);
  assert.equal((await undo()).removed, 1);
  assert.deepEqual(entries(), ["other work 11-03T09:00 11-03T10:00"]);
});

test("a person who puts an edited entry back gives it to the import again", async (t) => {
  const { clock, entries, follow, find, person } = await office(t);
  clock.inject({ kind: "disconnect-after-write", operation: "timeEntries.createForUser", remaining: 1 });
  await follow(third);
  const times = { start: third.start, end: third.end };
  await person("PUT", "/" + find("mtg"), { ...times, description: "mtg with Ann" });
  assert.equal((await follow(third)).unresolved, 1);
  await person("PUT", "/" + find("mtg with Ann"), { ...times, description: "mtg" });
  assert.equal((await follow(third)).unresolved, 0);
  await follow(fifth);
  assert.deepEqual(entries(), ["mtg 11-05T09:00 11-05T10:00"]);
});

const until = (hour: string) => ({ ...third, end: \`2026-11-03T\${hour}:00:00Z\` });
const lose = (clock: Awaited<ReturnType<typeof office>>["clock"], operation: string) =>
  clock.inject({ kind: "disconnect-after-write", operation, remaining: 1 });

test("a change whose answer was lost is the add-on's own when the event changes again", async (t) => {
  const { clock, entries, follow } = await office(t);
  await follow(third);
  lose(clock, "timeEntries.update");
  assert.equal((await follow(until("11"))).unresolved, 1);
  assert.deepEqual(entries(), ["mtg 11-03T09:00 11-03T11:00"]);
  assert.equal((await follow(until("12"))).left, 0);
  assert.deepEqual(entries(), ["mtg 11-03T09:00 11-03T12:00"]);
});

test("a delete whose answer was lost is the add-on's own: the entry comes back with its event and after an undo", async (t) => {
  const { clock, entries, follow, undo } = await office(t);
  for (const remove of [() => follow(), undo]) {
    await follow(third);
    assert.deepEqual(entries(), ["mtg 11-03T09:00 11-03T10:00"]);
    lose(clock, "timeEntries.delete");
    assert.equal((await remove()).unresolved, 1);
    assert.deepEqual(entries(), []);
    assert.equal((await remove()).left, 0);
  }
  await follow(third);
  assert.deepEqual(entries(), ["mtg 11-03T09:00 11-03T10:00"]);
});

test("a job that stops between a write and its save finds its own change in the next run", async (t) => {
  const { entries, follow, fault } = await office(t);
  await follow(third);
  await assert.rejects(fault("PUT", "stop", () => follow(until("11"))));
  assert.deepEqual(entries(), ["mtg 11-03T09:00 11-03T11:00"]);
  assert.equal((await follow(until("12"))).left, 0);
  assert.deepEqual(entries(), ["mtg 11-03T09:00 11-03T12:00"]);
  await assert.rejects(fault("DELETE", "stop", () => follow()));
  assert.deepEqual(entries(), []);
  assert.equal((await follow(third)).created, 1);
  assert.deepEqual(entries(), ["mtg 11-03T09:00 11-03T10:00"]);
});

test("a change by the person wins, also after a write that was lost, failed or refused", async (t) => {
  const { clock, entries, follow, fault, find, person } = await office(t);
  const call = { ...third, uid: "call", title: "call" };
  const visit = { ...third, uid: "visit", title: "visit" };
  await follow(third, call, visit);
  lose(clock, "timeEntries.update");
  await follow(until("11"), call, visit);
  await person("PUT", "/" + find("mtg"), { start: third.start, end: "2026-11-03T09:30:00Z", description: "mtg" });
  // One delete never arrives, and its event is back in the next run. Clockify refuses the other one.
  clock.inject({ kind: "before-write", operation: "timeEntries.delete", remaining: 1 });
  assert.equal((await follow(until("12"), visit)).unresolved, 1);
  await follow(until("12"), call, visit);
  assert.equal((await fault("DELETE", "refuse", () => follow(until("12"), call))).unresolved, 1);
  // Then the person deletes both entries. No event brings them back.
  for (const title of ["call", "visit"]) await person("DELETE", "/" + find(title));
  const { created, left, deleted } = await follow(until("12"), call, visit);
  assert.deepEqual({ created, left, deleted }, { created: 0, left: 3, deleted: 2 });
  assert.deepEqual(entries(), ["mtg 11-03T09:00 11-03T09:30"]);
});

test("the result counts only the changes that were applied", async (t) => {
  const { clock, follow } = await office(t);
  const call = { ...third, uid: "call", title: "call" };
  await follow(third, call);
  for (const operation of ["timeEntries.update", "timeEntries.delete"]) lose(clock, operation);
  const lost = await follow(until("11"));
  assert.deepEqual([lost.updated, lost.removed, lost.unresolved], [0, 0, 2]);
  const { updated } = await follow(until("12"), call);
  const { removed } = await follow();
  assert.deepEqual({ updated, removed }, { updated: 1, removed: 2 });
});

test("an undo takes back what the add-on made, and nothing that a person changed, deleted or made", async (t) => {
  const { clock, entries, follow, undo, find, person } = await office(t);
  const today = event("early", "2026-11-02T09:00:00Z", "2026-11-02T10:00:00Z");
  const other = { ...fifth, uid: "call", title: "call" };
  const lost = { ...fifth, uid: "lost", title: "lost" };
  await follow(today, third, fifth, other);
  // The day of the first entry is over when the undo runs. An entry whose create lost its answer belongs to the import too.
  for (let hour = 0; hour < 24; hour++) await follow(today, third, fifth, other);
  clock.inject({ kind: "disconnect-after-write", operation: "timeEntries.createForUser", remaining: 1 });
  await follow(today, third, fifth, other, lost);
  await person("PUT", "/" + find("mtg", "-03T"), { start: third.start, end: third.end, description: "mtg with Acme" });
  await person("DELETE", "/" + find("call"));
  await person("POST", "", { start: fifth.start, end: fifth.end, description: "mtg" });
  assert.equal(entries().length, 5);
  const theirs = ["mtg 11-05T09:00 11-05T10:00", "mtg with Acme 11-03T09:00 11-03T10:00"];
  const { created, removed, left } = await undo();
  assert.deepEqual({ created, removed, left }, { created: 0, removed: 3, left: 2 });
  assert.deepEqual(entries(), theirs);
  assert.equal((await undo()).removed, 0);
  assert.deepEqual(entries(), theirs);
  // The import starts again: the entries that a person changed or deleted do not come back.
  assert.deepEqual((await follow(third, other, lost)).left, 2);
  assert.deepEqual(entries(), ["lost 11-05T09:00 11-05T10:00", ...theirs]);
});

test("an entry outside the days of the undo is deleted only when Clockify does not have it", async (t) => {
  const { entries, run, find, person } = await office(t);
  const timeZone = "Pacific/Auckland";
  // The first hours of 3 November in Auckland are 2 November in UTC.
  const early = event("early", "2026-11-02T12:00:00Z", "2026-11-02T13:00:00Z");
  const [far, gone] = ["far", "gone"].map((uid) => ({ ...third, uid, title: uid }));
  const occurrences = [early, far!, gone!];
  assert.equal((await run({ timeZone, occurrences })).created, 3);
  await person("PUT", "/" + find("far"), { start: "2026-11-20T09:00:00Z", end: "2026-11-20T10:00:00Z", description: "far" });
  await person("DELETE", "/" + find("gone"));
  const lists = async (undone: boolean) => {
    const { removed, left, deleted } = await run({ timeZone: undone ? "UTC" : timeZone, occurrences, undone });
    return { removed, left, deleted };
  };
  assert.deepEqual(await lists(false), { removed: 0, left: 2, deleted: 1 });
  assert.deepEqual(await lists(true), { removed: 1, left: 2, deleted: 1 });
  assert.deepEqual(entries(), ["far 11-20T09:00 11-20T10:00"]);
});

test("an entry whose create lost its answer in the last run of a day is still the add-on's own on the next day", async (t) => {
  const { clock, entries, follow, run } = await office(t);
  const late = event("late", "2026-11-02T22:00:00Z", "2026-11-02T23:00:00Z");
  for (let hour = 0; hour < 15; hour++) await follow();
  // 23:20 on 2 November. The next run is at 00:25.
  clock.inject({ kind: "disconnect-after-write", operation: "timeEntries.createForUser", remaining: 1 });
  assert.equal((await follow(late)).unresolved, 1);
  assert.deepEqual(entries(), ["late 11-02T22:00 11-02T23:00"]);
  await follow(late);
  assert.equal((await run({ occurrences: [late], undone: true })).removed, 1);
  assert.deepEqual(entries(), []);
});

test("a source time with milliseconds is not a change by the person", async (t) => {
  const { entries, follow } = await office(t);
  const exact = event("mtg", "2026-11-03T09:00:00.500Z", "2026-11-03T10:00:00.700Z");
  await follow(exact);
  assert.equal((await follow(exact)).left, 0);
  assert.equal((await follow()).removed, 1);
  assert.deepEqual(entries(), []);
});`,
      );
      await passes(directory);
    },
    timeoutMs,
  );

  it.concurrent(
    "people.md tells the managers of the project, or the admins, and the team manager without a project",
    async () => {
      const directory = await recipe(
        "managers",
        `${imports}
test("the right people are told", async (t) => {
  const { clock, db, user } = await startTwin(t, { plan: "ENTERPRISE" });
  const other = clock.state.users.find(({ id }) => id !== clock.userId)!;
  const website = (await user("POST", "/projects", { name: "Website" })).body.id;
  const shop = (await user("POST", "/projects", { name: "Shop" })).body.id;
  Object.assign(other, { roles: [
    { role: "PROJECT_MANAGER", entities: [{ id: website, name: "Website" }] },
    { role: "TEAM_MANAGER", entities: [{ id: clock.userId, name: "Owner" }] },
  ] });
  const storage = async (id: string) => {
    const { sql } = await import("@apet97/clockify-addon-sdk/stores/sql");
    const [row] = await db!.run(sql("SELECT value_json FROM clockify_addon_data WHERE collection = 'told' AND item_key = ?", [id]));
    return JSON.parse(String(row!.value_json));
  };
  const told = async (projectId?: string) => {
    const entry = clock.state.entries[0]!;
    Object.assign(entry, { projectId: projectId ?? null, userId: clock.userId });
    const { event, payload } = { event: "NEW_TIMER_STARTED", payload: { ...entry, billable: false, isLocked: false, hourlyRate: null, costRate: null, customFieldValues: [], timeInterval: { start: "2026-11-02T09:00:00Z", end: null, duration: null } } };
    const reply = await clock.sendWebhook(event, payload);
    assert.ok(reply.ok, String(reply.status));
    return storage(entry.id as string);
  };
  assert.deepEqual(await told(website), { people: [other.id], standIn: false });
  assert.deepEqual(await told(shop), { people: [clock.userId], standIn: true });
  assert.deepEqual(await told(), { people: [other.id], standIn: false });
});`,
      );
      await passes(directory);
    },
    timeoutMs,
  );

  it.concurrent(
    "people.md shows an admin everyone and a team manager the team, and refuses another member",
    async () => {
      const directory = await recipe(
        "team",
        `${imports}
test("the view asks Clockify for the role of the viewer", async (t) => {
  const { clock, call } = await startTwin(t);
  const other = clock.state.users.find(({ id }) => id !== clock.userId)!;
  const everyone = clock.state.users.map(({ id, name }) => ({ id, name }));
  assert.deepEqual(await call("/api/team"), { status: 200, body: { people: everyone } });
  const team = () => call("/api/team", { user: String(other.id) });
  assert.deepEqual(await team(), { status: 403, body: { error: "This list is for team managers." } });
  // Clockify sends more about a person of the team than the ID. The page gets the name that the person has now.
  const entities = [{ id: clock.userId, name: "Former name", membershipStatus: "ACTIVE", source: null }];
  Object.assign(other, { roles: [{ role: "TEAM_MANAGER", entities }] });
  const people = everyone.filter(({ id }) => id === clock.userId);
  assert.deepEqual(await team(), { status: 200, body: { people } });
});`,
      );
      await passes(directory);
    },
    timeoutMs,
  );

  it.concurrent(
    "link-page.md renews a link for the same client",
    async () => {
      const directory = await recipe(
        "link",
        `${imports}
test("the new link opens the same page after the old one ended", async (t) => {
  const day = 86_400_000;
  const { call, open, now, advance } = await startTwin(t);
  const began = now();
  const renew = async () => {
    const { status, body } = await call("/actions/renew", { method: "POST", body: { client: "client-42" } });
    assert.equal(status, 200, JSON.stringify(body));
    const [, until, link] = /works until ([-0-9]{10}): (https:.+)$/.exec(body.message)!;
    return { until, open: () => open(link!), decide: () => open(link!, {}) };
  };
  const first = await renew();
  assert.equal(first.until, new Date(began + 92 * day).toISOString().slice(0, 10));
  await advance(91 * day);
  const second = await renew();
  assert.equal((await first.open()).status, 200);
  await advance(2 * day);
  assert.equal((await first.open()).status, 401);
  const page = await second.open();
  assert.equal(page.status, 200);
  assert.match(page.body, /client-42/);
  assert.deepEqual(await second.decide(), { status: 200, body: { message: "Thank you." } });
});`,
        {
          "links.decide.ts": `import { html } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { LinkHandler } from "../generated/handlers.js";

const handler: LinkHandler<"links.decide"> = (ctx) => html\`<p>Decide for \${ctx.subject}.</p>\`;
export default handler;
`,
          "links.decide.submit.ts": `import type { LinkSubmitHandler } from "../generated/handlers.js";

const handler: LinkSubmitHandler<"links.decide.submit"> = async (ctx) => {
  await ctx.storage.put("decisions", ctx.subject, { decidedAt: ctx.now() });
  return { message: "Thank you." };
};
export default handler;
`,
        },
      );
      await passes(directory);
    },
    timeoutMs,
  );
});

it.concurrent(
  "incoming-call.md makes one project for a deal that the CRM sends twice",
  async () => {
    const directory = await recipe(
      "incoming",
      `${imports}
test("a won deal becomes one project", async (t) => {
  const twin = await startTwin(t);
  const connected = await twin.call("/actions/connect", { method: "POST", role: "admin" });
  const link = String(connected.body.message);
  const send = (body: object) => twin.open(link, body);
  const names = () =>
    twin.clock.state.projects.map(({ name }) => String(name)).filter((name) => name.startsWith("Deal"));
  const deal = { id: 7, name: "Deal with Acme", stage: "won" };
  assert.deepEqual(await send({ ...deal, stage: "open" }), { status: 200, body: { ok: true } });
  assert.equal((await send({ ...deal, name: "" })).status, 400);
  assert.deepEqual(names(), []);
  for (let call = 0; call < 2; call++) {
    assert.deepEqual(await send(deal), { status: 200, body: { ok: true } });
    assert.equal(await twin.finished("deal-7"), "succeeded");
  }
  assert.deepEqual(names(), ["Deal with Acme"]);
  // As the recipe sends another body. Without the key nobody gets in.
  const url = new URL(link);
  const typed = { method: "POST", body: new URLSearchParams({ stage: "won" }).toString() };
  assert.equal((await twin.anonymous(url.pathname + url.search, typed)).status, 200);
  assert.equal((await twin.anonymous(url.pathname, typed)).status, 401);
  assert.equal((await twin.open(link)).status, 200);
});`,
      {
        "components.crm.actions.connect.ts": `import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"components.crm.actions.connect"> = async (ctx) => ({
  message: await ctx.links.url("deals", { subject: "crm" }),
});
export default handler;
`,
        "links.deals.ts": `import { json } from "@apet97/clockify-addon-sdk/define";
import type { LinkHandler } from "../generated/handlers.js";

const handler: LinkHandler<"links.deals"> = () => json({ ok: true });
export default handler;
`,
        "jobs.project.ts": `import { listAll, writeOnce } from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";

const handler: JobHandler<"jobs.project"> = async (ctx) => {
  const { name } = ctx.data as { name: string };
  const find = async () =>
    (await listAll(ctx.clockify.projects.list)).find((project) => project.name === name);
  if (await find()) return { made: false };
  await ctx.fence();
  const written = await writeOnce(() => ctx.clockify.projects.create({ name }), { readBack: find });
  if (written.status !== "applied") throw new Error("The project was not created: " + written.status);
  return { made: true };
};
export default handler;
`,
      },
    );
    await passes(directory);
  },
  timeoutMs,
);

it.concurrent(
  "slack-message.md reads what Slack answers, and sends a message again that Slack did not take",
  async () => {
    const field = (set: string) =>
      `secret({ id: "token", name: "Token of the Slack app", set: ${set} })`;
    const directory = await recipe(
      "slack",
      `${imports}
test("a 200 of Slack counts as its body says", async (t) => {
  const { call, now, outside, runSchedules } = await startTwin(t, { now: "2026-11-02T01:00:00Z" });
  const save = async (token: string) =>
    assert.equal((await call("/actions/connect", { method: "POST", role: "admin", body: { token } })).status, 200);
  const nextRun = async (hours = 1) => {
    const [run] = await runSchedules({ at: now() + hours * 3_600_000 });
    assert.equal(run?.status, "succeeded", run?.error);
    return run.result;
  };
  outside.answer = ({ headers }) =>
    Response.json(headers.get("authorization") === "Bearer right" ? { ok: true } : { ok: false, error: "invalid_auth" });
  /** Slack did not take the message at its first send, and the next one is 5 minutes after it. */
  const waits = (sent: unknown, reason: string) => {
    const { until, ...result } = sent as { until: number };
    assert.deepEqual(result, { status: "waiting", reason, mayHaveArrived: false, sends: 1 });
    assert.ok(until > now() && until <= now() + 5 * 60_000, String(until));
  };
  assert.equal((await nextRun()) ?? undefined, undefined);
  await save("wrong");
  waits(await nextRun(), "Slack answered invalid_auth.");
  // The save starts the message over.
  await save("right");
  assert.deepEqual(await nextRun(), { status: "delivered", sends: 1 });
  assert.deepEqual(
    outside.calls.map(({ path, body }) => [path, JSON.parse(body)]),
    Array.from({ length: 2 }, () => ["/api/chat.postMessage", { channel: "U0123456789", text: "Good morning" }]),
  );

  // The next days: a short fault of Slack, a text that it does not want, and a fault after it perhaps posted the message.
  outside.answerNext(Response.json({ ok: false, error: "service_unavailable" }));
  waits(await nextRun(24), "Slack answered service_unavailable.");
  assert.deepEqual(await nextRun(), { status: "delivered", sends: 2 });
  outside.answerNext(Response.json({ ok: false, error: "msg_too_long" }));
  assert.deepEqual(await nextRun(24), { status: "refused", reason: "Slack answered msg_too_long.", sends: 1 });
  outside.answerNext(Response.json({ ok: false, error: "internal_error" }));
  const unknown = {
    status: "unknown",
    reason: "The receiver answered HTTP 200, but its answer does not tell whether it has the message.",
    sends: 1,
  };
  assert.deepEqual(await nextRun(24), unknown);
  assert.deepEqual(await nextRun(), unknown);
  assert.equal(outside.calls.length, 6);
});`,
      {
        "components.panel.ts": `import { form, secret } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const handler: ComponentHandler<"components.panel"> = async (ctx) =>
  defineComponent({
    ...page("components.panel"),
    body: form({
      id: "connect",
      action: "/actions/connect",
      fields: [${field('(await ctx.secrets.get("slackToken")) !== undefined')}],
      submit: "Save",
    }),
  })(ctx);
export default handler;
`,
        "components.panel.actions.connect.ts": `import { parseForm, secret } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"components.panel.actions.connect"> = async (ctx) => {
  const { token } = parseForm([${field("false")}], ctx.body);
  if (token.kind === "replace") await ctx.secrets.put("slackToken", token.secret);
  await ctx.storage.put("settings", "slack", { channel: "U0123456789" });
  return { message: "Saved." };
};
export default handler;
`,
      },
    );
    await passes(directory);
  },
  timeoutMs,
);

it.concurrent(
  "send-message.md and typed-address.md send each message once, to the address that is saved at its send",
  async () => {
    const directory = await recipe(
      "outside",
      `${imports}
test("a corrected address gets the summary, and the mail goes out once", async (t) => {
  const { call, db, now, outside, runSchedules } = await startTwin(t, { now: "2026-11-02T09:00:00Z" });
  const connect = async (hook: string) =>
    (await call("/actions/connect", { method: "POST", role: "admin", body: { hook } })).status;
  const nextRun = async (hours = 1) => {
    const runs = await runSchedules({ at: now() + hours * 3_600_000 });
    assert.deepEqual(runs.map(({ status, error }) => [status, error]), [["succeeded", undefined]]);
  };
  const summaries = () => outside.calls.filter(({ body }) => body.includes(" people on ")).map(({ path }) => path);
  outside.answer = ({ path }) => (path === "/wrong" ? 404 : 200);
  assert.equal(await connect("https://chat.example.com/wrong"), 400);
  assert.deepEqual(summaries(), []);
  assert.equal(await connect("https://chat.example.com/old"), 200);
  // The address stops working after the person saved it.
  outside.answer = ({ path }) => (path === "/old" ? 404 : 200);
  await nextRun();
  await nextRun();
  assert.deepEqual(summaries(), ["/old", "/messages", "/old"]);
  assert.equal(await connect("https://chat.example.com/new"), 200);
  await nextRun();
  await nextRun();
  assert.deepEqual(summaries(), ["/old", "/messages", "/old", "/new"]);
  // The next days: the chat is down, and then a person changes the address while the first of two messages goes out.
  outside.answer = ({ path }) => (path === "/new" ? 503 : 200);
  await nextRun(24);
  assert.deepEqual(summaries().slice(4), ["/new", "/messages"]);
  outside.answer = async ({ path }) => {
    if (path === "/new") assert.equal(await connect("https://chat.example.com/last"), 200);
    return 200;
  };
  await nextRun(24);
  assert.deepEqual(summaries().slice(6), ["/new", "/last", "/messages"]);
  // While the first of two messages goes out, a person removes the second one.
  outside.answer = async ({ path }) => {
    if (path === "/last")
      await db!.run({ sql: "DELETE FROM clockify_addon_data WHERE collection = 'messages' AND item_key LIKE '%-mail'", params: [] });
    return 200;
  };
  await nextRun(24);
  assert.deepEqual(summaries().slice(9), ["/last"]);
});

test("a run sends every stored message, also when a page of the list is full", async (t) => {
  const { db, now, outside, runSchedules } = await startTwin(t, { now: "2026-11-02T09:00:00Z" });
  const [place] = await db!.run({ sql: "SELECT workspace_id, addon_id FROM clockify_installations", params: [] });
  const texts = Array.from({ length: 150 }, (_, index) => "message-" + String(index).padStart(3, "0"));
  for (const text of texts)
    await db!.run({
      sql: "INSERT INTO clockify_addon_data (workspace_id, addon_id, collection, item_key, value_json, revision, updated_at) VALUES (?, ?, 'messages', ?, ?, 1, 0)",
      params: [String(place!.workspace_id), String(place!.addon_id), "2026-11-01-" + text, JSON.stringify({ service: "mail", text })],
    });
  const runs = await runSchedules({ at: now() + 3_600_000 });
  assert.deepEqual(runs.map(({ status, error }) => [status, error]), [["succeeded", undefined]]);
  const sent = outside.calls.map(({ body }) => JSON.parse(body).text).filter((text) => text.startsWith("message-"));
  assert.deepEqual(sent.sort(), texts);
});`,
    );
    await passes(directory);
  },
  timeoutMs,
);

it.concurrent(
  "scheduled-job.md reports each month that ended, also those of a long stop",
  async () => {
    const directory = await recipe(
      "monthly",
      `${imports}
test("a job that did not run for ten weeks reports both months that ended", async (t) => {
  const { db, now, runSchedules, user } = await startTwin(t, { now: "2026-08-20T09:00:00Z" });
  const log = async (start: string, end: string) =>
    assert.equal((await user("POST", "/time-entries", { start, end })).status, 201);
  // In Belgrade the first entry starts on 1 August.
  await log("2026-07-31T22:30:00Z", "2026-07-31T23:30:00Z");
  await log("2026-08-20T07:00:00Z", "2026-08-20T09:00:00Z");
  const run = async (at: number) => {
    const runs = await runSchedules({ at });
    assert.deepEqual(runs.map(({ status, error }) => [status, error]), [["succeeded", undefined]]);
  };
  const reports = async () =>
    (await db!.run({ sql: "SELECT item_key, value_json FROM clockify_addon_data WHERE collection = 'reports' ORDER BY item_key", params: [] }))
      .map((row) => [row.item_key, (JSON.parse(String(row.value_json)) as { seconds: number }).seconds]);
  await run(now() + 3_600_000);
  assert.deepEqual((await reports()).map(([month]) => month), ["2026-07"]);
  await run(now() + 70 * 86_400_000);
  const [, august, ...later] = await reports();
  assert.equal(august?.[0], "2026-08");
  assert.ok(Number(august?.[1]) >= 3 * 3600);
  assert.deepEqual(later.map(([month]) => month), ["2026-09"]);
});`,
    );
    await passes(directory);
  },
  timeoutMs,
);

it.concurrent(
  "exact-time.md acts at an exact time that a person chose, and follows a plan that moves",
  async () => {
    const directory = await recipe(
      "exact",
      `${imports}
const START = Date.parse("2026-11-02T09:00:00Z");
const MINUTE = 60_000;
test("acts at the planned second, whoever starts the job, and follows a plan that moves", async (t) => {
  const twin = await startTwin(t, { now: new Date(START).toISOString() });
  const plan = async (id: string, minutes: number) => {
    const body = { id, at: new Date(START + minutes * MINUTE).toISOString() };
    assert.equal((await twin.call("/actions/plan", { method: "POST", body })).status, 200);
  };
  const done = async () =>
    (await twin.db!.run({ sql: "SELECT item_key, value_json FROM clockify_addon_data WHERE collection = 'done' ORDER BY item_key", params: [] }))
      .map((row) => [row.item_key, Math.round((Date.parse(JSON.parse(String(row.value_json)) as string) - START) / MINUTE * 10) / 10]);
  /** The scheduler looks every five minutes. */
  const until = async (minutes: number) => {
    for (let at = START + 5 * MINUTE; at <= START + minutes * MINUTE; at += 5 * MINUTE)
      if (at > twin.now()) await twin.runSchedules({ at });
  };
  await plan("soon", 3);
  await plan("later", 62);
  await plan("moved", 21);
  await until(15);
  await plan("moved", 43);
  await until(60);
  await twin.advance(5 * MINUTE);
  assert.deepEqual(await done(), [["later", 62], ["moved", 43], ["soon", 3]]);
  assert.deepEqual(twin.errors, []);
});`,
    );
    await passes(directory);
  },
  timeoutMs,
);

it.concurrent(
  "stop-timer.md keeps why Clockify does not stop a timer, and stops it once the person completes the entry",
  async () => {
    const directory = await recipe(
      "timers",
      `${imports}import { emulatorSettings } from "@apet97/clockify115-testkit/addon";
test("a timer without the required description runs on, and the reason is stored", async (t) => {
  // Clockify's rule for a stop holds in a workspace without the kiosk.
  const { clock, db, now, runSchedules, user } = await startTwin(t, {
    now: "2026-11-02T22:00:00Z",
    settings: { ...emulatorSettings(), forceDescription: true, kioskEnabled: false },
  });
  const started = await user("POST", "/time-entries", { start: "2026-11-02T09:00:00Z" });
  assert.equal(started.status, 201);
  const entryId = started.body.id as string;
  const held = () => clock.state.entries.find(({ id }) => id === entryId)!;
  const end = () => (held().timeInterval as { end: string | null }).end;
  const nextRun = async () => {
    const [run] = await runSchedules({ at: now() + 3_600_000 });
    assert.equal(run?.status, "succeeded", run?.error);
    return run.result;
  };
  assert.deepEqual(await nextRun(), { results: [{ id: entryId, status: "refused" }] });
  assert.equal(end(), null);
  const notes = await db!.run({ sql: "SELECT item_key, value_json FROM clockify_addon_data WHERE collection = 'timersNotStopped'", params: [] });
  assert.equal(notes.length, 1);
  assert.equal(notes[0]!.item_key, held().userId);
  const note = JSON.parse(String(notes[0]!.value_json)) as { entryId: string; reason: string };
  assert.equal(note.entryId, entryId);
  assert.match(note.reason, /Description is required field/);
  held().description = "Night shift";
  assert.deepEqual(await nextRun(), { results: [{ id: entryId, status: "stopped" }] });
  assert.equal(end(), "2026-11-02T21:00:00Z");
});`,
    );
    await passes(directory);
  },
  timeoutMs,
);
