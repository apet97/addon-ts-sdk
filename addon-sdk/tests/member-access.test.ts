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
interface Field {
  readonly name: string;
  readonly kind: string;
  readonly values: readonly string[];
  readonly options?: readonly { readonly value: string }[];
}
type Body = Readonly<Record<string, readonly string[]>>;
type Entry = ReturnType<typeof entryOf>;
interface World {
  readonly entries: Entry[];
  /** Requests of the add-on to Clockify about this entry with the rights of `by`. */
  update(entry: Entry, by: string): void;
  read(entry: Entry, by: string): void;
}

/**
 * Try one action that every member can call. `act` is what the add-on does for the ID that it gets. It can return the
 * answer to the request.
 */
async function access(
  act: (id: string | undefined, world: World, body: Body) => unknown,
  {
    field,
    db,
    slot,
    code = "",
    forms = [],
  }: {
    /** The table of the emulator to which the name of the action's ID belongs, or null for an ID of the add-on. */
    field?: string | null;
    db?: ReturnType<typeof createSqliteDatabase>;
    slot?: object;
    code?: string;
    /** The fields of each form that the owner's pages have for the action. */
    forms?: readonly (readonly Field[])[];
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "access-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "src/handlers"), { recursive: true });
  await writeFile(join(directory, "src/handlers/actions.act.ts"), code);
  const entries = [owner, member, left].map(entryOf);
  const tried: (string | undefined)[] = [];
  const action = {
    id: "actions.act",
    type: "Action",
    route: { method: "POST", path: "/actions/act", admin: false },
    descriptor: {},
    ...slot,
  };
  const result = await memberAccess({
    slots: [action],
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
    member,
    db,
    directory,
    isWrite: (operation: string) => operation !== "timeEntries.get",
    sampleOf: (_slot: object, choose: Choose) => {
      const id = field === undefined ? undefined : choose(field ?? undefined);
      tried.push(id);
      return { path: "/actions/act", body: field === undefined ? {} : { id } };
    },
    async asOwner(first: (slot: object, form: object, request: object) => Promise<void>) {
      for (const fields of forms)
        await first(
          action,
          { fields },
          {
            path: "/actions/act",
            body: Object.fromEntries(fields.map(({ name, values }) => [name, values])),
          },
        );
    },
    call: async (_slot: object, { body }: { body: { id?: string } & Body }, person: object) => {
      expect(person).toEqual({ user: member });
      const calls: Call[] = [];
      const send = (operation: string, { id }: Entry, by: string) =>
        calls.push({ ok: true, by, operation, request: `https://api.example/time-entries/${id}` });
      const world: World = {
        entries,
        update(entry, by) {
          entry.description += "x";
          send("timeEntries.update", entry, by);
        },
        read: (entry, by) => send("timeEntries.get", entry, by),
      };
      const answer = await act([body.id].flat()[0], world, body);
      return { value: answer instanceof Response ? answer : new Response(), calls };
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

const undeclared = "export default async (ctx) => ctx.body;";
const hidden = (name: string, value: string): Field => ({ name, kind: "hidden", values: [value] });
/** The form of a row about the owner's entry, as the owner's page has it. */
const ownerForms = [[hidden("id", entryOf(owner).id)]];

it("sends the forms of the owner's page when the spec does not declare the body", async () => {
  const change = (id: string | undefined, { entries, update }: World) =>
    update(
      entries.find((entry) => entry.id === id)!,
      owner,
    );
  expect(await access(change, { code: undeclared, forms: ownerForms })).toMatchObject({
    failures: [done],
    warnings: [],
  });
  const refuse = () => new Response(null, { status: 403 });
  expect(await access(refuse, { code: undeclared, forms: ownerForms })).toMatchObject({
    failures: [],
    warnings: [],
  });
});

it("enters other values than the owner, and the owner's when the add-on refuses the others", async () => {
  const db = createSqliteDatabase(":memory:");
  const run = (sql: string, ...params: string[]) => db.run({ sql, params });
  const about = entryOf(owner).id;
  await run("CREATE TABLE marks (entry_id TEXT, word TEXT, color TEXT)");
  await run("INSERT INTO marks VALUES (?, 'example', 'red')", about);
  const colors = [{ value: "" }, { value: "red" }, { value: "blue" }];
  const forms = [
    [
      hidden("id", about),
      { name: "word", kind: "text", values: ["example"] },
      { name: "color", kind: "choice", values: ["red"], options: colors },
    ],
  ];
  const seen: Body[] = [];
  const mark =
    (takes: (body: Body) => boolean) =>
    async (_id: string | undefined, _world: World, body: Body) => {
      seen.push(body);
      if (!takes(body)) return new Response(null, { status: 400 });
      await run("UPDATE marks SET word = ?, color = ?", body.word![0]!, body.color![0]!);
      return undefined;
    };
  const failures = ["POST /actions/act (a row of marks)"];
  // The same values again would change nothing, so nobody would see that the add-on took them.
  expect(
    await access(
      mark(() => true),
      { code: undeclared, db, forms },
    ),
  ).toMatchObject({ failures });
  expect(seen.splice(0)).toEqual([{ id: [about], word: ["changed"], color: ["blue"] }]);
  const only = mark(({ word }) => word![0] === "example");
  expect(await access(only, { code: undeclared, db, forms })).toMatchObject({ failures });
  expect(seen.map(({ word }) => word![0])).toEqual(["changed", "example"]);
});

it("does not take a number beside an ID for the ID of a row", async () => {
  const db = createSqliteDatabase(":memory:");
  const run = (sql: string, ...params: string[]) => db.run({ sql, params });
  await run("CREATE TABLE notes (id INTEGER, author TEXT)");
  await run("INSERT INTO notes VALUES (8, ?)", owner);
  await run("CREATE TABLE counts (requests INTEGER)");
  const forms = [[hidden("id", entryOf(owner).id), hidden("version", "8")]];
  const count = async (id: string | undefined, { entries, read }: World) => {
    read(
      entries.find((entry) => entry.id === id)!,
      member,
    );
    await run("INSERT INTO counts VALUES (8)");
  };
  expect(await access(count, { code: undeclared, db, forms })).toMatchObject({
    failures: [],
    warnings: [],
  });
  // Alone, it is the ID of a row, and the row belongs to somebody else.
  const drop = (id = "") => run("DELETE FROM notes WHERE id = ?", id);
  const alone = [[hidden("id", "8")]];
  expect((await access(drop, { code: undeclared, db, forms: alone })).failures).toEqual([
    "POST /actions/act (a row of notes)",
  ]);
});

it("tries the forms too where the handler reads the body in another way than ctx.body", async () => {
  const change = (id: string | undefined, { entries, update }: World) => {
    const entry = entries.find((each) => each.id === id);
    if (!entry) return new Response(null, { status: 400 });
    update(entry, owner);
    return undefined;
  };
  for (const code of [
    "export default async (ctx) => ctx.request.body;",
    "export default async ({ request }) => request.body;",
    "export default async ({ request: { body } }) => body;",
    "export default async (ctx) => { const { request } = ctx; return request.body; };",
    'import { sentBy } from "../lib/sent.js";\nexport default async (ctx) => sentBy(ctx);',
    'import * as lib from "../lib/sent.js";\nexport default async (ctx) => lib.sentBy(ctx);',
  ]) {
    expect((await access(change, { code, forms: ownerForms })).failures, code).toEqual([done]);
    expect((await access(change, { code })).warnings, code).toEqual([
      "POST /actions/act (the spec does not declare its body, and no page has a form for it)",
    ]);
  }
  // This one takes nothing of the request, so it refuses for a reason of its own.
  const code = `import { isAdmin } from "@apet97/clockify-addon-sdk/define";
export default async (ctx) => isAdmin(ctx);`;
  const slot = { descriptor: {} };
  const refused = await access(() => new Response(null, { status: 400 }), { code, slot });
  expect(refused).toMatchObject({ failures: [], warnings: [] });
});

it("says that an action with a declared body refused each value, and tries the owner's", async () => {
  const slot = { descriptor: { body: { id: "string", status: "string" } } };
  const refuse = () => new Response(null, { status: 400 });
  expect(await access(refuse, { slot, field: "entries" })).toMatchObject({
    failures: [],
    warnings: ["POST /actions/act (it refused the values that this check entered)"],
  });
  // The page offers what the action takes.
  const only = (id: string | undefined, { entries, update }: World, { status }: Partial<Body>) => {
    if (!["open", "done"].includes(status?.[0] ?? "")) return refuse();
    update(
      entries.find((entry) => entry.id === id)!,
      owner,
    );
    return undefined;
  };
  const options = [{ value: "open" }, { value: "done" }];
  const forms = [
    [...ownerForms[0]!, { name: "status", kind: "choice", values: ["open"], options }],
  ];
  expect((await access(only, { slot, field: "entries", forms })).failures).toEqual([done]);
  // An answer about the person is no refused value.
  const denied = () => new Response(null, { status: 403 });
  expect(await access(denied, { slot, field: "entries" })).toMatchObject({
    failures: [],
    warnings: [],
  });
});

it("says which actions it could not try", async () => {
  const nothing = () => undefined;
  expect((await access(nothing, { field: null })).warnings).toEqual([
    "POST /actions/act (no record of another person has such an ID)",
  ]);
  expect((await access(nothing, { field: "approvals" })).warnings).toHaveLength(1);
  expect((await access(nothing, { code: undeclared })).warnings).toEqual([
    "POST /actions/act (the spec does not declare its body, and no page has a form for it)",
  ]);
  const wrong = () => new Response(null, { status: 400 });
  expect((await access(wrong, { code: undeclared, forms: ownerForms })).warnings).toEqual([
    "POST /actions/act (it refused the values that this check entered in its form)",
  ]);
  // A form about no record of another person gives nothing to try.
  const forms = [[hidden("id", entryOf(member).id)]];
  expect((await access(wrong, { code: undeclared, forms })).warnings).toEqual([]);
  const slot = { route: { method: "POST", path: "/actions/act", admin: true } };
  expect((await access(nothing, { slot })).none).toBeDefined();
});
