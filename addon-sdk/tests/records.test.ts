import { isClockifyNotFound } from "../src/clockify115";
import type { ClockifyApi } from "@apet97/clockify115-sdk";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  currentRecord,
  defineAddon,
  deliveredEntry,
  distinctNames,
  entryFingerprint,
  isWorkspaceAdmin,
  planImport,
  projectManagers,
  teamManagers,
  userNames,
  webhook,
  type ImportedPiece,
} from "../src/define";

const DAY = "2026-11-03";
const at = (clock: string) => `${DAY}T${clock}:00Z`;
const entry = (id: string, start: string, end: string | null) => ({
  id,
  timeInterval: { start: at(start), end: end && at(end) },
});
/** What the Clockify SDK throws for an answer with this status and body. */
async function refusal(statusCode: number, body: unknown) {
  const { ClockifyApiError } = await import("@apet97/clockify115-sdk");
  return new ClockifyApiError({ message: "refused", statusCode, body });
}
const gone = () => refusal(400, { code: 501, message: "Time entry doesn't belong to Workspace" });

/** A delivery that arrived this many milliseconds ago. */
const delivery = (event: string, age = 0) => ({ event, receivedAt: 1_000, now: () => 1_000 + age });

describe("the entry of a delivery", () => {
  const payload = { id: "a" };
  const read = (get: () => Promise<unknown>, event: string, age?: number) =>
    deliveredEntry({ timeEntries: { get } }, { ...delivery(event, age), payload });

  it("is the entry as Clockify has it now, also when a person undid the deletion", async () => {
    const get = vi.fn().mockResolvedValue(entry("a", "09:00", "10:00"));
    for (const event of ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"])
      expect(await read(get, event)).toEqual(entry("a", "09:00", "10:00"));
    expect(get.mock.calls).toEqual([[{ timeEntryId: "a" }], [{ timeEntryId: "a" }]]);
  });

  it("has no `tags`, `task`, `project` and `user` in its type, because Clockify answers with their IDs only", async () => {
    const get = async () => ({ tagIds: ["b"], taskId: "c" }) as ClockifyApi.TimeEntry;
    const found = await deliveredEntry(
      { timeEntries: { get } },
      { ...delivery("TIME_ENTRY_UPDATED"), payload },
    );
    expect(found).toEqual({ tagIds: ["b"], taskId: "c" });
    // @ts-expect-error A handler that looks for a tag here never finds one.
    expect(found?.tags).toBeUndefined();
    // @ts-expect-error The same holds for the task.
    expect(found?.task).toBeUndefined();
    // @ts-expect-error The same holds for the project.
    expect(found?.project).toBeUndefined();
    // @ts-expect-error The same holds for the user.
    expect(found?.user).toBeUndefined();
  });

  it("is gone after a deletion that Clockify confirms in one read", async () => {
    for (const error of [await gone(), await refusal(404, null)]) {
      const get = vi.fn().mockRejectedValue(error);
      expect(await read(get, "TIME_ENTRY_DELETED")).toBeUndefined();
      expect(get).toHaveBeenCalledOnce();
    }
  });

  it("is read again while a new entry is not visible yet", async () => {
    const late = entry("a", "09:00", "10:00");
    for (const error of [await gone(), await refusal(404, null)]) {
      const get = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(late);
      expect(await read(get, "NEW_TIME_ENTRY")).toEqual(late);
    }
    const get = vi
      .fn()
      .mockRejectedValueOnce(await refusal(404, null))
      .mockResolvedValue(late);
    expect(await read(get, "TIME_ENTRY_UPDATED")).toEqual(late);
  }, 30_000);

  it("is gone after an answer that lasts, but for a new record that answer is thrown before Clockify stops waiting", async () => {
    const started = Date.now();
    await Promise.all(
      [await gone(), await refusal(404, null)].map(async (error) => {
        const lost = () => Promise.reject(error);
        expect(await read(lost, "TIME_ENTRY_UPDATED")).toBeUndefined();
        for (const event of ["NEW_TIME_ENTRY", "NEW_TIMER_STARTED", "EXPENSE_CREATED"])
          await expect(currentRecord(delivery(event), lost)).rejects.toBe(error);
      }),
    );
    // Four reads that wait in full, one after the other. Clockify waits about 8 s for one delivery.
    expect((Date.now() - started) / 4).toBeLessThan(5_000);
  }, 60_000);

  it("is gone, also a new one, when a later attempt of the delivery does not find it", async () => {
    for (const event of ["NEW_TIME_ENTRY", "EXPENSE_CREATED", "TIME_ENTRY_UPDATED"]) {
      const get = vi.fn().mockRejectedValue(await gone());
      expect(await currentRecord(delivery(event, 15_000), get)).toBeUndefined();
      expect(get).toHaveBeenCalledOnce();
    }
    // Clockify can still be late, so the first seconds prove nothing.
    const get = vi.fn().mockRejectedValue(await gone());
    await expect(read(get, "NEW_TIME_ENTRY", 14_999)).rejects.toMatchObject({ statusCode: 400 });
    expect(get.mock.calls.length).toBeGreaterThan(1);
  }, 30_000);

  it("that a person deleted before its first delivery is gone at the second attempt, and no failure stays listed", async () => {
    const kept = new Set<string>();
    const addon = defineAddon({
      key: "records",
      name: "Records",
      baseUrl: "https://records.example",
      webhooks: {
        entries: webhook({
          events: ["NEW_TIME_ENTRY", "TIME_ENTRY_DELETED"],
          uses: ["timeEntries.get"],
          async handler(ctx) {
            if (await deliveredEntry(ctx.clockify, ctx)) kept.add(ctx.payload.id);
            else kept.delete(ctx.payload.id);
          },
        }),
      },
    });
    const { manifest } = await addon.compile();
    let down = false;
    const clock = emulateAddon({
      manifest,
      handler: async (request) =>
        down ? new Response(null, { status: 503 }) : app.fetchHandler(request),
    });
    const app: Awaited<ReturnType<typeof addon.instantiate>> = await addon.instantiate({
      parentOrigin: "https://app.clockify.me",
      publicKey: clock.publicKeyPem,
      fetch: clock.fetch,
      now: () => clock.now(),
      onError: () => undefined,
    });
    onTestFinished(async () => {
      await app.shutdown();
      await clock.close();
    });
    expect((await clock.sendLifecycle("INSTALLED")).ok).toBe(true);
    const entries = `${clock.backendUrl}/workspaces/${clock.workspaceId}/time-entries`;
    const save = async (method: string, path = "", body?: object) =>
      clock.fetch(entries + path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body && { body: JSON.stringify(body) }),
      });
    down = true;
    const work = { start: at("09:00"), end: at("10:00"), description: "Work" };
    const created = (await (await save("POST", "", work)).json()) as { id: string };
    expect((await save("DELETE", "/" + created.id)).ok).toBe(true);
    down = false;
    // Clockify sends a refused delivery again after 1 minute, and once more after another 11.
    const answers = () =>
      clock.events.map(({ eventType, attempts }) => [
        eventType,
        ...attempts.map(({ statusCode }) => statusCode),
      ]);
    const ids = { workspaceId: clock.workspaceId, addonId: clock.addonId };
    await clock.advance(60_000);
    expect(answers()).toEqual([
      ["NEW_TIME_ENTRY", 503, 500],
      ["TIME_ENTRY_DELETED", 503, 204],
    ]);
    expect(await app.failedWebhooks(ids)).toMatchObject([{ event: "NEW_TIME_ENTRY", attempts: 1 }]);
    await clock.advance(660_000);
    expect(answers()).toEqual([
      ["NEW_TIME_ENTRY", 503, 500, 204],
      ["TIME_ENTRY_DELETED", 503, 204],
    ]);
    expect([...kept]).toEqual([]);
    expect(await app.failedWebhooks(ids)).toEqual([]);
  }, 30_000);

  it("throws any other failure", async () => {
    for (const error of [
      await refusal(400, { code: 501, message: "Page size cannot be larger than 5,000." }),
      await refusal(429, { message: "Too many requests" }),
      await refusal(503, {}),
      new Error("The add-on's own mistake"),
      await refusal(401, { code: 1000, message: "Full authentication is required" }),
      // The emulator has no recorded answer, which says nothing about the record.
      await refusal(501, { code: "emulator_unknown", message: "No recorded answer" }),
    ])
      for (const event of ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"])
        await expect(read(() => Promise.reject(error), event)).rejects.toBe(error);
  }, 30_000);
});

describe("isClockifyNotFound", () => {
  it("knows Clockify's two answers and the malformed ID that the bridge does not send", async () => {
    const { MalformedClockifyIdError } = await import("../src/clockify115/guard");
    for (const error of [
      await gone(),
      await refusal(404, null),
      new Error("fetch failed", { cause: new MalformedClockifyIdError() }),
    ])
      expect(await isClockifyNotFound(error)).toBe(true);
    expect(await isClockifyNotFound(await refusal(503, {}))).toBe(false);
  });
});

describe("people", () => {
  const user = (id: string, name: string, roles: object[] = [], status = "ACTIVE") => ({
    id,
    name,
    email: `${id}@x.example`,
    status,
    roles,
  });
  const manages = (role: string, ...ids: string[]) => ({
    role,
    entities: ids.map((id) => ({ id })),
  });
  const people = [
    user("olga", "Olga", [{ role: "WORKSPACE_OWN" }]),
    user("ana", "Ana", [{ role: "WORKSPACE_ADMIN" }]),
    user("petra", "Petra", [manages("PROJECT_MANAGER", "website", "shop")]),
    user("paul", "Paul", [manages("PROJECT_MANAGER", "website")]),
    user("mark", "Mark", [manages("TEAM_MANAGER", "website")]),
  ];
  const list = vi.fn((request: { status: string }) =>
    Promise.resolve(request.status === "ACTIVE" ? people : [...people, user("lea", "Lea")]),
  );

  it("names every manager of a project, reads the people once, and lets the admins stand in", async () => {
    list.mockClear();
    const managersOf = await projectManagers({ users: { list } });
    const ids = (projectId: string) => {
      const { people: found, standIn } = managersOf(projectId);
      return [found.map(({ id }) => id), standIn];
    };
    expect(ids("website")).toEqual([["petra", "paul"], false]);
    expect(ids("shop")).toEqual([["petra"], false]);
    expect(ids("nobody-manages-it")).toEqual([["olga", "ana"], true]);
    expect(list).toHaveBeenCalledOnce();
    expect(list.mock.calls[0]?.[0]).toMatchObject({ status: "ACTIVE", "include-roles": true });
  });

  it("knows the owner and the admins in the list of people", () => {
    const admin = (...roles: object[]) => isWorkspaceAdmin({ roles });
    // The two codes of the recorded lists. The owner's token says OWNER, and no list does.
    expect(admin({ role: "WORKSPACE_OWN" })).toBe(true);
    expect(admin({ role: "WORKSPACE_ADMIN" })).toBe(true);
    expect(admin(manages("TEAM_MANAGER", "ivan"), { role: "WORKSPACE_ADMIN" })).toBe(true);
    expect(admin(manages("TEAM_MANAGER", "ivan"), manages("PROJECT_MANAGER", "shop"))).toBe(false);
    expect(admin()).toBe(false);
    // The recorded lists leave `roles` out when the request does not ask for them.
    expect(() => isWorkspaceAdmin({ roles: undefined })).toThrow('"include-roles": true');
  });

  it("throws when a project manager comes without the projects of the role", async () => {
    // The recordings have `entities` with the ID and the name of each project.
    for (const role of [
      { role: "PROJECT_MANAGER" },
      { role: "PROJECT_MANAGER", entities: ["website"] },
      { role: "PROJECT_MANAGER", projects: [{ id: "website" }] },
    ]) {
      const users = { list: () => Promise.resolve([...people, user("pia", "Pia", [role])]) };
      await expect(projectManagers({ users })).rejects.toThrow("without the projects of the role");
    }
  });

  describe("the team managers of many people", () => {
    const team = (...roles: object[]) => [
      user("olga", "Olga", [{ role: "WORKSPACE_OWN" }]),
      user("mark", "Mark", roles),
      user("tess", "Tess", [manages("TEAM_MANAGER", "ivan")]),
      user("lea", "Lea", [manages("TEAM_MANAGER", "ivan", "ben")], "INACTIVE"),
    ];
    const asked = async (rows: object[], ...found: object[]) => {
      const findUserTeamManagers = vi.fn(() => Promise.resolve(found as never));
      const read = vi.fn(() => Promise.resolve(rows as never));
      const managersOf = await teamManagers({ users: { list: read, findUserTeamManagers } });
      const ids = async (userId: string) => {
        const { people: who, standIn } = await managersOf(userId);
        return [who.map(({ id }) => id), standIn];
      };
      return { ids, read, findUserTeamManagers };
    };

    it("come from one read of the people, without a manager who left, and the admins stand in", async () => {
      const { ids, read, findUserTeamManagers } = await asked(
        team(manages("TEAM_MANAGER", "ivan"), manages("PROJECT_MANAGER", "ben")),
      );
      expect(await ids("ivan")).toEqual([["mark", "tess"], false]);
      // Lea manages Ben and left. Mark manages a project whose ID is not a person's.
      for (const person of ["ben", "nobody-manages-me"])
        expect(await ids(person)).toEqual([["olga"], true]);
      expect(read).toHaveBeenCalledOnce();
      expect(findUserTeamManagers).not.toHaveBeenCalled();
    });

    it.each([
      ["without the people of the team", { role: "TEAM_MANAGER" }],
      [
        "through a user group",
        {
          role: "TEAM_MANAGER",
          entities: [{ id: "group", source: { type: "USER_GROUP", id: "group" } }],
        },
      ],
    ])("come from Clockify for each person when a team is listed %s", async (_form, role) => {
      const { ids, read, findUserTeamManagers } = await asked(
        team(role),
        user("mark", "Mark"),
        user("lea", "Lea"),
      );
      expect(await ids("ben")).toEqual([["mark"], false]);
      expect(findUserTeamManagers).toHaveBeenCalledWith(expect.objectContaining({ userId: "ben" }));
      expect(await (await asked(team(role))).ids("ben")).toEqual([["olga"], true]);
      expect(read).toHaveBeenCalledOnce();
    });
  });

  it("gives two people with one name two labels, and a person without a name their email", async () => {
    const rows = [
      { id: "1", name: "Ana Lee", email: "ana@a.example" },
      { id: "2", name: "Ana Lee", email: "ana@b.example" },
      { id: "3", name: "Ben", email: "ben@a.example" },
      { id: "4", name: "", email: "new@a.example" },
      { id: "5", name: "Kim", email: "" },
      { id: "6", name: "Kim", email: "" },
      { id: "7", name: "Bo", email: "same@a.example" },
      { id: "8", name: "Bo", email: "same@a.example" },
    ];
    const names = await userNames({ users: { list: () => Promise.resolve(rows) } });
    // A handler that has the list already asks Clockify nothing more.
    expect(distinctNames(rows)).toEqual(names);
    expect([...names.values()]).toEqual([
      "Ana Lee (ana@a.example)",
      "Ana Lee (ana@b.example)",
      "Ben",
      "new@a.example",
      "Kim (5)",
      "Kim (6)",
      "Bo (7)",
      "Bo (8)",
    ]);
  });

  it("reads the managers from the emulator's own answer, without one who was deactivated", async () => {
    const emulator = emulateAddon({
      manifest: { key: "k", name: "K", baseUrl: "https://k.example" },
      handler: () => new Response(),
    } as never);
    const { createClockifyClient } = await import("@apet97/clockify115-sdk");
    const { workspaceId, userId, state } = emulator;
    const [owner, other] = state.users;
    const joined = (id: string, membershipStatus = "ACTIVE") => ({
      ...structuredClone(other!),
      id,
      email: `${id}@x.example`,
      roles: [manages("PROJECT_MANAGER", "website")],
      memberships: [
        { userId: id, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus },
      ],
    });
    const petra = "0000000000000000000000c1";
    const paul = "0000000000000000000000c2";
    state.users.splice(0, state.users.length, owner!, joined(petra), joined(paul));
    const client = createClockifyClient({
      apiKey: "test",
      baseUrl: emulator.backendUrl,
      fetch: emulator.fetch,
    } as never);
    const users = {
      list: (request: object) => client.users.list({ workspaceId, ...request } as never),
    };
    const before = await projectManagers({ users });
    expect(before("website").people).toHaveLength(2);
    state.users[1] = joined(petra, "INACTIVE");
    const after = await projectManagers({ users });
    expect(after("website").people.map(({ id }) => id)).toEqual([paul]);
    expect(after("shop")).toMatchObject({ people: [{ id: userId }], standIn: true });
    await emulator.close();
  }, 30_000);
});

describe("the fingerprint of an entry", () => {
  const [project, task, tag, other, field, second] = Array.from({ length: 6 }, (_, index) =>
    String(index + 1).repeat(24),
  ) as [string, string, string, string, string, string];
  const seen = {
    id: "a",
    description: "Work",
    billable: true,
    projectId: project,
    taskId: task,
    tagIds: [tag, other],
    type: "REGULAR",
    timeInterval: { start: at("09:00"), end: at("10:00") as string | null, duration: "PT1H" },
    customFieldValues: [
      { customFieldId: field, timeEntryId: "a", value: "AB-1" as unknown, name: "Ticket" },
      { customFieldId: second, timeEntryId: "a", value: null as unknown, name: "Note" },
    ],
  };

  it("changes with every field that a person can edit", async () => {
    const { timeInterval, customFieldValues } = seen;
    const valued = (value: unknown) => [{ ...customFieldValues[0]!, value }, customFieldValues[1]!];
    const changes: object[] = [
      { description: "Work " },
      { billable: false },
      { projectId: other, taskId: null },
      { taskId: null },
      { tagIds: [tag] },
      { type: "BREAK" },
      { timeInterval: { ...timeInterval, start: at("09:01") } },
      { timeInterval: { ...timeInterval, end: at("10:01") } },
      { timeInterval: { ...timeInterval, end: null } },
      { customFieldValues: valued("AB-2") },
      { customFieldValues: valued(null) },
      { customFieldValues: valued(["AB-1"]) },
    ];
    const texts = await Promise.all(
      [{}, ...changes].map((change) => entryFingerprint({ ...seen, ...change })),
    );
    expect(new Set(texts).size).toBe(texts.length);
  });

  it("stays the same when another answer writes the same entry in another way", async () => {
    const same = {
      ...seen,
      isLocked: true,
      tagIds: seen.tagIds.toReversed(),
      timeInterval: { start: `${DAY}T10:00:00.000+01:00`, end: `${DAY}T11:00:00+01:00` },
      customFieldValues: [{ customFieldId: field, sourceType: "WORKSPACE", value: "AB-1" }],
    };
    expect(await entryFingerprint(same)).toBe(await entryFingerprint(seen));
    const [empty, none] = ["", null].map((description) =>
      entryFingerprint({ ...seen, description }),
    );
    expect(await empty).toBe(await none);
  });

  it("refuses an entry that lacks a field, because nobody can compare it", async () => {
    const { customFieldValues: _, ...without } = seen;
    await expect(entryFingerprint(without)).rejects.toMatchObject({ name: "UnsafeUpdateError" });
  });

  it("is the same for an entry of the list and of a single read", async () => {
    const emulator = emulateAddon({
      manifest: { key: "records", baseUrl: "https://records.example" },
    } as never);
    onTestFinished(() => emulator.close());
    const workspace = `${emulator.backendUrl}/workspaces/${emulator.workspaceId}`;
    const read = async (path: string) => (await emulator.fetch(workspace + path)).json();
    const listed = (await read(`/user/${emulator.userId}/time-entries`)) as { id: string }[];
    expect(listed.length).toBeGreaterThan(0);
    for (const entry of listed)
      expect(await entryFingerprint((await read(`/time-entries/${entry.id}`)) as object)).toBe(
        await entryFingerprint(entry),
      );
  });
});

describe("the plan of an import", () => {
  const window = { from: "2026-11-02", to: "2026-11-08" };
  const OTHER_DAY = "2026-11-05";
  const piece = (occurrence: string, text = occurrence, day = DAY) => ({
    occurrence,
    day,
    entry: text,
  });
  const row = (occurrence: string, written = occurrence, day = DAY): ImportedPiece => ({
    occurrence,
    day,
    entryId: `entry-${occurrence}`,
    written,
  });
  const plan = (
    source: ReturnType<typeof piece>[],
    stored: ImportedPiece[],
    current: Record<string, string>,
  ) =>
    planImport({
      window,
      source,
      stored,
      current: new Map(Object.entries(current).map(([key, text]) => [`entry-${key}`, text])),
      fingerprint: (text) => text,
      seriesOf: (occurrence) => (occurrence.includes("#") ? occurrence.split("#")[0]! : null),
    });
  const nothing = { create: [], update: [], remove: [], left: [], held: [] };

  it("writes nothing when nothing changed", () => {
    expect(plan([piece("a")], [row("a")], { a: "a" })).toEqual(nothing);
  });
  it("creates a new piece, updates a changed one and removes a lost one", () => {
    expect(
      plan([piece("new"), piece("a", "a2")], [row("a"), row("lost")], { a: "a", lost: "lost" }),
    ).toEqual({
      ...nothing,
      create: [piece("new")],
      update: [{ ...piece("a", "a2"), entryId: "entry-a", was: row("a") }],
      remove: [row("lost")],
    });
  });
  it("moves the entry itself when its event moves to another day", () => {
    const moved = piece("a", "a2", OTHER_DAY);
    for (const now of ["a", "a2"])
      expect(plan([moved], [row("a")], { a: now })).toEqual({
        ...nothing,
        update: [{ ...moved, entryId: "entry-a", was: row("a") }],
      });
  });
  it("leaves an entry that a person changed or deleted, also when the source changed or lost it", () => {
    for (const source of [[piece("a"), piece("b")], [piece("a", "a2"), piece("b", "b2")], []])
      expect(plan(source, [row("a"), row("b")], { a: "mine" })).toEqual({
        ...nothing,
        left: [
          { ...row("a"), by: "changed" },
          { ...row("b"), by: "deleted" },
        ],
      });
  });
  it("says where the event of an entry moved that a person changed or deleted, and never books it again", () => {
    const moved = piece("a", "a2", OTHER_DAY);
    for (const [current, by] of [
      [{ a: "mine" }, "changed"],
      [{}, "deleted"],
    ] as const) {
      expect(plan([moved], [row("a")], current)).toEqual({
        ...nothing,
        left: [{ ...row("a"), by, moved }],
      });
      // The add-on stored the row at the new place.
      const there = row("a", "a", OTHER_DAY);
      expect(plan([moved], [there], current)).toEqual({ ...nothing, left: [{ ...there, by }] });
    }
  });
  it("holds an event that moved here from a day before the window, where its entry stays", () => {
    const moved = piece("a", "a", OTHER_DAY);
    expect(plan([moved], [row("a", "a", "2026-11-01")], {})).toEqual({ ...nothing, held: [moved] });
  });
  it("creates the next day of an event that still covers its earlier days", () => {
    const [before, changed, next] = [
      piece("a", "a", "2026-11-01"),
      piece("a"),
      piece("a", "a", OTHER_DAY),
    ];
    expect(
      plan([before!, changed!, next!], [row("a", "a", "2026-11-01"), row("a")], { a: "mine" }),
    ).toEqual({ ...nothing, create: [next], left: [{ ...row("a"), by: "changed" }] });
  });
  it("records an update that Clockify applied although its answer was lost", () => {
    expect(plan([piece("a", "a2")], [row("a")], { a: "a2" })).toEqual({
      ...nothing,
      update: [{ ...piece("a", "a2"), entryId: "entry-a", was: row("a") }],
    });
  });
  it("does not touch a piece outside the window", () => {
    const old = "2026-11-01";
    expect(plan([], [row("old", "old", old)], { old: "old" })).toEqual(nothing);
    expect(plan([piece("a", "a", old), piece("b", "b", "2026-11-09")], [], {})).toEqual(nothing);
  });
  it("refuses two pieces of one event on one day", () => {
    expect(() => plan([piece("a"), piece("a")], [], {})).toThrow("original start");
  });

  // The occurrence holds the original start, so a series that moves has other occurrences.
  const day = (date: number) => `2026-11-0${date}`;
  const standup = (date: number, hour = "09") =>
    piece(`standup#${day(date)}T${hour}`, "standup", day(date));
  const booked = (date: number) => row(`standup#${day(date)}T09`, "standup", day(date));
  const stays = (...dates: number[]) =>
    Object.fromEntries(dates.map((date) => [`standup#${day(date)}T09`, "standup"]));
  const moves = (from: number, to: ReturnType<typeof piece>) => ({
    ...to,
    entryId: booked(from).entryId,
    was: booked(from),
  });

  it.each([
    ["to another hour", [2, 4, 6], [standup(2, "10"), standup(4, "10"), standup(6, "10")]],
    ["to the next day", [2, 4, 6], [standup(3), standup(5), standup(7)]],
    ["to the day before", [4, 6, 8], [standup(3), standup(5), standup(7)]],
  ])("moves each entry of a series that a person moves %s", (_, dates, source) => {
    expect(plan(source, dates.map(booked), stays(...dates))).toEqual({
      ...nothing,
      update: dates.map((date, index) => moves(date, source[index]!)),
    });
  });
  it("books no event of a moved series again whose entry a person changed or deleted", () => {
    // One event and all that follow it moved. The first one stays.
    const source = [standup(2), standup(5), standup(7)];
    const stored = [2, 4, 6].map(booked);
    const current = { ...stays(2), "standup#2026-11-04T09": "mine" };
    const left = [
      { ...booked(4), by: "changed", moved: source[1] },
      { ...booked(6), by: "deleted", moved: source[2] },
    ];
    expect(plan(source, stored, current)).toEqual({ ...nothing, left });
    const there = left.map(({ entryId, written, moved }) => ({
      occurrence: moved!.occurrence,
      day: moved!.day,
      entryId,
      written,
    }));
    expect(plan(source, [stored[0]!, ...there], current)).toEqual({
      ...nothing,
      left: there.map((row, index) => ({ ...row, by: left[index]!.by })),
    });
  });
  it("does not take the next event of a series for the new place of one that the source lost", () => {
    const stored = [2, 4, 6].map(booked);
    for (const [current, rest] of [
      [stays(2, 4, 6), { remove: [booked(6)] }],
      [stays(2, 4), { left: [{ ...booked(6), by: "deleted" }] }],
    ] as const)
      expect(plan([standup(2), standup(4), standup(8)], stored, current)).toEqual({
        ...nothing,
        ...rest,
        create: [standup(8)],
      });
  });
  it("does not take a new event one step before the one that the source lost for its new place", () => {
    // The series begins one step earlier now, and its second event is gone.
    expect(plan([standup(2), standup(6)], [4, 6].map(booked), stays(4, 6))).toEqual({
      ...nothing,
      create: [standup(2)],
      remove: [booked(4)],
    });
  });
  it("holds the only new event of a series when the only old one is gone and a person touched its entry", () => {
    // It is the next one of a weekly series, or the old one moved there. With one event on each side nobody can tell.
    for (const [current, by] of [
      [{}, "deleted"],
      [{ "standup#2026-11-02T09": "mine" }, "changed"],
    ] as const) {
      const left = { ...booked(2), by };
      expect(plan([standup(8)], [booked(2)], current)).toEqual({
        ...nothing,
        left: [left],
        held: [standup(8)],
      });
      // Another hour of the same day is no later event of the series.
      expect(plan([standup(2, "10")], [booked(2)], current)).toEqual({
        ...nothing,
        left: [{ ...left, moved: standup(2, "10") }],
      });
      // The event after it shows the step of the series.
      expect(plan([standup(5), standup(8)], [booked(2)], current)).toEqual({
        ...nothing,
        create: [standup(5), standup(8)],
        left: [left],
      });
    }
    // Nobody touched the entry, so it can follow in both cases.
    expect(plan([standup(8)], [booked(2)], stays(2))).toEqual({
      ...nothing,
      update: [moves(2, standup(8))],
    });
  });
  it("does not take an event of another series, or one that does not repeat, for a moved one", () => {
    const other = piece("review#2026-11-03T09", "review", day(3));
    expect(plan([other, piece("call", "call", day(3))], [booked(2)], {})).toEqual({
      ...nothing,
      create: [other, piece("call", "call", day(3))],
      left: [{ ...booked(2), by: "deleted" }],
    });
  });
});
