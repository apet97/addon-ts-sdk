import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { decodeWebhookPayload } from "@apet97/clockify115-sdk/webhook-codecs";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import { generateFromSpec, proposeAddon, startAddonRequest } from "create-clockify-addon";
import { describe, expect, it, onTestFinished } from "vitest";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import { webhookExample } from "../../create-clockify-addon/src/webhook-example.mjs";

const repository = resolve(import.meta.dirname, "../..");
const bin = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");
// A proposal type-checks the invariants, which takes longer than the usual limit.
const timeoutMs = 300_000;
const base = {
  specVersion: 2,
  key: "entry-watch",
  name: "Entry watch",
  description: "Watches time entries.",
  runtime: "node",
  store: "sqlite",
};
const tables = {
  migrations: [
    {
      version: 1,
      statements: ["CREATE TABLE seen (workspace_id TEXT NOT NULL, id TEXT NOT NULL)"],
    },
  ],
};
const oneInvariant = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "the add-on answers", description: "A delivery never fails.", check: (world) => world.compared(1, "an answer") }],
  steps: [{ name: "a person saves an entry", run: () => undefined }],
});
`;
const wholeStory = ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"];
const timeOff = [
  "TIME_OFF_REQUESTED",
  "TIME_OFF_REQUEST_UPDATED",
  "TIME_OFF_REQUEST_APPROVED",
  "TIME_OFF_REQUEST_REJECTED",
  "TIME_OFF_REQUEST_WITHDRAWN",
];
/**
 * Clockify sends these beside the events of the story, as recorded on its page: a split also sends TIME_ENTRY_UPDATED
 * for the first part and NEW_TIME_ENTRY for the second, and an undone deletion also sends NEW_TIME_ENTRY.
 */
const repeated = ["TIME_ENTRY_SPLIT", "TIME_ENTRY_RESTORED"];

/** The refusal of a spec with these webhooks, or undefined when the spec is accepted. */
function refusal(webhooks: object, rest: object = {}) {
  try {
    compileSpec({ ...base, webhooks, ...rest });
    return undefined;
  } catch (error) {
    return error as { code: string; item: string; reason: string };
  }
}
/** The events that the advice asks for. */
const asked = (events: string | string[], rest?: object) =>
  /^Add (.*?)\. /.exec(refusal({ w: { events } }, rest)?.reason ?? "")?.[1]?.split(/, | and /) ??
  [];

describe("the events that a spec must receive", () => {
  it.each([
    ["NEW_TIME_ENTRY", ["TIMER_STOPPED", "TIME_ENTRY_UPDATED"]],
    // When a person splits a running timer, only TIME_ENTRY_UPDATED tells that the first part has ended.
    ["TIMER_STOPPED", ["TIME_ENTRY_UPDATED"]],
    ["TIME_ENTRY_UPDATED", ["TIMER_STOPPED"]],
    // It names only the first part of a split.
    ["TIME_ENTRY_SPLIT", ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED"]],
    ["TIME_ENTRY_DELETED", ["TIME_ENTRY_RESTORED"]],
    ["EXPENSE_DELETED", ["EXPENSE_RESTORED"]],
    // Without tables these are complete: a reaction to one event keeps no copy that goes stale.
    ["TIME_ENTRY_RESTORED", []],
    ["NEW_TIMER_STARTED", []],
    ["NEW_PROJECT", []],
    ["CLIENT_UPDATED", []],
    ["NEW_APPROVAL_REQUEST", []],
    ["APPROVAL_REQUEST_STATUS_UPDATED", []],
    ["TIME_OFF_REQUESTED", []],
    ["TIME_OFF_REQUEST_APPROVED", []],
  ])("asks an add-on without tables that receives %s for %j", (event, missing) => {
    expect(asked(event)).toEqual(missing);
  });

  it.each([
    [["NEW_TIME_ENTRY"], wholeStory.slice(1)],
    [["TIME_ENTRY_DELETED"], wholeStory.slice(0, 3)],
    [["TIME_ENTRY_SPLIT"], wholeStory],
    [["TIME_ENTRY_RESTORED"], wholeStory],
    [wholeStory, []],
    [["PROJECT_UPDATED"], ["NEW_PROJECT", "PROJECT_DELETED"]],
    [["NEW_TASK", "TASK_UPDATED"], ["TASK_DELETED"]],
    [["NEW_PROJECT"], []],
    [["EXPENSE_CREATED"], ["EXPENSE_UPDATED", "EXPENSE_DELETED", "EXPENSE_RESTORED"]],
    [["USER_DEACTIVATED_ON_WORKSPACE"], ["USER_ACTIVATED_ON_WORKSPACE"]],
    // An add-on that keeps who is away must also learn of a change, a rejection and a withdrawal.
    [["TIME_OFF_REQUEST_APPROVED"], timeOff.filter((name) => !name.endsWith("APPROVED"))],
    // A request waits for a decision, so a stored one goes stale without the events of the decision.
    [["TIME_OFF_REQUESTED"], timeOff.slice(1)],
    [timeOff, []],
    // The recordings show no event that completes this one.
    [["NEW_INVOICE"], []],
    [["NEW_APPROVAL_REQUEST"], ["APPROVAL_REQUEST_STATUS_UPDATED"]],
    [["NEW_APPROVAL_REQUEST", "APPROVAL_REQUEST_STATUS_UPDATED"], []],
    // It brings each later state of a request, so nothing goes stale without NEW_APPROVAL_REQUEST.
    [["APPROVAL_REQUEST_STATUS_UPDATED"], []],
  ])("asks an add-on with tables that receives %j for %j", (events, missing) => {
    expect(asked(events, tables)).toEqual(missing);
  });

  it("counts the events of every webhook of the spec, and names the webhook to change", () => {
    const [first, ...others] = wholeStory;
    expect(refusal({ a: { events: first }, b: { events: others } }, tables)).toBeUndefined();
    expect(refusal({ tags: { events: "NEW_TAG" }, a: { events: "NEW_TIME_ENTRY" } })).toMatchObject(
      {
        code: "E_WEBHOOK_EVENTS",
        item: "webhooks.a.events",
      },
    );
  });

  it("asks for the event that tells of an undone deletion when a reason leaves NEW_TIME_ENTRY out", () => {
    const without = { NEW_TIME_ENTRY: "It only watches entries that it knows." };
    const events = ["TIMER_STOPPED", "TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"];
    expect(refusal({ w: { events, without } }, tables)).toMatchObject({
      code: "E_WEBHOOK_EVENTS",
      reason: expect.stringMatching(/^Add TIME_ENTRY_RESTORED\. A person can undo a deletion\./),
    });
    expect(
      refusal({ w: { events: [...events, "TIME_ENTRY_RESTORED"], without } }, tables),
    ).toBeUndefined();
  });

  it("says what each missing event reports and how to leave it out", () => {
    const { reason } = refusal({ w: { events: ["NEW_TIME_ENTRY"] } })!;
    expect(reason).toContain("Clockify reports a stopped timer only with TIMER_STOPPED");
    expect(refusal({ w: { events: ["TIME_ENTRY_SPLIT"] } })!.reason).toContain(
      "NEW_TIME_ENTRY names each entry that a person adds, the second part of a split entry",
    );
    expect(reason).toContain('"without": { "TIMER_STOPPED": "');
    expect(reason).not.toContain("schemaVersion");
    expect(
      refusal({ w: { events: ["TIME_ENTRY_DELETED"] } }, { schemaVersion: "1.3" })!.reason,
    ).toContain("set schemaVersion to 1.5 or later");
  });

  it("names the webhook or component whose value an older manifest schema does not have", () => {
    const refused = (rest: object) => refusal({}, { webhooks: undefined, ...rest });
    // The first webhook has two events, so the place in the manifest is not the place in the spec.
    const webhooks = {
      entries: { events: [...wholeStory] },
      expenses: { events: "EXPENSE_CREATED" },
    };
    const components = {
      home: { type: "sidebar", label: "Home" },
      fix: { type: "timeentries.action.uiblocks", label: "Fix" },
    };
    expect(refused({ webhooks, schemaVersion: "1.3" })).toMatchObject({
      code: "E_SPEC_SCHEMA",
      item: "webhooks.expenses.events",
      reason: expect.stringContaining("Manifest schema 1.3 does not have EXPENSE_CREATED."),
    });
    expect(refused({ components, schemaVersion: "1.5" })).toMatchObject({
      code: "E_SPEC_SCHEMA",
      item: "components.fix.type",
      reason: expect.stringMatching(
        /1\.5 does not have timeentries\.action\.uiblocks\. Remove schemaVersion/,
      ),
    });
    expect(refused({ webhooks, components })).toBeUndefined();
  });

  it(
    "takes a reason for an event that is left out, shows it in the proposal and refuses one that nothing needs",
    async () => {
      const reason = "Only entries that people type in need a check.";
      const left = { w: { events: "NEW_TIME_ENTRY", without: { TIMER_STOPPED: reason } } };
      const { manifest } = compileSpec({ ...base, webhooks: left });
      expect(manifest.webhooks.map(({ event }: { event: string }) => event)).toEqual([
        "NEW_TIME_ENTRY",
      ]);
      for (const without of [{ TIME_ENTRY_SPLIT: reason }, { NEW_TIME_ENTRY: reason }])
        expect(
          refusal({ w: { events: ["NEW_TIME_ENTRY", "TIMER_STOPPED"], without } }),
        ).toMatchObject({
          code: "E_WEBHOOK_EVENTS",
          item: `webhooks.w.without.${Object.keys(without)[0]}`,
        });
      expect(
        refusal({ w: { events: "NEW_TIME_ENTRY", without: { TIMER_STOPED: reason } } }),
      ).toMatchObject({
        code: "E_WEBHOOK_EVENT_UNKNOWN",
        item: "$.webhooks.w.without.TIMER_STOPED",
      });
      // The last one is the placeholder of the advice, copied as it is.
      const [, copied] = /"TIMER_STOPPED": "(<.*>)"/.exec(
        refusal({ w: { events: "NEW_TIME_ENTRY" } })!.reason,
      )!;
      for (const empty of ["", " ", "\n", copied])
        expect(
          refusal({ w: { events: "NEW_TIME_ENTRY", without: { TIMER_STOPPED: empty } } }),
          JSON.stringify(empty),
        ).toMatchObject({
          code: "E_SPEC_SCHEMA",
          item: "$.webhooks.w.without.TIMER_STOPPED",
        });

      const directory = await mkdtemp(join(tmpdir(), "webhook-events-"));
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      await startAddonRequest({ directory, request: "Check each entry that a person types in." });
      const at = (name: string) => join(directory, name);
      await writeFile(at("workflow/invariants.ts"), oneInvariant);
      await writeFile(
        at("addon.spec.json"),
        JSON.stringify({
          ...base,
          webhooks: left,
          decisions: { "period.runningTimers": { choice: "skipped", by: "answered" } },
        }),
      );
      await proposeAddon({ directory });
      const proposal = await readFile(at("workflow/PROPOSAL.md"), "utf8");
      expect(proposal).toContain(`leaves out TIMER_STOPPED on purpose: ${reason}`);
    },
    timeoutMs,
  );

  it(
    "gives no advice to a webhook whose job reads, and never advises once for an event that can return",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "webhook-advice-"));
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      await startAddonRequest({ directory, request: "Keep a copy of the workspace's tags." });
      await writeFile(join(directory, "workflow/invariants.ts"), oneInvariant);
      const proposal = async (
        jobs?: object,
        events = ["NEW_TAG", "TAG_UPDATED", "TAG_DELETED"],
      ) => {
        const webhooks = { tags: { events } };
        await writeFile(
          join(directory, "addon.spec.json"),
          JSON.stringify({ ...base, ...tables, webhooks, ...(jobs && { jobs }) }),
        );
        await proposeAddon({ directory });
        return readFile(join(directory, "workflow/PROPOSAL.md"), "utf8");
      };
      const alone = await proposal();
      expect(alone).toContain("`webhooks.tags` calls no operation to read the current state");
      expect(alone).toContain("Add an operation that reads the record to its uses.");
      expect(alone).not.toContain("Use mode once");
      expect(await proposal({ copy: { uses: ["tags.list"] } })).not.toContain(
        "`webhooks.tags` calls no operation",
      );
      // A tag is created once, so its first event cannot bring an old body back.
      expect(await proposal(undefined, ["NEW_TAG"])).toContain(
        "Use mode once if the payload is enough.",
      );
      // A job that only writes does not read the current state.
      expect(await proposal({ copy: { uses: ["tags.create"] } })).toContain(
        "`webhooks.tags` calls no operation to read the current state",
      );
    },
    timeoutMs,
  );
});

describe("mode once", () => {
  it("is accepted only for events that cannot return to an earlier state with the same body", () => {
    const refused = CLOCKIFY_WEBHOOK_EVENT_NAMES.filter((event) => {
      const without = Object.fromEntries(asked(event).map((name) => [name, "A test."]));
      return (
        refusal({
          w: { events: event, mode: "once", ...(Object.keys(without).length && { without }) },
        })?.code === "E_WEBHOOK_MODE"
      );
    });
    expect([...refused].sort()).toEqual(
      [
        "NEW_TIME_ENTRY",
        "TIMER_STOPPED",
        "TIME_ENTRY_UPDATED",
        "TIME_ENTRY_SPLIT",
        "TIME_ENTRY_DELETED",
        "TIME_ENTRY_RESTORED",
        "PROJECT_UPDATED",
        "TASK_UPDATED",
        "CLIENT_UPDATED",
        "TAG_UPDATED",
        "INVOICE_UPDATED",
        "EXPENSE_UPDATED",
        "EXPENSE_DELETED",
        "EXPENSE_RESTORED",
        "ASSIGNMENT_UPDATED",
        "ASSIGNMENT_PUBLISHED",
        "USER_GROUP_UPDATED",
        "USER_JOINED_WORKSPACE",
        "USER_DELETED_FROM_WORKSPACE",
        "USER_DEACTIVATED_ON_WORKSPACE",
        "USER_ACTIVATED_ON_WORKSPACE",
        "USER_EMAIL_CHANGED",
        "USER_UPDATED",
        "USERS_INVITED_TO_WORKSPACE",
        "LIMITED_USERS_ADDED_TO_WORKSPACE",
        "TIME_OFF_REQUEST_STARTED",
        "TIME_OFF_REQUEST_UPDATED",
        "BALANCE_UPDATED",
        "BILLABLE_RATE_UPDATED",
        "COST_RATE_UPDATED",
      ].sort(),
    );
  });

  it("names the events and the way out when it is refused", () => {
    expect(refusal({ w: { events: wholeStory, mode: "once" } }, tables)).toMatchObject({
      code: "E_WEBHOOK_MODE",
      item: "webhooks.w.mode",
      reason: expect.stringMatching(
        /^NEW_TIME_ENTRY, .* and TIME_ENTRY_DELETED can come back .*Use reconcile: remove mode, read the record again/,
      ) as string,
    });
    expect(refusal({ w: { events: wholeStory } }, tables)).toBeUndefined();
  });
});

/** The emulator with an add-on that receives the events that match, and the events that a change by the owner sends. */
async function workspace(events: RegExp) {
  const sent: { event: string; body: string }[] = [];
  const clock = emulateAddon({
    manifest: {
      schemaVersion: "1.6",
      key: "entry-watch",
      name: "Entry watch",
      baseUrl: "https://addon.invalid",
      scopes: ["TIME_ENTRY_READ", "TIME_ENTRY_WRITE"],
      lifecycle: [{ type: "INSTALLED", path: "/installed" }],
      webhooks: CLOCKIFY_WEBHOOK_EVENT_NAMES.filter((event) => events.test(event)).map((event) => ({
        event,
        path: "/hook",
      })),
    },
    role: "owner",
    decisions: "model",
    handler: async (request: Request) => {
      const event = request.headers.get("clockify-webhook-event-type");
      if (event) sent.push({ event, body: await request.text() });
      return new Response(null, { status: 204 });
    },
  } as never);
  onTestFinished(() => clock.close());
  expect((await clock.sendLifecycle("INSTALLED")).ok).toBe(true);
  /** Make a change as the owner and return the reply and the events that it sent. */
  async function change(method: string, path: string, body?: object | FormData) {
    const from = sent.length;
    const response = await clock.fetch(
      `${clock.backendUrl}/workspaces/${clock.workspaceId}${path}`,
      {
        method,
        ...(body instanceof FormData
          ? { body }
          : {
              headers: { "content-type": "application/json" },
              ...(body && { body: JSON.stringify(body) }),
            }),
      },
    );
    const text = await response.text();
    expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
    return {
      id: (text ? (JSON.parse(text) as { id?: string }) : {}).id,
      sent: sent.slice(from),
      events: sent.slice(from).map(({ event }) => event),
    };
  }
  return { clock, sent, change };
}

it("follows what the emulator sends: which event reports a change, and that a returning state repeats its body", async () => {
  const { clock, sent, change } = await workspace(/TIME_ENTRY|TIMER/);
  const start = "2026-11-02T09:00:00Z";
  const stop = (end: string) => change("PATCH", `/user/${clock.userId}/time-entries`, { end });

  const timer = await change("POST", "/time-entries", { start, description: "Timer" });
  expect(timer.events).toEqual(["NEW_TIMER_STARTED"]);
  const stopped = await stop("2026-11-02T10:00:00Z");
  expect(stopped.events).toEqual(["TIMER_STOPPED"]);
  const again = await change("PUT", `/time-entries/${timer.id}`, { start, description: "Timer" });
  expect(again.events).toEqual(["TIME_ENTRY_UPDATED"]);
  expect((await stop("2026-11-02T10:00:00Z")).sent).toEqual(stopped.sent);

  const lasting = (end: string) =>
    change("PUT", `/time-entries/${timer.id}`, { start, end, description: "Timer" });
  const hour = await lasting("2026-11-02T10:00:00Z");
  await lasting("2026-11-02T11:00:00Z");
  expect((await lasting("2026-11-02T10:00:00Z")).sent).toEqual(hour.sent);

  const removed = await change("DELETE", `/time-entries/${timer.id}`);
  expect(removed.events).toEqual(["TIME_ENTRY_DELETED"]);
  /** The events of what a person does on Clockify's page. */
  const onPage = async (action: "timeEntries.restore" | "timeEntries.split", more = {}) => {
    const from = sent.length;
    await clock.act(action, { timeEntryId: timer.id!, ...more });
    return sent.slice(from).map(({ event }) => event);
  };
  const restored = ["TIME_ENTRY_RESTORED", "NEW_TIME_ENTRY"];
  expect(await onPage("timeEntries.restore")).toEqual(restored);
  expect((await change("DELETE", `/time-entries/${timer.id}`)).sent).toEqual(removed.sent);
  expect(await onPage("timeEntries.restore")).toEqual(restored);
  expect(await onPage("timeEntries.split", { at: "2026-11-02T09:30:00Z" })).toEqual([
    "TIME_ENTRY_UPDATED",
    "TIME_ENTRY_SPLIT",
    "NEW_TIME_ENTRY",
  ]);
});

it("gives each event an example payload that the kit accepts, for the generated tests and the audit", () => {
  const refused = CLOCKIFY_WEBHOOK_EVENT_NAMES.filter(
    (event) => !decodeWebhookPayload(event, webhookExample(event, "workspace")).ok,
  );
  expect(refused).toEqual([]);
});

describe("the events that an add-on with tables needs are those that the emulator sends for one record", () => {
  /** What the emulator sent from here on, in order and without repeats. */
  const story = (sent: readonly { event: string }[], from = 0) => [
    ...new Set(sent.slice(from).map(({ event }) => event)),
  ];
  /** The rule for each event of a record must ask for exactly the others. */
  function follows(events: string[], record: string) {
    // A creation alone can be all that an add-on needs, except for a time entry and an expense.
    const creation = /^NEW_|_CREATED$/;
    for (const event of events.filter((name) => !creation.test(name)))
      expect(asked(event, tables).sort(), `${record}: ${event}`).toEqual(
        events.filter((name) => name !== event).sort(),
      );
  }

  it("time entries", async () => {
    const { clock, sent, change } = await workspace(/TIME_ENTRY|TIMER_STOPPED/);
    const entry = { start: "2026-11-02T09:00:00Z", end: "2026-11-02T10:00:00Z" };
    const { id } = await change("POST", "/time-entries", entry);
    const timeEntryId = id!;
    await change("PUT", `/time-entries/${id}`, { ...entry, description: "Changed" });
    await clock.act("timeEntries.split", { timeEntryId, at: "2026-11-02T09:30:00Z" });
    await change("DELETE", `/time-entries/${id}`);
    await clock.act("timeEntries.restore", { timeEntryId });
    await change("POST", "/time-entries", { start: "2026-11-02T11:00:00Z" });
    const end = "2026-11-02T12:00:00Z";
    await change("PATCH", `/user/${clock.userId}/time-entries`, { end });
    const events = story(sent);
    expect(events).toHaveLength(6);
    const needed = events.filter((name) => !repeated.includes(name));
    follows(needed, "time entry");
    for (const event of repeated) expect(asked(event, tables).sort(), event).toEqual(needed.sort());
    // An entry is an amount that an add-on adds up, so its creation alone is not enough.
    expect(asked("NEW_TIME_ENTRY", tables).sort()).toEqual(
      needed.filter((name) => name !== "NEW_TIME_ENTRY").sort(),
    );
  });

  it("projects, clients, tags, tasks and user groups", async () => {
    const { sent, change } = await workspace(/PROJECT|TAG|CLIENT|TASK|USER_GROUP/);
    const { id: project } = await change("POST", "/projects", { name: "A project" });
    // Clockify deletes only an archived project or client and a finished task.
    const cases = {
      "/projects": { name: "Again", archived: true },
      "/tags": { name: "Again" },
      "/clients": { name: "Again", archived: true },
      [`/projects/${project}/tasks`]: { name: "Again", status: "DONE" },
      "/user-groups": { name: "Again" },
    };
    for (const [path, body] of Object.entries(cases)) {
      const from = sent.length;
      const { id } = await change("POST", path, { name: "First" });
      await change("PUT", `${path}/${id}`, body);
      await change("DELETE", `${path}/${id}`);
      const events = story(sent, from);
      expect(events, path).toHaveLength(3);
      follows(events, path);
    }
  });

  it("expenses", async () => {
    const { clock, sent, change } = await workspace(/EXPENSE/);
    const expense = (fields: object) => {
      const body = new FormData();
      const categoryId = (clock.state.expenseCategories as { id: string }[])[0]!.id;
      const { userId } = clock;
      const date = "2026-12-16T11:50:00Z";
      for (const [name, value] of Object.entries({
        ...{ amount: 1, billable: false, userId, categoryId, date, notes: "Bus" },
        ...fields,
      }))
        body.append(name, String(value));
      return body;
    };
    const { id } = await change("POST", "/expenses", expense({}));
    const path = `/expenses/${id}`;
    await change("PUT", path, expense({ notes: "Train", changeFields: "NOTES" }));
    await change("DELETE", path);
    await clock.act("expenses.restore", { expenseId: id! });
    const events = story(sent);
    expect(events).toHaveLength(4);
    follows(events, "expense");
    // An expense is an amount that an add-on adds up, so its creation alone is not enough either.
    expect(asked(events[0]!, tables).sort()).toEqual(events.slice(1).sort());
  });

  it("assignments", async () => {
    const { clock, sent, change } = await workspace(/ASSIGNMENT/);
    const { id: projectId } = await change("POST", "/projects", { name: "A project" });
    const period = { start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z" };
    const base = "/scheduling/assignments";
    const created = await change("POST", `${base}/recurring`, {
      ...period,
      userId: clock.userId,
      projectId,
      recurringAssignment: { repeat: false, weeks: 1 },
      hoursPerDay: 1,
    });
    const { id } = JSON.parse(created.sent[0]!.body) as { id: string };
    const option = { seriesUpdateOption: "THIS_ONE" };
    await change("PATCH", `${base}/recurring/${id}`, { ...period, ...option, hoursPerDay: 2 });
    await change("PUT", `${base}/publish`, { ...period, notifyUsers: false });
    await change("DELETE", `${base}/recurring/${id}?seriesUpdateOption=THIS_ONE`);
    const events = story(sent);
    expect(events).toHaveLength(4);
    follows(events, "assignment");
  });

  it("time-off requests", async () => {
    const { clock, sent, change } = await workspace(/TIME_OFF_REQUEST/);
    const { id: policyId } = (clock.state.policies as { id: string }[])[0]!;
    const path = `/time-off/policies/${policyId}/requests`;
    const request = async (day: string) => {
      const period = { start: day, end: day, days: 1 };
      return (await change("POST", path, { note: "Away", timeOffPeriod: { period } })).id!;
    };
    const decide = "timeOff.changeTimeOffRequestStatus";
    const [first, second, third] = [
      await request("2099-06-15"),
      await request("2099-06-16"),
      await request("2099-06-17"),
    ];
    await clock.act("timeOff.update", { requestId: first, note: "Away the whole day" });
    await clock.act(decide, { requestId: first, status: "APPROVED" });
    await clock.act(decide, { requestId: second, status: "REJECTED" });
    await change("DELETE", `${path}/${third}`);
    const events = story(sent);
    expect(events).toHaveLength(5);
    follows(events, "time-off request");
  });

  it("approval requests", async () => {
    const { clock, sent, change } = await workspace(/APPROVAL_REQUEST/);
    const states = { "2026-11-02": ["APPROVED", "WITHDRAWN_APPROVAL"], "2026-11-09": ["REJECTED"] };
    for (const [monday, decisions] of Object.entries(states)) {
      const day = (hour: string) => `${monday}T${hour}:00:00Z`;
      await change("POST", "/time-entries", { start: day("09"), end: day("10") });
      const request = { period: "WEEKLY", periodStart: day("00") };
      const { id: approvalRequestId } = await change("POST", "/approval-requests", request);
      for (const state of decisions)
        await clock.act("approvals.updateStatus", { approvalRequestId, state });
    }
    expect(sent.map(({ event }) => event)).toEqual([
      "NEW_APPROVAL_REQUEST",
      "APPROVAL_REQUEST_STATUS_UPDATED",
      "APPROVAL_REQUEST_STATUS_UPDATED",
      "NEW_APPROVAL_REQUEST",
      "APPROVAL_REQUEST_STATUS_UPDATED",
    ]);
  });

  it("the status of a user", async () => {
    const { clock, sent } = await workspace(/USER_(DE)?ACTIVATED/);
    const { id: userId } = (clock.state.users as { id: string }[]).find(
      (user) => user.id !== clock.userId,
    )!;
    for (const status of ["INACTIVE", "ACTIVE"])
      await clock.act("workspaces.updateUserStatus", { userId, status });
    const events = story(sent);
    expect(events).toHaveLength(2);
    follows(events, "user");
  });
});

it("--check --strict refuses a project whose spec misses an event or drops a change", async () => {
  const directory = await mkdtemp(join(tmpdir(), "webhook-check-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const webhooks = { entries: { events: wholeStory } };
  await generateFromSpec({ directory, spec: { ...base, ...tables, webhooks } as never });
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
  const check = async (entries: object) => {
    await writeFile(
      join(directory, "addon.spec.json"),
      JSON.stringify({ ...base, ...tables, webhooks: { entries } }),
    );
    const { status, stderr } = spawnSync(process.execPath, [bin, ".", "--check", "--strict"], {
      cwd: directory,
      encoding: "utf8",
    });
    return { status, stderr };
  };
  const forgotten = await check({ events: ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED"] });
  expect(forgotten.status).toBe(1);
  expect(forgotten.stderr).toMatch(
    /^E_WEBHOOK_EVENTS webhooks\.entries\.events — Add TIMER_STOPPED and TIME_ENTRY_DELETED\./m,
  );
  const once = await check({ events: wholeStory, mode: "once" });
  expect(once.status).toBe(1);
  expect(once.stderr).toMatch(/^E_WEBHOOK_MODE webhooks\.entries\.mode — .*Use reconcile/m);
}, 300_000);
