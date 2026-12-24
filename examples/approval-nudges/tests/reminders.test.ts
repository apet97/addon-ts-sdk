/** One test for each way in which an earlier version of this add-on kept silent, wrote twice or wrote to the wrong person. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import {
  id,
  managerByGroup,
  OTHER,
  OWNER,
  person,
  startOffice,
  timeOff,
  timesheet,
} from "./office.js";

const MORNING = [
  "2026-12-21T09:00:00Z",
  "2026-12-21T09:05:00Z",
  "2026-12-21T09:10:00Z",
];
const WEDNESDAY = "2026-12-23T09:00:00Z";
const TO_APPROVE = "Timesheets wait for your approval in Clockify.";
const TOO_LATE = "12:00 came before the next try.";
const NO_MANAGER =
  "Timesheets wait for approval in Clockify, and no manager gets a reminder about them today.";
const people = (count: number) =>
  Array.from({ length: count }, (_, index) => person(index + 1));
const ids = (...numbers: number[]) => numbers.map(id);
const managerOf = (...team: string[]) => ({
  role: "TEAM_MANAGER",
  entities: team.map((id) => ({ id })),
});
const manager = (number: number, ...team: string[]) =>
  person(number, { roles: [managerOf(...team)] });

test("250 holidays stop nothing, and the one of today counts", async (t) => {
  const holidays = Array.from({ length: 250 }, (_, index) => ({
    id: `${index}`.padStart(24, "b"),
    name: `Holiday ${index}`,
    datePeriod: { startDate: "2026-11-02", endDate: "2026-11-02" },
    everyoneIncludingNew: true,
    userIds: [],
    userGroupIds: [],
  }));
  // The last one of the list is today, for one person.
  Object.assign(holidays.at(-1)!, {
    datePeriod: { startDate: "2026-12-21", endDate: "2026-12-21" },
    everyoneIncludingNew: false,
    userIds: [id(1)],
  });
  const { runs, slack, tab } = await startOffice(t, {
    seed: { users: people(2), holidays },
  });
  await runs(MORNING[0]!);
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    [OWNER, id(2)],
  );
  const { reasons } = await tab();
  assert.deepEqual(reasons, {
    "Monday 2026-12-21 Person 1": "Holiday: Holiday 249",
  });
});

test("a message whose answer broke is not sent again, and the tab says that nobody knows", async (t) => {
  const { runs, slack, tab } = await startOffice(t, {
    seed: { users: people(2) },
  });
  slack.answer = (to) =>
    to === id(1) ? "broken-body" : Response.json({ ok: true });
  await runs(...MORNING);
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    [OWNER, ...ids(1, 2)],
  );
  assert.match(
    (await tab()).reasons["Monday 2026-12-21 Person 1"]!,
    /^Perhaps not sent to Slack\./,
  );
});

test("a message that Slack does not take goes out in a later run, once, without a new token", async (t) => {
  const { runs, slack } = await startOffice(t, { seed: { users: people(2) } });
  const failures = [
    { status: 429, retryAfter: 30 },
    Response.json({ ok: false, error: "service_unavailable" }),
    Response.json({ ok: false, error: "a_code_that_slack_adds_next_year" }),
  ];
  const taken: string[] = [];
  slack.answer = (to) => {
    const failure = failures.shift();
    if (failure) return failure;
    taken.push(to);
    return Response.json({ ok: true });
  };
  await runs(MORNING[0]!);
  assert.equal(slack.messages.length, 1);
  await runs(
    ...MORNING.slice(1),
    "2026-12-21T09:15:00Z",
    "2026-12-21T09:20:00Z",
  );
  assert.deepEqual(taken.sort(), [OWNER, ...ids(1, 2)]);
  assert.equal(slack.messages.length, 6);
});

test("after an admin saves a new token, the next run sends each message that waits", async (t) => {
  const { runs, slack, call } = await startOffice(t, {
    seed: {
      users: people(1),
      memberProfiles: [{ id: id(1), weekStart: "WEDNESDAY" }],
    },
  });
  slack.answer = () => Response.json({ ok: false, error: "missing_scope" });
  await runs(...MORNING.slice(0, 2));
  assert.equal(slack.messages.splice(0).length, 4);
  slack.token = "xoxb-2";
  slack.answer = () => Response.json({ ok: true });
  const body = { token: slack.token };
  const saved = await call("/actions/connect", { method: "POST", body });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  // Without the new token, both messages would wait until 9:15.
  await runs(MORNING[2]!);
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    [OWNER, id(1)],
  );
  assert.equal(
    slack.messages[1]!.text,
    "Your timesheet for 2026-12-09 to 2026-12-15 is not submitted yet. Please submit it in Clockify.",
  );
});

test("a token without a scope that the add-on needs is not saved, and the form names the scope", async (t) => {
  const { slack, call, outside, tab } = await startOffice(t, { token: false });
  const save = async (scopes: string) => {
    outside.answer = (request) =>
      request.path.endsWith("/auth.test")
        ? Response.json({ ok: true }, { headers: { "x-oauth-scopes": scopes } })
        : slack.receive(request);
    const body = { token: slack.token };
    return call("/actions/connect", { method: "POST", body });
  };
  const refused = await save("chat:write,users:read");
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.match(
    JSON.stringify(refused.body),
    /lacks the bot scope users:read\.email\./,
  );
  assert.match((await tab()).text, /Slack is not connected/);
  const saved = await save("chat:write,users:read,users:read.email,im:write");
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
});

test("a token that an admin saves during a run counts for the other messages of this run", async (t) => {
  const { runs, slack, call } = await startOffice(t, {
    seed: { users: people(2) },
  });
  slack.answer = async () => {
    if (slack.messages.length === 1) {
      slack.token = "xoxb-2";
      const body = { token: slack.token };
      const saved = await call("/actions/connect", { method: "POST", body });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
    }
    return Response.json({ ok: true });
  };
  await runs(MORNING[0]!);
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    [OWNER, ...ids(1, 2)],
  );
});

test("people whose data fails hold up nobody", async (t) => {
  const nowhere = person(1, {
    settings: { timeZone: "Mars/Olympus", weekStart: "MONDAY" },
  });
  const plus = person(9, { email: "person9+clockify@example.com" });
  // One run sends to 20 people. These 21 have no account in Slack, and they come first in the order of the IDs.
  const strangers = Array.from({ length: 21 }, (_, index) =>
    person(index + 10, { email: `person${index + 10}@nowhere.example` }),
  );
  const { runs, slack, tab } = await startOffice(t, {
    seed: { users: [nowhere, ...people(8).slice(1), plus, ...strangers] },
    transport: async (request, next) =>
      request.url.endsWith(`/member-profile/${id(2)}`)
        ? Response.json(
            { message: "Access Denied", code: 403 },
            { status: 403 },
          )
        : next(request),
  });
  // Slack never takes a message for these three, each in another way.
  const failures: Record<string, () => Response | number> = {
    [id(3)]: () => Response.json({ ok: false, error: "channel_not_found" }),
    [id(4)]: () => 422,
    [id(5)]: () => 408,
  };
  slack.answer = (to) => failures[to]?.() ?? Response.json({ ok: true });
  await runs("2026-12-21T08:55:00Z", ...MORNING);
  assert.deepEqual(
    [...new Set(slack.messages.map(({ to }) => to))].sort(),
    [OWNER, ...ids(3, 4, 5, 6, 7, 8, 9)].sort(),
  );
  const { reasons } = await tab();
  assert.deepEqual(reasons, {
    "Monday 2026-12-21 Person 1": "Unknown time zone: Mars/Olympus",
    "Monday 2026-12-21 Person 2": "Clockify refused the profile",
    "Monday 2026-12-21 Person 3":
      "Not sent to Slack. Slack answered channel_not_found.",
    "Monday 2026-12-21 Person 4":
      "Not sent to Slack. The receiver answered HTTP 422.",
    "Monday 2026-12-21 Person 5":
      "Not sent to Slack. The receiver answered HTTP 408.",
    ...Object.fromEntries(
      strangers.map(({ name }) => [
        `Monday 2026-12-21 ${name}`,
        "Not sent to Slack. It has no account with this email address.",
      ]),
    ),
  });
});

test("without a token, the tab says for each person that nothing went out", async (t) => {
  const { runs, slack, tab } = await startOffice(t, {
    token: false,
    seed: { users: people(1) },
  });
  await runs(MORNING[0]!);
  assert.equal(slack.messages.length, 0);
  const { text, reasons } = await tab();
  assert.match(text, /Slack is not connected, so nobody gets a reminder\./);
  assert.equal(reasons["Monday 2026-12-21 Person 1"], "Not sent to Slack.");
});

test("approval requests in another form stop the run, and the tab says so", async (t) => {
  const { runs, slack, tab } = await startOffice(t, {
    seed: { users: people(1) },
    transport: async (request, next) => {
      const response = await next(request);
      if (!request.url.includes("/approval-requests")) return response;
      const rows = (await response.json()) as { approvalRequest: object }[];
      return Response.json(rows.map(({ approvalRequest }) => approvalRequest));
    },
  });
  const [run] = await runs(MORNING[0]!);
  assert.equal(run!.status, "failed");
  assert.equal(slack.messages.length, 0);
  assert.match((await tab()).text, /The run at 2026-12-21 09:00 UTC failed/);
});

test("the managers get the reminder on Wednesday, and an admin when they are away", async (t) => {
  const { runs, slack, tab } = await startOffice(t, {
    seed: {
      users: [
        // An admin with a team gets the message for managers.
        person(1, {
          roles: [{ role: "WORKSPACE_ADMIN" }, managerOf(OTHER, id(3))],
        }),
        manager(2, id(4)),
        ...[3, 4, 5].map((n) => person(n)),
      ],
      approvals: [3, 4].map((n) =>
        timesheet(n, id(n), "2026-12-14", "2026-12-20"),
      ),
      timeOffRequests: [timeOff(1, id(2), "2026-12-23")],
    },
  });
  await runs(WEDNESDAY, "2026-12-23T09:05:00Z");
  assert.deepEqual(slack.messages, [
    { to: OWNER, text: NO_MANAGER },
    { to: id(1), text: TO_APPROVE },
  ]);
  assert.equal(
    (await tab()).reasons["Wednesday 2026-12-23 Person 2"],
    "Time off",
  );
});

test("where Clockify's list names the managers, a new manager counts at the next run, and the add-on keeps no team", async (t) => {
  const users = [manager(1, OTHER, id(3)), person(2), person(3)];
  const { runs, slack, clock, db } = await startOffice(t, {
    seed: {
      users,
      approvals: [timesheet(3, id(3), "2026-12-14", "2026-12-20")],
    },
  });
  const got = () => slack.messages.map(({ to }) => to).sort();
  await runs(WEDNESDAY);
  assert.deepEqual(got(), ids(1));
  Object.assign(
    clock.state.users.find((user) => user.id === id(2))!,
    {
      roles: [managerOf(id(3))],
    },
  );
  await runs("2026-12-23T09:05:00Z");
  assert.deepEqual(got(), ids(1, 2));
  const kept = await db!.run(
    sql(
      "SELECT item_key FROM clockify_addon_data WHERE collection = 'job' AND item_key = 'managers'",
    ),
  );
  assert.deepEqual(kept, []);
});

test("when Clockify refuses the managers of one person, those of the others get the reminder", async (t) => {
  let refused = true;
  const { runs, slack, tab } = await startOffice(t, {
    seed: {
      users: [
        ...[1, 2, 3].map((n) => manager(n, id(n + 3))),
        ...[4, 5, 6].map((n) => person(n)),
        // Because of this manager the add-on asks for the managers of each person.
        person(7, { roles: [managerByGroup(OTHER, id(4), id(5), id(6))] }),
      ],
      approvals: [4, 5, 6].map((n) =>
        timesheet(n, id(n), "2026-12-14", "2026-12-20"),
      ),
    },
    transport: async (request, next) =>
      refused && request.url.includes(`/users/${id(5)}/managers`)
        ? Response.json(
            { message: "Access Denied", code: 403 },
            { status: 403 },
          )
        : next(request),
  });
  await runs(WEDNESDAY);
  const got = () => slack.messages.map(({ to }) => to).sort();
  assert.deepEqual(got(), ids(1, 3, 7));
  assert.match(
    (await tab()).text,
    /The run at 2026-12-23 09:00 UTC failed, so reminders can be missing/,
  );
  refused = false;
  await runs("2026-12-23T09:05:00Z");
  assert.deepEqual(got(), ids(1, 2, 3, 7));
});

test("where people submit a month, only Wednesday has a reminder, and it goes to the managers who may approve", async (t) => {
  const project = "000000000000000000000a01";
  const approvalSettings = {
    approvalEnabled: true,
    approvalPeriod: "MONTHLY",
    approvalRoles: ["ADMIN", "PROJECT_MANAGER"],
  };
  const { runs, slack, tab, clock } = await startOffice(t, {
    settings: { approvalSettings },
    seed: {
      users: [
        person(1, {
          roles: [{ role: "PROJECT_MANAGER", entities: [{ id: project }] }],
        }),
        person(2),
        // Team managers do not approve in this workspace.
        manager(3, id(2)),
      ],
      approvals: [timesheet(2, id(2), "2026-11-01", "2026-11-30")],
    },
  });
  clock.state.entries.push({
    id: id(4),
    userId: id(2),
    projectId: project,
    timeInterval: {
      start: "2026-11-02T09:00:00Z",
      end: "2026-11-02T10:00:00Z",
    },
  });
  await runs(MORNING[0]!);
  assert.deepEqual(slack.messages, []);
  assert.match(
    (await tab()).text,
    /does not approve time by the week, so nobody gets a reminder on Monday\./,
  );
  await runs(WEDNESDAY);
  assert.deepEqual(slack.messages, [
    // Nobody manages the timesheet of the emulated workspace, because it has no project.
    { to: OWNER, text: NO_MANAGER },
    { to: id(1), text: TO_APPROVE },
  ]);
  // Without approval nobody can submit, so nobody has to.
  clock.configure({
    settings: { approvalSettings: { approvalEnabled: false } },
  });
  await runs("2026-12-28T09:00:00Z");
  assert.equal(slack.messages.length, 2);
  assert.match(
    (await tab()).text,
    /does not use approval, so nobody gets a reminder\./,
  );
});

test("a working time in a form that nobody knows holds up only the person who needs it", async (t) => {
  // The recordings show only forms such as PT8H. Person 1 has time off and Person 2 has none.
  const half = {
    ...timeOff(1, id(1), "2026-12-21"),
    timeUnit: "HOURS",
    timeOffPeriod: {
      period: { start: "2026-12-21T13:00:00Z", end: "2026-12-21T17:00:00Z" },
    },
  };
  const { runs, slack, tab } = await startOffice(t, {
    seed: { users: people(3), timeOffRequests: [half] },
    transport: async (request, next) => {
      const answer = await next(request);
      if (![1, 2].some((n) => request.url.endsWith(`/member-profile/${id(n)}`)))
        return answer;
      return Response.json({
        ...((await answer.json()) as object),
        workCapacity: "P1D",
      });
    },
  });
  await runs(MORNING[0]!);
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    [OWNER, ...ids(2, 3)],
  );
  assert.deepEqual((await tab()).reasons, {
    "Monday 2026-12-21 Person 1":
      "&quot;P1D&quot; is not a working time such as PT7H30M",
  });
});

test("the settings of the workspace count where a profile names nothing", async (t) => {
  const hours = (number: number, userId: string, end: string) => ({
    ...timeOff(number, userId, "2026-12-21"),
    timeUnit: "HOURS",
    timeOffPeriod: { period: { start: "2026-12-21T09:00:00Z", end } },
  });
  const { runs, slack, tab } = await startOffice(t, {
    settings: { weekStart: "WEDNESDAY", workCapacity: "PT4H30M" },
    // No recording has a person without own days in such a workspace, so the emulator refuses it.
    transport: async (request, next) => {
      const answer = await next(request);
      if (!/\/workspaces\/\w+$/.test(request.url)) return answer;
      const workspace = (await answer.json()) as { workspaceSettings: object };
      Object.assign(workspace.workspaceSettings, { workingDays: ["MONDAY"] });
      return Response.json(workspace);
    },
    seed: {
      users: [manager(1, OTHER), ...people(3).slice(1)],
      memberProfiles: ids(1, 2, 3).map((id) => ({
        id,
        weekStart: null,
        workingDays: null,
        workCapacity: null,
      })),
      timeOffRequests: [
        hours(1, id(2), "2026-12-21T13:30:00Z"),
        hours(2, id(3), "2026-12-21T13:00:00Z"),
      ],
    },
  });
  await runs(MORNING[0]!);
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    // The timesheet of Other User is one for a week from Monday.
    [OWNER, OTHER, ...ids(1, 3)],
  );
  assert.match(slack.messages[2]!.text, /for 2026-12-09 to 2026-12-15 is/);
  assert.deepEqual((await tab()).reasons, {
    "Monday 2026-12-21 Person 2": "Time off",
    "Wednesday 2026-12-23 Person 1": "Day without work",
  });
});

test("a manager whose profile the add-on has not read yet is not away", async (t) => {
  let down = true;
  const { runs, slack, tab } = await startOffice(t, {
    seed: { users: [manager(1, OTHER)] },
    transport: async (request, next) =>
      down && request.url.endsWith(`/member-profile/${id(1)}`)
        ? new Response(null, { status: 503 })
        : next(request),
  });
  await runs(WEDNESDAY);
  assert.deepEqual(slack.messages, []);
  assert.equal(
    (await tab()).reasons["Wednesday 2026-12-23 Person 1"],
    "The add-on has not read the profile yet",
  );
  down = false;
  await runs("2026-12-23T09:05:00Z");
  assert.deepEqual(slack.messages, [{ to: id(1), text: TO_APPROVE }]);
  // Once the profile is read, a later failure costs nobody a reminder.
  down = true;
  await runs("2026-12-28T08:55:00Z", "2026-12-28T09:00:00Z");
  assert.deepEqual(
    slack.messages.slice(1).map(({ to }) => to),
    [OWNER, OTHER, id(1)],
  );
});

test("a person who is switched off or gets time off during a run hears nothing", async (t) => {
  const day = "2026-12-21";
  const booked = timeOff(1, id(2), day, day, "PENDING");
  const { slack, runs, call, clock } = await startOffice(t, {
    seed: { users: people(3), timeOffRequests: [booked] },
  });
  // Both changes come while the first message is on its way.
  slack.answer = async (to) => {
    if (to === OWNER) {
      const body = { person: id(1), reminders: "off" };
      await call("/actions/switch", { method: "POST", body });
      await clock.act("timeOff.changeTimeOffRequestStatus", {
        requestId: booked.id,
        status: "APPROVED",
      });
    }
    return Response.json({ ok: true });
  };
  await runs(...MORNING);
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    [OWNER, id(3)],
  );
});

test("the tab of an add-on that came on Thursday says so, and names nobody for the mornings before it", async (t) => {
  let requests = 0;
  const { runs, tab, clock } = await startOffice(t, {
    now: "2026-12-24T10:00:00Z",
    seed: { users: people(2) },
    transport: (request, next) => {
      requests++;
      return next(request);
    },
  });
  const { text, reasons } = await tab();
  assert.match(text, /The add-on has not looked for reminders yet\./);
  assert.deepEqual(reasons, {});
  requests = 0;
  await runs("2026-12-24T10:05:00Z");
  assert.equal(requests, 0);
  assert.doesNotMatch((await tab()).text, /looked for reminders/);
  // Nothing starts the job any more.
  await clock.advance(16 * 60_000);
  assert.match(
    (await tab()).text,
    /last looked for reminders at 2026-12-24 10:05 UTC\. Check the cron trigger/,
  );
});

test("a timesheet that somebody approves between two reads of a run is submitted", async (t) => {
  const open = timesheet(1, id(1), "2026-12-14", "2026-12-20");
  let afterRead = () => {};
  const { runs, slack, clock } = await startOffice(t, {
    seed: { users: people(2), approvals: [open] },
    transport: async (request, next) => {
      const response = await next(request);
      if (request.url.includes("/approval-requests")) afterRead();
      return response;
    },
  });
  afterRead = () =>
    void Object.assign(
      clock.state.approvals.find(({ id }) => id === open.id)!,
      { status: { state: "APPROVED" } },
    );
  await runs(MORNING[0]!);
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    [OWNER, id(2)],
  );
});

test("an approval between two pages of the list hides no other timesheet", async (t) => {
  // Clockify gives 200 requests on a page.
  const many = Array.from({ length: 210 }, (_, index) => index + 1);
  let approve = false;
  let pages: (string | null)[] = [];
  const { runs, slack, clock } = await startOffice(t, {
    now: "2026-12-20T10:00:00Z",
    rateLimit: false,
    seed: {
      users: many.map((number) => person(number)),
      approvals: many.map((number) =>
        timesheet(number, id(number), "2026-12-14", "2026-12-20"),
      ),
    },
    transport: async (request, next) => {
      const response = await next(request);
      if (!/approval-requests\?.*PENDING/.test(request.url)) return response;
      pages.push(new URL(request.url).searchParams.get("page"));
      if (!approve) return response;
      approve = false;
      const [first] = (await response.clone().json()) as {
        approvalRequest: { id: string };
      }[];
      Object.assign(
        clock.state.approvals.find(
          (request) => request.id === first!.approvalRequest.id,
        )!,
        { status: { state: "APPROVED" } },
      );
      return response;
    },
  });
  // Each run reads the profiles of 20 people.
  for (let run = 0; run < 12; run++)
    await runs(new Date(Date.UTC(2026, 11, 20, 10, run * 5)).toISOString());
  approve = true;
  pages = [];
  await runs(MORNING[0]!);
  assert.equal(approve, false);
  // The pages from the first to the last, and back to the first.
  assert.deepEqual(pages, ["1", "2", "1"]);
  const sent = slack.messages.map(({ to }) => to);
  assert.deepEqual(
    many.map((number) => id(number)).filter((userId) => sent.includes(userId)),
    [],
  );
});

test("a week that was submitted with expenses and no time is no timesheet", async (t) => {
  const { runs, slack, clock, user } = await startOffice(t, {
    seed: { users: [manager(1, OWNER), person(2)] },
  });
  clock.state.approvals.length = 0;
  const { expenses } = clock.state as unknown as { expenses: object[] };
  const [category] = (
    clock.state as unknown as { expenseCategories: { id: string }[] }
  ).expenseCategories;
  expenses.splice(0, expenses.length, {
    id: "f".repeat(24),
    workspaceId: "000000000000000000000001",
    userId: OWNER,
    date: "2026-12-15T00:00:00Z",
    projectId: "000000000000000000000a01",
    categoryId: category!.id,
    notes: "Train",
    quantity: 60,
    billable: true,
    total: 60,
  });
  // The person names no type, so Clockify makes a request for time and expenses.
  const { status, body } = await user("POST", "/approval-requests", {
    periodStart: "2026-12-14T00:00:00Z",
    period: "WEEKLY",
  });
  assert.equal(status, 201, JSON.stringify(body));
  await runs(MORNING[0]!, WEDNESDAY);
  // On Monday the owner still has to submit the time, like everybody. On Wednesday no timesheet waits for the manager.
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    [OWNER, OTHER, ...ids(1, 2)],
  );
});

test("nobody gets a reminder for a week off, or after 12:00", async (t) => {
  const { runs, slack, tab } = await startOffice(t, {
    seed: {
      users: people(2),
      // The last full week of Person 1 began 12 days ago, on a Wednesday. The weekend between the two is off anyway.
      memberProfiles: [{ id: id(1), weekStart: "WEDNESDAY" }],
      timeOffRequests: [
        timeOff(1, id(1), "2026-12-09", "2026-12-11"),
        timeOff(2, id(1), "2026-12-14", "2026-12-15"),
      ],
    },
  });
  slack.answer = () => Response.json({ ok: false, error: "account_inactive" });
  await runs("2026-12-21T11:55:00Z");
  slack.answer = () => Response.json({ ok: true });
  await runs("2026-12-21T12:00:00Z", "2026-12-21T13:00:00Z");
  assert.deepEqual(
    slack.messages.map(({ to }) => to),
    [OWNER, id(2)],
  );
  const { reasons } = await tab();
  assert.equal(
    reasons["Monday 2026-12-21 Person 1"],
    "Off for the whole week before",
  );
  assert.equal(
    reasons["Monday 2026-12-21 Person 2"],
    "Not sent to Slack. Slack answered account_inactive. " + TOO_LATE,
  );
});

test("when the job stands still for a whole morning, the tab names everybody who got no reminder", async (t) => {
  const submitted = timesheet(1, id(2), "2026-12-14", "2026-12-20");
  const { runs, slack, tab, clock } = await startOffice(t, {
    seed: {
      users: [manager(1, id(2)), ...people(4).slice(1)],
      approvals: [submitted],
      timeOffRequests: [timeOff(1, id(3), "2026-12-21")],
    },
    // Nobody can read this profile, so nobody knows whether Person 4 has something to do.
    transport: async (request, next) =>
      request.url.endsWith(`/member-profile/${id(4)}`)
        ? new Response(null, { status: 503 })
        : next(request),
  });
  await runs("2026-12-21T08:55:00Z", "2026-12-21T12:05:00Z");
  const nothing = "Not sent to Slack. " + TOO_LATE;
  const monday = {
    "Monday 2026-12-21 Mock User": nothing,
    "Monday 2026-12-21 Person 1": nothing,
    "Monday 2026-12-21 Person 3": "Time off",
    "Monday 2026-12-21 Person 4": nothing,
  };
  assert.deepEqual((await tab()).reasons, monday);
  // From now on the morning is settled. This timesheet was there in time, so nobody was to be reminded of it.
  clock.state.approvals.length = 0;
  await runs("2026-12-21T12:10:00Z");
  assert.deepEqual((await tab()).reasons, monday);
  // The next pause lasts until Thursday.
  clock.state.approvals.push(submitted as never);
  await runs("2026-12-23T08:55:00Z", "2026-12-24T07:00:00Z");
  assert.deepEqual((await tab()).reasons, {
    ...monday,
    "Wednesday 2026-12-23 Person 1": nothing,
  });
  assert.deepEqual(slack.messages, []);
});
