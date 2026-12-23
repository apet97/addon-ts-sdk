import { describe, expect, it, onTestFinished } from "vitest";
import { operations } from "@apet97/clockify115-sdk/operations";
import * as updates from "@apet97/clockify115-sdk/updates";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { defineAddon, json } from "../src/define";
import {
  assertInvariants,
  checkInvariants,
  INVARIANT_KEPT_FIELDS,
  openTwin,
  updateBody,
  watchUpdates,
} from "../src/testing";

type Json = Record<string, unknown>;

const scopes = [
  ...new Set(
    [...operations().values()].flatMap(({ addonScope }) =>
      "scope" in addonScope ? addonScope.scope : [],
    ),
  ),
];
const manifest = {
  schemaVersion: "1.3",
  key: "updates",
  name: "Updates",
  baseUrl: "https://updates.example",
  scopes,
  lifecycle: [],
  webhooks: [],
  components: [],
};

/** An emulator with watched updates, and requests of the owner and of the add-on to it. */
function workspace(handler = () => Promise.resolve(new Response(null, { status: 200 }))) {
  const clock = emulateAddon({
    manifest,
    handler,
    decisions: "model",
    role: "owner",
    rateLimit: false,
  } as unknown as Parameters<typeof emulateAddon>[0]);
  onTestFinished(() => clock.close());
  const log = watchUpdates(clock);
  const send = async (token: Json, method: string, path: string, body?: object) => {
    const form = body instanceof FormData;
    const response = await clock.fetch(
      new Request(`${clock.url}/workspaces/${clock.workspaceId}${path}`, {
        method,
        headers: {
          ...(token as Record<string, string>),
          ...(body && !form && { "content-type": "application/json" }),
        },
        ...(body && { body: form ? body : JSON.stringify(body) }),
      }),
    );
    const text = await response.text();
    expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
    return (text ? JSON.parse(text) : undefined) as Json;
  };
  return {
    clock,
    log,
    owner: (method: string, path: string, body?: object) => send({}, method, path, body),
    addon: (method: string, path: string, body?: object) =>
      send({ "X-Addon-Token": clock.authToken }, method, path, body),
  };
}

const form = (fields: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields))
    for (const item of [value].flat()) data.append(name, item);
  return data;
};

/** The seeded project that both seeded members see. */
const PROJECT = "000000000000000000000a01";
const project = { name: "Site", isPublic: true, billable: true, note: "Ask Ann" };

describe("watchUpdates", { timeout: 30_000 }, () => {
  it("names the operation, the record, each field that a partial update reset, and the way to keep it", async () => {
    const { owner, addon, log } = workspace();
    await owner("PUT", `/projects/${PROJECT}`, project);
    const current = await owner("GET", `/projects/${PROJECT}`);
    const changes = { hourlyRate: { amount: 8000 } };
    await addon("PUT", `/projects/${PROJECT}`, updates.projectUpdate.body(current, changes));
    expect(log.lost).toEqual([]);
    // Clockify keeps the note of a project that the body leaves out, and resets these two (updateProject.clears).
    for (let time = 0; time < 2; time++)
      await addon("PUT", `/projects/${PROJECT}`, { name: "Site", ...changes });
    expect(log.lost).toEqual([
      "E_PARTIAL_UPDATE projects.update changed billable from true to false, isPublic from true to false in the " +
        `record ${PROJECT} ("Site"), and its body does not name these fields. Clockify resets what an update leaves ` +
        "out. Read the record first (current), and send projectUpdate.body(current, { ...changes }) from " +
        '"@apet97/clockify115-sdk/updates". To reset a field on purpose, name it in the body.',
    ]);
  });

  it("looks into a list, a group of fields, a form and an update of many entries", async () => {
    const { clock, owner, addon, log } = workspace();
    const lost = () =>
      log.lost.map((text) => /^E_PARTIAL_UPDATE (.*?) in the record/.exec(text)?.[1]);
    const me = clock.userId;
    await owner("PATCH", `/projects/${PROJECT}/memberships`, {
      memberships: [{ userId: me, hourlyRate: { amount: 5000 } }],
    });
    await addon("PATCH", `/projects/${PROJECT}/memberships`, { memberships: [{ userId: me }] });
    await owner("PATCH", `/projects/${PROJECT}/estimate`, {
      timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, resetOption: "MONTHLY" },
    });
    await addon("PATCH", `/projects/${PROJECT}/estimate`, {
      timeEstimate: { estimate: "PT20H", type: "MANUAL", active: true },
    });
    const spent = {
      amount: "10",
      categoryId: String(clock.state.expenseCategories[0]!.id),
      date: "2026-12-15T00:00:00Z",
      projectId: PROJECT,
      userId: me,
    };
    const expense = await owner(
      "POST",
      "/expenses",
      form({ ...spent, notes: "Taxi", billable: "true" }),
    );
    // An update of an expense takes only what changeFields names, so the first one loses nothing.
    for (const changeFields of [["AMOUNT"], ["AMOUNT", "NOTES"]])
      await addon("PUT", `/expenses/${String(expense.id)}`, form({ ...spent, changeFields }));
    const day = { start: "2026-12-15T09:00:00Z", end: "2026-12-15T10:00:00Z", projectId: PROJECT };
    const entry = await owner("POST", "/time-entries", {
      ...day,
      description: "Work",
      tagIds: [clock.state.tags[0]!.id],
    });
    await addon("PUT", `/user/${me}/time-entries`, [
      { id: entry.id, ...day, description: "More work" },
    ]);
    expect(lost()).toEqual([
      `projects.updateMemberships changed memberships[${me}].hourlyRate from {"amount":5000} to nothing`,
      'projects.updateEstimate changed timeEstimate.resetOption from "MONTHLY" to nothing',
      'expenses.update changed notes from "Taxi" to nothing',
      `timeEntries.startTimer changed tagIds from ["${String(clock.state.tags[0]!.id)}"] to nothing`,
    ]);
  });

  it("says how to take the last person off a task, which the builder does not send", async () => {
    const { clock, owner, addon, log } = workspace();
    const task = clock.state.tasks.find(({ projectId }) => projectId === PROJECT)!;
    const path = `/projects/${PROJECT}/tasks/${String(task.id)}`;
    await owner("PUT", path, { name: "Paint", assigneeIds: [clock.userId] });
    const current = await owner("GET", path);
    const body = updates.taskUpdate.body(current, { assigneeIds: [] });
    // Clockify accepts and clears an empty list (live-task-empty-lists.json).
    await addon("PUT", path, { ...body, assigneeIds: [] });
    expect((await owner("GET", path)).assigneeIds).toEqual([]);
    expect(log.lost).toEqual([]);
    await owner("PUT", path, { name: "Paint", assigneeIds: [clock.userId] });
    await addon("PUT", path, { name: "Paint" });
    expect(log.lost).toEqual([
      expect.stringMatching(
        /name it in the body: \{ \.\.\.taskUpdate\.body\(current, \{ \.\.\.changes \}\), assigneeIds: \[\] \}\.$/,
      ),
    ]);
  });

  it("keeps the default value of a project's custom field with the code that it recommends", async () => {
    const { owner, addon, log } = workspace();
    const fields = () => owner("GET", `/projects/${PROJECT}/custom-fields`) as Promise<unknown>;
    const field = await owner("POST", "/custom-fields", {
      name: "Area",
      type: "TXT",
      entityType: "TIMEENTRY",
      status: "VISIBLE",
    });
    const path = `/projects/${PROJECT}/custom-fields/${String(field.id)}`;
    await owner("PATCH", path, { defaultValue: "y", status: "INVISIBLE" });
    const [current] = (await fields()) as {
      projectDefaultValues?: { projectId: string; value: unknown }[];
    }[];
    const code = updateBody(operations().get("customFields.updateForProject")!, updates)!;
    const build = new Function(
      "projectCustomFieldUpdate",
      "current",
      "projectId",
      "changes",
      `return ${code}`,
    ) as (...given: unknown[]) => object;
    const body = build(updates.projectCustomFieldUpdate, current, PROJECT, { status: "VISIBLE" });
    expect(body).toEqual({ defaultValue: "y", status: "VISIBLE" });
    await addon("PATCH", path, body);
    expect(log.lost).toEqual([]);
  });

  it("sees a loss whose answer never came, and blames no write for what another one changed meanwhile", async () => {
    let write: (() => Promise<unknown>) | undefined;
    const { clock, owner, addon, log } = workspace(async () => {
      await write?.();
      return new Response(null, { status: 200 });
    });
    await owner("PUT", `/projects/${PROJECT}`, project);
    // The emulator delivers PROJECT_UPDATED before it answers the update, and the handler of the add-on writes too.
    const nested = emulateAddon({
      manifest: {
        ...manifest,
        webhooks: [{ event: "PROJECT_UPDATED", path: "/hook" }],
      },
      decisions: "model",
      role: "owner",
      rateLimit: false,
      handler: async (request: Request) => {
        if (request.headers.has("clockify-webhook-event-type")) await write?.();
        return new Response(null, { status: 200 });
      },
    } as unknown as Parameters<typeof emulateAddon>[0]);
    onTestFinished(() => nested.close());
    const seen = watchUpdates(nested);
    await nested.sendLifecycle("INSTALLED");
    const put = (body: object) =>
      nested.fetch(
        new Request(`${nested.url}/workspaces/${nested.workspaceId}/projects/${PROJECT}`, {
          method: "PUT",
          headers: { "X-Addon-Token": nested.authToken, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    await put({ ...project, archived: false });
    write = async () => {
      write = undefined;
      await put({ ...project, note: "Ask Bob", archived: false, billable: false });
    };
    await put({ ...project, archived: false });
    expect(write).toBeUndefined();
    expect(seen.lost).toEqual([]);

    clock.inject({ kind: "timeout-after-write", operation: "projects.update", remaining: 1 });
    await expect(addon("PUT", `/projects/${PROJECT}`, { name: "Site" })).rejects.toThrow(
      /timed out/i,
    );
    expect(log.lost).toEqual([expect.stringMatching(/^E_PARTIAL_UPDATE projects\.update changed/)]);
  });
});

describe("updateBody", () => {
  it("names each body builder of the SDK at the operation that it is for", () => {
    const named = new Map<string, string>();
    for (const [name, operation] of operations()) {
      const code = updateBody(operation, updates);
      if (code) named.set(name, code);
    }
    expect(named.get("projects.update")).toBe("projectUpdate.body(current, { ...changes })");
    // PATCHes that replace a list or a group of fields: a member who is not in the list loses the project.
    expect(named.get("projects.updateMemberships")).toBe(
      "projectMembershipsBody(current, { ...changes })",
    );
    expect(named.get("projects.updateEstimate")).toBe(
      "projectEstimateBody(current, { ...changes })",
    );
    // The default value of a field in a project is in a row of the field. From the field itself the builder reads none.
    expect(named.get("customFields.updateForProject")).toBe(
      "projectCustomFieldUpdate.body(current.projectDefaultValues?.find((row) => row.projectId === projectId) ?? {}, { ...changes })",
    );
    // timeEntriesBulkUpdate does not add the end of an entry, which Clockify needs.
    expect(named.get("timeEntries.startTimer")).toBe(
      "current.map((entry) => ({ id: entry.id, ...timeEntryUpdate.body(entry, { ...changes }) }))",
    );
    const builders = Object.keys(updates).filter((name) => /(?:Update|Body)$/.test(name));
    const used = [...named.values()].join(" ");
    expect(builders.filter((name) => !used.includes(name))).toEqual(["timeEntriesBulkUpdate"]);
  });
});

/** An add-on that sets a rate. With `keep` it builds the body from the project, and else it sends only what it changes. */
const addon = defineAddon({
  key: "project-rate",
  name: "Project rate",
  baseUrl: "https://rates.example",
  minimalSubscriptionPlan: "PRO",
  actions: (action) => ({
    rate: action({
      uses: ["projects.get", "projects.update"],
      async handler(ctx) {
        const { projectId, keep } = ctx.body as { projectId: string; keep: boolean };
        const current = await ctx.clockify.projects.get({ projectId });
        const changes = { name: current.name, hourlyRate: { amount: 8000 } };
        await ctx.clockify.projects.update({
          projectId,
          body: keep ? updates.projectUpdate.body(current, changes) : changes,
        });
        return json({ ok: true });
      },
    }),
  }),
});

describe("an add-on whose update resets what it does not name", { timeout: 60_000 }, () => {
  /** The seeded project that everybody sees. */
  const projectId = "000000000000000000000a03";

  it("fails checkInvariants, with no rule of the suite about it", async () => {
    const run = (keep: boolean) =>
      checkInvariants({
        addon,
        runs: 1,
        length: 1,
        // A rule must say what it compared. This one compares a record, and no update.
        invariants: [
          {
            name: "the suite looks at something else",
            check: (world) => world.compared(1, "a workspace"),
          },
        ],
        steps: [
          {
            name: "set the rate",
            async run(world) {
              const { status } = await world.action("/actions/rate", { projectId, keep });
              expect(status).toBe(200);
            },
          },
        ],
      });
    assertInvariants(await run(true));
    const { ok, failures } = await run(false);
    expect(ok).toBe(false);
    expect(failures).toEqual([
      expect.objectContaining({
        invariant: INVARIANT_KEPT_FIELDS,
        phase: "step",
        message: expect.stringMatching(
          /^E_PARTIAL_UPDATE projects\.update changed isPublic from true to false in the record 0+a03/,
        ) as string,
      }),
    ]);
  });

  it("is in the updates of the twin", async () => {
    const twin = await openTwin({ addon, emulate: emulateAddon });
    onTestFinished(() => twin.close());
    const rate = (keep: boolean) =>
      twin.call("/actions/rate", { method: "POST", body: { projectId, keep } });
    expect((await rate(true)).status).toBe(200);
    expect(twin.updates.lost).toEqual([]);
    expect((await rate(false)).status).toBe(200);
    expect(twin.updates.lost).toEqual([
      expect.stringMatching(/^E_PARTIAL_UPDATE projects\.update changed isPublic/),
    ]);
  });
});
