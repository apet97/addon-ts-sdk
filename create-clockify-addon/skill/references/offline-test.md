# Write an offline test

## Test a view or action with a signed token

A project with a page, a view or an action gets `tests/routes.test.ts`, one test for each of them. That project, and a project that has only webhooks or jobs, gets `tests/twin.ts`, on every runtime and store. `startTwin(t)` starts the add-on in the test process against the local Clockify emulator, with a fresh database of the project's store (SQLite in memory, a local D1, or a new schema of `CLOCKIFY_TEST_POSTGRES_URL`), installs it and returns:

- `call(path, { method, body, role })`: calls the route as the add-on's page does, with a fresh signed viewer token in `x-addon-token` and the same-origin headers. `role: "member"` or `"admin"` signs it for another role.
- `user(method, path, body)`: acts as the workspace owner on the emulated Clockify API, under `/workspaces/{id}`, to seed what the handler reads and to read back what it changed. The emulator sends the webhooks of a change to the add-on before it answers, so the next line can check what a webhook handler did.
- `anonymous(path)`: calls without a token or page headers. Expect 401.
- `runSchedules({ at })`: lets time pass until `at`, an ISO instant, then starts the scheduled jobs that are due, and a set-up that has not finished, and waits for each to end. It returns each job's `status`, `result` or `error`. Without `at`, one hour passes.
- `advance(ms)` and `now()`: let time pass, and read the time that a handler gets from `ctx.now()`.
- `finished(subjectId)`: waits for a job to end and returns its final state. It fails when the job takes more than 2 hours on the add-on's clock.
- `app`, `db` and `errors`: the running add-on, its database and the errors that it reported.
- `outside`: stands in for the add-on's [outside services](outside-service.md). `outside.calls` lists what the add-on sent, and a test replaces `outside.answer`. Each variable has an example value; the option `env: { variables }` sets another one.
- `clock`: the emulator, with `clock.state` and the calls of `emulateAddon` below.

`startTwin(t, options)` takes the options of `emulateAddon`, such as `now`, `timeZone`, `role`, `seed` or `decisions`, and `transport(request, next)`, which stands between the add-on and Clockify: count the requests, change an answer, or never call `next`. A write that it answers itself never comes to the emulator, so `npm run ready` names that write in `twin.refusals`. An option that it does not know is an error. The defaults are those of `checkInvariants`: `decisions` is `"model"`, a fault hits the add-on's own requests, and one clock serves the add-on and the emulator.

On every runtime the add-on runs in Node here. For a Worker, `tests/addon.e2e.test.ts` runs it in workerd, and `npm run verify` refuses a global of Node that Workers do not have, such as `Buffer` (`E_WORKER_GLOBAL`).

That clock does not run by itself. When the add-on waits (`ctx.sleep`, a pause after a 429, `writeOnce`, `setTimeout`), the test does not: all other work runs first, then the clock goes to the end of the wait. A file, a hash, a compressor, a child process or a request to a local server keeps its real time, and a deadline next to it does not come early. So a test can check a pause of an hour. A page, an action or a hook that waits longer than Clockify does fails the test, and the error names the path, the wait and the answer of Clockify that was missing. Do not wait in a test for time to pass on that clock; call `advance`.

No Clockify account, API key or running server is needed, and `npm test` runs it. Fill in each test: seed, call, then check the exact reply, the workspace and the failure cases.

```ts
test("POST /api/archive-tag", async (t) => {
  const twin = await startTwin(t);
  const tag = (await twin.user("POST", "/tags", { name: "Old" })).body;
  const { status, body } = await twin.call("/api/archive-tag", {
    method: "POST",
    body: { name: "Old" },
  });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, { archived: true, tagId: tag.id });
  assert.equal((await twin.user("GET", "/tags/" + tag.id)).body.archived, true);
  const missing = await twin.call("/api/archive-tag", {
    method: "POST",
    body: { name: "No such tag" },
  });
  assert.equal(missing.status, 404);
});
```

```ts
test("the nightly job waits out a rate limit", async (t) => {
  let requests = 0;
  const twin = await startTwin(t, {
    now: "2026-11-02T08:00:00Z",
    transport: (request, next) => {
      requests++;
      return next(request);
    },
  });
  twin.clock.inject({ kind: "clockify-429", retryAfter: 30, remaining: 1 });
  const [run] = await twin.runSchedules({ at: "2026-11-03T02:00:00Z" });
  assert.equal(run?.status, "succeeded", run?.error);
  assert.ok(requests > 1);
});
```

A view is a GET: `twin.call("/api/budget?projectId=" + project.id)`. The emulator's workspace already holds users, projects, clients, tags and entries; `twin.user("GET", "/projects")` lists them. A handler that throws prints a `[clockify-addon]` line with the cause, and the reply is 500.

## The generated end-to-end test

The generator writes `tests/addon.e2e.test.ts`. It starts the add-on, connects it to the Clockify emulator from `@apet97/clockify115-testkit/addon` and sends signed lifecycle, page, action and webhook requests. It needs no Clockify account. `fillWorkspace(clock, uses)` from `@apet97/clockify-addon-sdk/testing` gives the emulator more rows than one page of each list in `uses`, running timers, and people with no, one and two team managers; use it in your own tests too. `exampleDeliveries` makes the deliveries of each webhook event: about a record of the workspace and, unless the event reports a new record, about one that is gone. `npm run regenerate` updates this file and `tests/twin.ts` until you edit them, so put more tests beside them. `npm test` runs `tests/*.test.ts`.

The generated test checks that each request succeeds, not what the add-on does. To check a behaviour, act as a person in the emulator inside that test, after `INSTALLED`, then read the result. `clock.advance(0)` delivers the webhooks that the change triggered. A failing handler prints a `[clockify-addon]` line with the cause.

```ts
const entries = `${clock.backendUrl}/workspaces/${clock.workspaceId}/time-entries`;
const created = await clock.fetch(entries, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    start: "2026-11-02T09:00:00Z",
    end: "2026-11-02T10:00:00Z",
    description: "todo",
  }),
});
const { id } = (await created.json()) as { id: string };
await clock.advance(0);
const entry = (await (await clock.fetch(`${entries}/${id}`)).json()) as {
  description: string;
};
assert.equal(entry.description, "General work");
```

For a view or an action, call it as the page's script does: `clock.sendFromComponent("/api/report?from=2026-11-01")` for a GET, or with `{ method: "POST", body }`, and read the JSON reply.

`emulateAddon({ manifest, role, handler, now })` returns the emulator.

It has `publicKeyPem`, `authToken`, `url`, `backendUrl`, `reportsUrl`, `ptoUrl`, `sendLifecycle`, `sendComponent`, `sendWebhook`, `settings`, `workspaceId`, `scope`, `close`, `fetch`, `state`, `workspace`, `userId`, `events`, `role`, `server`, `requests`, `fixtures`, `rateLimit`.

- `unrecorded`: What this twin could not base on a recording, each thing once: the requests that it refused, the deliveries that it sent although no recording holds a body of their event, and what a task rate changes. A test that reads such a delivery proves nothing about Clockify.
- `addonId`: Changes when INSTALLED follows DELETED, as a reinstall does on Clockify; the add-on user stays.
- `addonUserId`: The add-on's own user: the installation token's `user` claim and the INSTALLED payload's `addonUserId`. A request with that token still acts as the workspace owner, as Clockify does.
- `jwksUrl`: Use with the emulator fetch, or with HTTP after listen().
- `listen`: Bind 127.0.0.1 and issue credentials with local service URLs.
- `sendFromComponent`: Send a view GET or action POST as the component's script does: same-origin metadata, a fresh x-addon-token, and Origin on POST only.
- `act`: Make a change as the workspace user does in Clockify's app, change twin state and deliver the signed webhooks it causes to subscribed manifest paths. Plan and role are not checked: ask canPerform first.
- `asUser`: Bind a local roster member using the settings visible to that caller.
- `now`: Epoch milliseconds on the local deterministic clock.
- `expenses`: Role mode: the expenses recorded in the workspace.
- `tasks`: Role mode: the tasks of the workspace, and the workspace record that GET /workspaces/{id} returns.
- `environment`: A snapshot of the current environment.
- `recordedSettings`: Forward with settings when replaying a built-in lock fixture in a predictor.
- `inject`: Queue a fault on the shared workspace without changing any record.
- `clearFaults`: Drop the queued faults that match, or every queued fault, and return how many were dropped.
- `configure`: Switch plan, settings, currencies, time zone, lag, token state or plan gates on the live emulator.
- `plans`: The plans with a modeled quota.
- `asRole`: Bind a roster member holding this role, adding one when needed, with the primary caller's settings by default.
- `advance`: Advance the virtual clock and run all due local deliveries in order.

The emulator has its own clock. It starts at `now`, an ISO date or a timestamp with an offset. Without `now`, it starts at a fixed instant, not at the current time. Only `advance(ms)` moves it. Seeded time entries, approval requests and time-off requests are relative to the UTC day of `now`. For example, the seeded time entries are on the day before. Under `startTwin`, `checkInvariants` and the local host, `ctx.now()` is the emulator clock. In the end-to-end test it is the real clock. When you start the add-on yourself, pass `now: () => clock.now()` to it: `ctx.sleep` then fails and says so, because nothing moves that clock while it waits, and the emulator refuses the 51st request in one second of its clock until you advance it. Prefer `startTwin`. Calculate the expected dates from `now`. Do not compare seeded data with a fixed date.

The workspace starts with these records. Take their IDs from `clock.state`:

| In `clock.state`               | Records                                                                                                                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`, `groups`              | `Mock User` owns the workspace and installed the add-on. `Other User` is a plain member. Both are in `Mock Group`.                                                                                              |
| `projects`, `tasks`, `clients` | `Joined Project` and `Hidden Project`, which are private and have both people, and `Public Project`. Each has one task: `Joined Task`, `Hidden Task`, `Public Task`. `Joined Project` belongs to `Mock Client`. |
| `entries`                      | One finished hour of each person on the day before `now`, without a project.                                                                                                                                    |
| `approvals`                    | The timesheet of `Other User` for the week before waits for a decision.                                                                                                                                         |
| `policies`, `timeOffRequests`  | The policy `Mock Vacation`, in days. A request of `Other User` for one day waits for a decision. Clockify counts it as used, so the balance of `Other User` is 0 with 1 day used.                               |
| `tags`, `expenseCategories`    | `Mock Tag` and `Mock Travel`.                                                                                                                                                                                   |

A rule about time off, approvals or totals meets these records too. The option `seed` adds records, and a test can change these through the API with `user`.

`inject({ kind, remaining })` queues a fault for a bounded number of matching requests. The kinds: `server-error`, `clockify-429`, `proxy-429`, `before-write`, `after-write`, `disconnect-after-write`, `timeout-after-write`, `expired-token`, `repeat-page`, `skip-page`, `partial-page`, `not-visible`, `stale-rates`. By default, a fault takes the next matching request from any caller. Set `caller: "addon"` to hit only the add-on's own requests, which send `X-Addon-Token`. Set `caller: "user"` to hit only a person's requests. Then the simulated users of a test never get a fault meant for the add-on. Set `operation` to hit only requests of one Clockify operation, by its name in `uses`, such as `operation: "timeEntries.update"`. Without it, a fault for a write can hit another request than the one that the test means. The kinds `not-visible`, `stale-rates` do not take `operation`. `checkInvariants` aims its faults at the add-on unless a fault sets `caller`.

To check business rules, declare invariants with `defineInvariants` from `@apet97/clockify-addon-sdk/testing`. Pass them to `checkInvariants({ addon, invariants, steps, faults, upgrade })`. It runs seeded random steps against the emulator, with faults, an upgrade from an earlier migration with stored data, and removal. It reports the first broken invariant and the seed that replays it. Each run's seed also chooses the installing user's time zone (UTC, America/New_York, America/Los_Angeles, Europe/Belgrade, Asia/Kolkata or Pacific/Chatham) and starts the twin's clock near a Monday 00:00 UTC or a daylight-saving change of that zone, so a time window sent as UTC instants fails on some seeds. The seed chooses the rest of the world too: the installing user's role (owner or admin), the plan (at or above `minimalSubscriptionPlan`), the currency (USD, EUR or JPY), the first day of the user's week and of the workspace's week, and the time zone of the add-on's process. A rule reads them from `world.setting`. On a plan that refuses a value, the add-on must say so and must not show a wrong number. The failure names the simplest world that still fails and the parts it needs. Set `setting: { plan: "PRO" }` to hold a part at one value. Set `emulator: { timeZone, now }` in `defineInvariants` to pin the zone or the clock, or give a function `(seed, drawn) => options` to date the seeded records around `drawn.now`. A handler's `ctx.now()` is the twin's clock: it starts where the seed says, `world.runSchedules()` moves it an hour and `world.advance(ms)` moves it further. A rule reads the same clock from `world.now()`. A pause of the add-on moves that clock too and takes no real time. A misspelled option of the suite, a rule, a step or a call is an error.

| Step or hook                         | Does                                                      |
| ------------------------------------ | --------------------------------------------------------- |
| `world.action(path, body, { user })` | Acts as another person, with the role from the workspace. |
| `world.restart`                      | Restarts or crashes the process.                          |
| `world.advance`                      | Lets time pass.                                           |
| `setup`                              | Prepares each run.                                        |
| `transport`                          | Stands between the add-on and Clockify.                   |
| `removed`                            | Checks what removal leaves.                               |

A rule says how many records it compared: `world.compared(long.length, "an entry longer than the threshold")`. Every rule calls it in its check. A rule that compared nothing in all runs proves nothing: the check fails and names the record that was missing. Then add a step or a record that gives the rule one.

The harness adds to every suite what people, Clockify and the network do. It takes only what fits the operations, events, jobs and settings of the add-on:

- Records: the ordinary records of a workspace, and one big workspace. They hold two people and two projects with one name, a person who left, a running timer, a break, entries over midnight and over the end of a week, and an archived project with time. The big one has 300 people and 5,000 entries, 500 of them alike.
- Steps and faults: a person logs an entry; a person starts a timer and stops it; a person deletes an entry and restores it; a person splits an entry; a person edits an entry to nothing and back; a person duplicates an entry; a person moves an entry to another project and day; a person logs an entry over midnight; an admin sets a project's rate to 0 or back; the installing user changes the time zone and the week start; a week passes; a month passes; a year passes; the add-on is down for three weeks; one operation fails while the others work; the requests of one record fail; Clockify refuses a write; Clockify hangs on a read; a delivery comes late; a delivery comes twice; a delivery never comes; two deliveries come in the wrong order; two deliveries come at the same time; a new entry is not found at first; a person edits the entry while its delivery is on the way; a person edits the entry while a 429 is waited out; a record goes while a list is read; the process stops in the middle of a job; an outside service refuses a message; an outside service is down; an outside service asks to wait; the answer of an outside service gets lost; an outside service refuses the first of several messages.

Each run has three default steps in its second half, every second one with a default fault. They change only records that the harness made. So a step of yours picks from its own records: `world.everyday(id)` tells which records the harness made. It lets a person from `world.people()` act, because `clock.state.users` also holds a person who left. A rule reads the state of Clockify, whoever changed it.

Six things of this world break a rule or a step that looks right:

- Two people have one name. Compare by ID, or expect the label of `userNames`, which adds the email address.
- Some entries are older than the installation. An add-on that only follows deliveries never sees them. Keep their IDs in `setup`, and let the rule skip them until somebody changes them.
- A break is a finished entry too, with `type: "BREAK"`. The request decides whether it counts.
- Not everybody is a member of a private project, and Clockify refuses their entries on it. Choose a project that is `public` or has the person in `memberships`.
- The big workspace has 300 people. A job that takes a part of them in each run needs several runs, so let `settle` run the schedules that often.
- The installing user can move to another time zone and week start, and `world.setting` says where the user is now. When a step saves a time zone in the add-on, keep it for the rule.

After a fault the harness waits for the redeliveries and checks `invariants`. When only a job can repair the damage, or time passed, it first calls `settle`, or runs the scheduled jobs when there is no `settle`, and also checks `settled`. Set `delivered: true` on a rule in `settled` that the deliveries alone must keep: it is checked before a job can repair the mistake. Built-in rules: every page answers, a record that fails stops no other record (go over the records of a job with `forEachRecord`), and an update after a 429 keeps what a person changed meanwhile.

To let one default come more often, set `defaults: { "a year passes": { weight: 3 } }`. To leave one out, give the reason: `defaults: { "a person splits an entry": { leaveOut: "The add-on reads no list" } }`. The report and the proposal show it. `report.steps`, `report.faults` and `report.compared` say how often each step ran, how often a request or a delivery met each fault, and how many records each rule compared. `formatInvariantReport(report)` names in a few lines what never came, and what the emulator could not answer. Read it after a pass too.

The harness checks the rules after the world settles. After each step, it lets virtual time pass until the twin made every webhook redelivery that it scheduled. Clockify sends a refused delivery again. The twin default follows the measured gaps: 60 s, 11 min and 31 min after a refused attempt. Clockify keeps redelivering for up to 24 hours after the first attempt and then stops (owner-stated, not measured); how often it redelivers inside that window is unknown, so the twin repeats the 31-minute gap as its own choice. So a webhook handler can throw on a 429 and rely on the redelivery. A queued 429 fault whose `retryAfter` has passed is dropped before the redelivery, because a rate limit does not last half a minute. A sustained fault, such as `server-error`, is not dropped. A handler that answers 2xx and drops the work still breaks the rules. The trace names each delivery that the twin gave up on. The harness also fails when a handler asks `jobs.progress` only for IDs that no job reported. It opens each page at the end of a run. When a page shows progress only while a job runs, open it in a step at that time. Set `immediate: true` on a rule that must also hold directly after a step, before any redelivery. The SDK repository has a complete example: `examples/time-ledger/tests/invariants.ts`.

The emulator answers from responses recorded on a trial workspace. It answers an operation without a recording with HTTP 501 and the header `X-Clockify-Emulator: unknown`. A test prints `warning E_TWIN_REFUSAL <operation>` for such a request of the add-on, and `--ready` and `--workflow verify` fail: the offline result says nothing about that operation, so compare it with a real workspace. Under `startTwin` and `checkInvariants`, the error of the add-on names the operation and the reason too. The exception is `decisions: "model"`, the default of both. Then the observed outcomes in the behaviour model for the role and plan decide the request, and the reply has `X-Clockify-Emulator-Decision: model`. For recorded answers only, pass `emulator: { decisions: "recorded" }` to `checkInvariants`, or `decisions: "recorded"` to `startTwin`. The rate limit, retry timing and 429 bodies of the emulator are local choices. A successful simulation does not prove a permission on a real account.
