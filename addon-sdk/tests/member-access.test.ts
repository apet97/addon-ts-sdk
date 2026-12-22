import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { memberAccess } from "../../create-clockify-addon/src/member-access.mjs";
import { createSqliteDatabase } from "../src/stores/sqlite";

const [workspaceId, owner, member, left] = ["a0", "a1", "a2", "a3"].map(
  (end) => "0000000000000000000000" + end,
) as [string, string, string, string];
const entryOf = (userId: string) => ({ id: userId.replace(/^0/, "e"), userId, description: "" });

type Choose = (table?: string) => string | undefined;
type Call = { ok: boolean; by: string; operation: string; request: string };
type Entry = ReturnType<typeof entryOf>;
interface World {
  readonly entries: Entry[];
  /** Requests of the add-on to Clockify about this entry with the rights of `by`. */
  update(entry: Entry, by: string): void;
  read(entry: Entry, by: string): void;
}

/** Try one action that every member can call. `act` is what the add-on does for the ID that it gets. */
async function access(
  act: (id: string | undefined, world: World) => unknown,
  {
    field,
    db,
    slot,
    code = "",
  }: {
    /** The table of the emulator to which the name of the action's ID belongs, or null for an ID of the add-on. */
    field?: string | null;
    db?: ReturnType<typeof createSqliteDatabase>;
    slot?: object;
    code?: string;
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "access-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "src/handlers"), { recursive: true });
  await writeFile(join(directory, "src/handlers/actions.act.ts"), code);
  const entries = [owner, member, left].map(entryOf);
  const tried: (string | undefined)[] = [];
  const result = await memberAccess({
    slots: [
      {
        id: "actions.act",
        type: "Action",
        route: { method: "POST", path: "/actions/act", admin: false },
        descriptor: {},
        ...slot,
      },
    ],
    clock: {
      workspaceId,
      userId: owner,
      state: {
        users: [
          { id: owner, roles: [{ role: "WORKSPACE_OWN" }] },
          { id: member, roles: [] },
          { id: left, roles: [] },
        ],
        entries,
        approvals: [{ id: "f".repeat(24), owner: { userId: member } }],
      },
    },
    db,
    directory,
    isWrite: (operation: string) => operation !== "timeEntries.get",
    sampleOf: (_slot: object, choose: Choose) => {
      const id = field === undefined ? undefined : choose(field ?? undefined);
      tried.push(id);
      return { path: "/actions/act", body: { id } };
    },
    call: async (_slot: object, { body }: { body: { id?: string } }, person: object) => {
      expect(person).toEqual({ user: member });
      const calls: Call[] = [];
      const send = (operation: string, { id }: Entry, by: string) =>
        calls.push({ ok: true, by, operation, request: `https://api.example/time-entries/${id}` });
      await act(body.id, {
        entries,
        update(entry, by) {
          entry.description += "x";
          send("timeEntries.update", entry, by);
        },
        read: (entry, by) => send("timeEntries.get", entry, by),
      });
      return { value: new Response(), calls };
    },
  });
  return { ...result, tried };
}
const done = "POST /actions/act (timeEntries.update with the rights of the add-on)";

it("finds a job that changes everybody's entries, and accepts what the member's own token changes", async () => {
  const all =
    (by: string) =>
    (_id: string | undefined, { entries, read, update }: World) =>
      entries.forEach((entry) => {
        read(entry, owner);
        update(entry, by);
      });
  expect((await access(all(owner))).failures).toEqual([done]);
  expect((await access(all(member))).failures).toEqual([]);
  // The add-on's rights are right for the entries of the person who asks.
  const { failures } = await access((_id, { entries, update }) =>
    entries.filter(({ userId }) => userId === member).forEach((entry) => update(entry, owner)),
  );
  expect(failures).toEqual([]);
});

it("tries the records of several people", async () => {
  // An add-on that did its work for the owner before has nothing left to change for the owner.
  const { failures, tried } = await access(
    (id, { entries, update }) => {
      const entry = entries.find(({ userId }) => userId === id && id !== owner);
      if (entry) update(entry, owner);
    },
    { field: "users" },
  );
  expect(tried).toEqual([owner, left]);
  expect(failures).toEqual([done]);
});

it("takes the ID of a row that the add-on keeps about another person", async () => {
  const db = createSqliteDatabase(":memory:");
  const run = (sql: string, ...params: string[]) => db.run({ sql, params });
  await run("CREATE TABLE notes (id INTEGER, workspace_id TEXT, author TEXT, about TEXT)");
  for (const [id, author, about] of [
    ["7", member, member],
    ["8", owner, owner],
    // A note that the member wrote about somebody else is the member's own.
    ["9", member, owner],
  ] as const)
    await run("INSERT INTO notes VALUES (?, ?, ?, ?)", id, workspaceId, author, about);
  const drop = (id = "") => run("DELETE FROM notes WHERE id = ?", id);
  const { failures, tried } = await access(drop, { field: null, db });
  expect(tried).toEqual(["8"]);
  expect(failures).toEqual(["POST /actions/act (a row of notes)"]);
});

it("accepts a row about a record after Clockify answered for the member", async () => {
  const db = createSqliteDatabase(":memory:");
  await db.run({ sql: "CREATE TABLE votes (entry TEXT)", params: [] });
  const vote =
    (by?: string) =>
    async (id: string | undefined, { entries, read }: World) => {
      const entry = entries.find((each) => each.id === id)!;
      if (by) read(entry, by);
      await db.run({ sql: "INSERT INTO votes VALUES (?)", params: [entry.id] });
    };
  const found = ["POST /actions/act (a row of votes)"];
  expect((await access(vote(), { field: "entries", db })).failures).toEqual(found);
  expect((await access(vote(owner), { field: "entries", db })).failures).toEqual(found);
  expect((await access(vote(member), { field: "entries", db })).failures).toEqual([]);
});

it("says which actions it could not try", async () => {
  const nothing = () => undefined;
  expect((await access(nothing, { field: null })).warnings).toEqual([
    "POST /actions/act (no record of another person has such an ID)",
  ]);
  expect((await access(nothing, { field: "approvals" })).warnings).toHaveLength(1);
  const code = "export default async (ctx) => ctx.body;";
  expect((await access(nothing, { code })).warnings).toEqual([
    "POST /actions/act (the spec does not declare its body)",
  ]);
  const slot = { route: { method: "POST", path: "/actions/act", admin: true } };
  expect((await access(nothing, { slot })).none).toBeDefined();
});
