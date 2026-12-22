import { spawn } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { format } from "prettier";
import { generateFromSpec } from "create-clockify-addon";
import { recipeProjects } from "../../scripts/agent-docs.mjs";

// Each test runs a recipe's own code in a generated project against the emulator, in a child process.
const timeoutMs = 300_000;
const projects = recipeProjects() as Record<string, Record<string, string>>;

/** Write the recipe's project, with this test beside its generated tests. */
async function recipe(name: string, test: string) {
  const directory = await mkdtemp(join(tmpdir(), "recipe-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const project = projects[name]!;
  await generateFromSpec({ directory, spec: JSON.parse(project["addon.spec.json"]!) as never });
  const files = Object.entries(project).filter(([file]) => file.startsWith("src/handlers/"));
  for (const [file, text] of [...files, ["tests/recipe.test.ts", test] as const])
    await writeFile(join(directory, file), await format(text, { parser: "typescript" }));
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

describe("the recipes about records and people", () => {
  it.concurrent(
    "webhook-handler.md follows a new entry, both parts of a split, and a deleted one",
    async () => {
      const directory = await recipe(
        "webhook",
        `${imports}import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
test("the table holds what Clockify has", async (t) => {
  const { clock, server, user } = await startTwin(t);
  const table = async () => {
    const rows = await server.addon.stores.db!.run(sql("SELECT entry_id, start_at, end_at FROM seen_entries ORDER BY start_at"));
    return rows.map((row) => [row.entry_id, row.start_at, row.end_at]);
  };
  const times = { start: "2026-11-02T09:00:00Z", end: "2026-11-02T13:00:00Z" };
  const { id } = (await user("POST", "/time-entries", { ...times, description: "Work" })).body;
  assert.deepEqual(await table(), [[id, times.start, times.end]]);
  const cut = "2026-11-02T10:00:00Z";
  const { record } = await clock.act("timeEntries.split", { timeEntryId: id, at: cut });
  await clock.advance(0);
  const second = (record as { id: string }[])[1]!.id;
  assert.deepEqual(await table(), [[id, times.start, cut], [second, cut, times.end]]);
  // The entry is gone when the handler reads it. The emulator answers 400 for an ID that it does not hold.
  const late = JSON.parse(clock.events.find((event) => event.eventType === "NEW_TIME_ENTRY")!.requestBody);
  clock.state.entries.splice(clock.state.entries.findIndex((entry) => entry.id === id), 1);
  assert.ok((await clock.sendWebhook("TIME_ENTRY_UPDATED", late)).ok);
  assert.deepEqual(await table(), [[second, cut, times.end]]);
});`,
      );
      await passes(directory);
    },
    timeoutMs,
  );

  it.concurrent(
    "import-in-step.md follows moved, shortened and repeated events, and leaves what a person changed",
    async () => {
      const directory = await recipe(
        "sync",
        `import assert from "node:assert/strict";
import { test } from "node:test";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import manifest from "../manifest.json" with { type: "json" };

type Occurrence = { uid: string; originalStart: string; title: string; start: string; end: string };
const NOW = "2026-11-02T06:00:00Z";
const event = (uid: string, start: string, end: string, originalStart = start): Occurrence =>
  ({ uid, title: uid, start, end, originalStart });

test("the entries follow the calendar", async (t) => {
  let read = 0;
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(NOW) });
  const clock = emulateAddon({ manifest, now: NOW, decisions: "model", handler: (request: Request) => fetch(server.url + new URL(request.url).pathname, request) } as never);
  const server = await serve(addon, {
    env: {}, port: 0, publicOrigin: manifest.baseUrl, parentOrigin: "https://app.clockify.me",
    publicKey: clock.publicKeyPem, fetch: clock.fetch, databasePath: ":memory:", allowEphemeralStorage: true,
    codec: tokenCodec(Buffer.alloc(32, 1).toString("base64")), schedule: "manual",
  });
  t.after(async () => { await server.close(); await clock.close(); });
  clock.state.entries.length = 0;
  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
  const workspace = clock.backendUrl + "/workspaces/" + clock.workspaceId + "/time-entries";
  const entries = () => clock.state.entries
    .map((entry) => { const { start, end } = entry.timeInterval as { start: string; end: string }; return [entry.description, start.slice(5, 16), end.slice(5, 16)].join(" "); }).sort();
  /** Set the calendar and run the job, as the schedule does an hour later. */
  const follow = async (...occurrences: Occurrence[]) => {
    const calendar = JSON.stringify({ userId: clock.userId, timeZone: "UTC", occurrences });
    // What ctx.storage.put("source", "calendar", …) writes.
    await server.addon.stores.db!.run(sql("INSERT INTO clockify_addon_data (workspace_id, addon_id, collection, item_key, value_json, revision, updated_at) VALUES (?, ?, 'source', 'calendar', ?, 1, 0) ON CONFLICT DO UPDATE SET value_json = excluded.value_json", [clock.workspaceId, clock.addonId, calendar]));
    t.mock.timers.setTime(Date.parse(NOW) + ++read * 65 * 60_000);
    await clock.advance(65 * 60_000);
    const [outcome] = await server.addon.runSchedules();
    assert.equal(outcome!.status, "started");
    const done = await (outcome as { completion: Promise<{ status: string; result?: unknown }> }).completion;
    assert.equal(done.status, "succeeded", JSON.stringify(done));
    return (done as { result: { left: number; unresolved: number } }).result;
  };
  const trip = event("trip", "2026-11-03T20:00:00Z", "2026-11-05T10:00:00Z");
  const monday = event("standup", "2026-11-04T09:00:00Z", "2026-11-04T09:30:00Z");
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
  const find = (text: string) => clock.state.entries.find((entry) => entry.description === "standup" && (entry.timeInterval as { start: string }).start.includes(text))!.id as string;
  const person = (method: string, id: string, body?: unknown) => clock.fetch(workspace + "/" + id, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  assert.ok((await person("PUT", find("T09:00"), { start: "2026-11-04T09:00:00Z", end: "2026-11-04T09:10:00Z", description: "standup" })).ok);
  assert.ok((await person("DELETE", find("T15:00"))).ok);
  const mine = ["standup 11-04T09:00 11-04T09:10", "trip 11-04T20:00 11-05T00:00", "trip 11-05T00:00 11-05T10:00"];
  const longer = { ...monday, end: "2026-11-04T10:00:00Z" };
  assert.equal((await follow(later, longer, { ...moved, end: "2026-11-04T16:00:00Z" })).left, 2);
  assert.deepEqual(entries(), mine);
  assert.equal((await follow(later)).left, 2);
  assert.deepEqual(entries(), mine);
  await follow();
  assert.deepEqual(entries(), [mine[0]]);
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
  const { clock, server, user } = await startTwin(t, { plan: "ENTERPRISE" } as never);
  const other = clock.state.users.find(({ id }) => id !== clock.userId)!;
  const website = (await user("POST", "/projects", { name: "Website" })).body.id;
  const shop = (await user("POST", "/projects", { name: "Shop" })).body.id;
  Object.assign(other, { roles: [
    { role: "PROJECT_MANAGER", entities: [{ id: website, name: "Website" }] },
    { role: "TEAM_MANAGER", entities: [{ id: clock.userId, name: "Owner" }] },
  ] });
  const storage = async (id: string) => {
    const { sql } = await import("@apet97/clockify-addon-sdk/stores/sql");
    const [row] = await server.addon.stores.db!.run(sql("SELECT value_json FROM clockify_addon_data WHERE collection = 'told' AND item_key = ?", [id]));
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
    "link-page.md renews a link for the same client",
    async () => {
      const directory = await recipe(
        "link",
        `${imports}
test("the new link opens the same page after the old one ended", async (t) => {
  const day = 86_400_000;
  const began = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: began });
  const { call, anonymous } = await startTwin(t);
  const renew = async () => {
    const { status, body } = await call("/actions/renew", { method: "POST", body: { client: "client-42" } });
    assert.equal(status, 200, JSON.stringify(body));
    const [, until, link] = /works until ([-0-9]{10}): (https:.+)$/.exec(body.message)!;
    const url = new URL(link!);
    const credential = decodeURIComponent(url.hash.slice("#link=".length));
    return { until, open: () => anonymous(url.pathname, { headers: { "x-addon-link": credential } }) };
  };
  const first = await renew();
  assert.equal(first.until, new Date(began + 30 * day).toISOString().slice(0, 10));
  t.mock.timers.setTime(began + 29 * day);
  const second = await renew();
  assert.equal((await first.open()).status, 200);
  t.mock.timers.setTime(began + 31 * day);
  assert.equal((await first.open()).status, 401);
  const page = await second.open();
  assert.equal(page.status, 200);
  assert.match(page.body, /client-42/);
});`,
      );
      await passes(directory);
    },
    timeoutMs,
  );
});
