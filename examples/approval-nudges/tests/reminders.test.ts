/** One test for each way in which an earlier version of this add-on kept silent, wrote twice or wrote to the wrong person. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  id,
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
const people = (count: number) =>
  Array.from({ length: count }, (_, index) => person(index + 1));
const ids = (...numbers: number[]) => numbers.map(id);
const manager = (number: number, ...team: number[]) =>
  person(number, {
    roles: [
      { role: "TEAM_MANAGER", entities: ids(...team).map((id) => ({ id })) },
    ],
  });
const ofLastWeek = (...numbers: number[]) =>
  numbers.map((n) => timesheet(n, id(n), "2026-12-14", "2026-12-20"));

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
  await runs(...MORNING.slice(1), "2026-12-21T09:15:00Z", "2026-12-21T09:20:00Z");
  assert.deepEqual(taken.sort(), [OWNER, ...ids(1, 2)]);
  assert.equal(slack.messages.length, 6);
});

test("people whose data fails hold up nobody", async (t) => {
  const nowhere = person(1, {
    settings: { timeZone: "Mars/Olympus", weekStart: "MONDAY" },
  });
  const [, refused, ...others] = people(30);
  const { runs, slack, tab } = await startOffice(t, {
    seed: { users: [nowhere, refused!, ...others] },
    transport: async (request, next) =>
      request.url.endsWith(`/member-profile/${id(2)}`)
        ? Response.json(
            { message: "Access Denied", code: 403 },
            { status: 403 },
          )
        : next(request),
  });
  // The first three always fail, each in another way.
  const failures: Record<string, () => Response | number> = {
    [id(3)]: () => Response.json({ ok: false, error: "channel_not_found" }),
    [id(4)]: () => 422,
    [id(5)]: () => 408,
  };
  slack.answer = (to) => failures[to]?.() ?? Response.json({ ok: true });
  await runs("2026-12-21T08:55:00Z", ...MORNING, "2026-12-21T09:15:00Z");
  const reached = new Set(slack.messages.map(({ to }) => to));
  assert.equal(reached.size, 29);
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
      users: [manager(1, 3), manager(2, 4), person(3), person(4), person(5)],
      approvals: ofLastWeek(3, 4),
      timeOffRequests: [timeOff(1, id(2), "2026-12-23")],
    },
  });
  await runs(WEDNESDAY, "2026-12-23T09:05:00Z");
  assert.deepEqual(slack.messages, [
    {
      to: OWNER,
      text: "Timesheets wait for approval in Clockify, and no manager gets a reminder about them today.",
    },
    { to: id(1), text: "Timesheets wait for your approval in Clockify." },
  ]);
  assert.equal(
    (await tab()).reasons["Wednesday 2026-12-23 Person 2"],
    "Time off",
  );
});

test("a manager whose profile the add-on has not read yet is not away", async (t) => {
  let down = true;
  const { runs, slack, tab } = await startOffice(t, {
    seed: { users: [manager(1, 2), person(2)], approvals: ofLastWeek(2) },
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
  assert.deepEqual(slack.messages, [
    { to: id(1), text: "Timesheets wait for your approval in Clockify." },
  ]);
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
  const { runs, tab } = await startOffice(t, {
    now: "2026-12-24T10:00:00Z",
    seed: { users: people(2) },
  });
  const { text, reasons } = await tab();
  assert.match(text, /The add-on has not looked for reminders yet\./);
  assert.deepEqual(reasons, {});
  await runs("2026-12-24T10:05:00Z");
  assert.doesNotMatch((await tab()).text, /has not looked for reminders/);
});

test("nobody gets a reminder for a week off, or after 12:00", async (t) => {
  const { runs, slack, tab } = await startOffice(t, {
    seed: {
      users: people(2),
      timeOffRequests: [timeOff(1, id(1), "2026-12-14", "2026-12-18")],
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
    "Not sent to Slack. Slack answered account_inactive.",
  );
});
