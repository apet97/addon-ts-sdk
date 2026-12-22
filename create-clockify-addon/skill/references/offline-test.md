# Write an offline test

## Test a view or action with a signed token

A project with views or actions gets `tests/routes.test.ts`, one test per view and action. That project, and a project that has only webhooks, gets `tests/twin.ts`, on every runtime and store. `startTwin(t)` starts the add-on against the local Clockify emulator (in the test process on Node, in Miniflare on Workers, in a fresh schema of `CLOCKIFY_TEST_POSTGRES_URL` on Postgres), installs it and returns:

- `call(path, { method, body, role })`: calls the route as the add-on's page does, with a fresh signed viewer token in `x-addon-token` and the same-origin headers. `role: "member"` or `"admin"` signs it for another role.
- `user(method, path, body)`: acts as the workspace owner on the emulated Clockify API, under `/workspaces/{id}`, to seed what the handler reads and to read back what it changed. The emulator sends the webhooks of a change to the add-on before it answers, so the next line can check what a webhook handler did.
- `anonymous(path)`: calls without a token or page headers. Expect 401.
- `clock`: the emulator, with `clock.state` and the options of `emulateAddon` below.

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

A view is a GET: `twin.call("/api/budget?projectId=" + project.id)`. The emulator's workspace already holds users, projects, clients, tags and entries; `twin.user("GET", "/projects")` lists them. A handler that throws prints a `[clockify-addon]` line with the cause, and the reply is 500.

## The generated end-to-end test

The generator writes `tests/addon.e2e.test.ts`. It starts the add-on, connects it to the Clockify emulator from `@apet97/clockify115-testkit/addon` and sends signed lifecycle, page, action and webhook requests. It needs no Clockify account. `npm run regenerate` updates this file and `tests/twin.ts` until you edit them, so put more tests beside them. `npm test` runs `tests/*.test.ts`.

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

It has `publicKeyPem`, `authToken`, `url`, `backendUrl`, `reportsUrl`, `ptoUrl`, `sendLifecycle`, `sendComponent`, `sendWebhook`, `settings`, `workspaceId`, `close`, `fetch`, `state`, `scope`, `workspace`, `userId`, `events`, `role`, `server`, `requests`, `fixtures`, `rateLimit`.

- `addonId`: Changes when INSTALLED follows DELETED, as a reinstall does on Clockify; the add-on user stays.
- `addonUserId`: The add-on's own user: the installation token's `user` claim and the INSTALLED payload's `addonUserId`.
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

The emulator has its own clock. It starts at `now`, an ISO date or a timestamp with an offset. Without `now`, it starts at a fixed instant, not at the current time. Only `advance(ms)` moves it. Seeded time entries, approval requests and time-off requests are relative to the UTC day of `now`. For example, the seeded time entries are on the day before. In a test that starts the add-on with `startTwin`, `ctx.now()` is the real clock (under `checkInvariants` and the local host it is the emulator clock). When such a test checks dates, days or weeks, give `now` to `emulateAddon` and set the add-on clock to the same instant. In a `node:test` test of a Node project, use `t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) })`. Calculate the expected dates from `now`. Do not compare seeded data with a fixed date.

`inject({ kind, remaining })` queues a fault for a bounded number of matching requests. The kinds: `server-error`, `clockify-429`, `proxy-429`, `before-write`, `after-write`, `disconnect-after-write`, `timeout-after-write`, `expired-token`, `repeat-page`, `skip-page`, `partial-page`, `not-visible`, `stale-rates`. By default, a fault takes the next matching request from any caller. Set `caller: "addon"` to hit only the add-on's own requests, which send `X-Addon-Token`. Set `caller: "user"` to hit only a person's requests. Then the simulated users of a test never get a fault meant for the add-on. `checkInvariants` aims its faults at the add-on unless a fault sets `caller`.

To check business rules, declare invariants with `defineInvariants` from `@apet97/clockify-addon-sdk/testing`. Pass them to `checkInvariants({ addon, invariants, steps, faults, upgrade })`. It runs seeded random steps against the emulator, with faults, an upgrade from an earlier migration with stored data, and removal. It reports the first broken invariant and the seed that replays it. Each run's seed also chooses the installing user's time zone (UTC, America/New_York, America/Los_Angeles, Europe/Belgrade, Asia/Kolkata or Pacific/Chatham) and starts the twin's clock near a Monday 00:00 UTC or a daylight-saving change of that zone, so a time window sent as UTC instants fails on some seeds. The seed chooses the rest of the world too: the installing user's role (owner or admin), the plan (at or above `minimalSubscriptionPlan`), the currency (USD, EUR or JPY), the first day of the user's week and of the workspace's week, and the time zone of the add-on's process. A rule reads them from `world.setting`. On a plan that refuses a value, the add-on must say so and must not show a wrong number. The failure names the simplest world that still fails and the parts it needs. Set `setting: { plan: "PRO" }` to hold a part at one value. Set `emulator: { timeZone, now }` in `defineInvariants` to pin the zone or the clock, or give a function `(seed, drawn) => options` to date the seeded records around `drawn.now`. A handler's `ctx.now()` is the twin's clock: it starts where the seed says, `world.runSchedules()` moves it an hour and `world.advance(ms)` moves it further. A rule reads the same clock from `world.now()`.

| Step or hook                         | Does                                    |
| ------------------------------------ | --------------------------------------- |
| `world.action(path, body, { user })` | Acts as another roster member.          |
| `world.restart`                      | Restarts or crashes the process.        |
| `world.advance`                      | Lets time pass.                         |
| `setup`                              | Prepares each run.                      |
| `transport`                          | Stands between the add-on and Clockify. |
| `removed`                            | Checks what removal leaves.             |

The harness checks the rules after the world settles. After each step, it lets virtual time pass until the twin made every webhook redelivery that it scheduled. Clockify sends a refused delivery again. The twin default follows the measured gaps: 60 s, 11 min and 31 min after a refused attempt. Clockify keeps redelivering for up to 24 hours after the first attempt and then stops (owner-stated, not measured); how often it redelivers inside that window is unknown, so the twin repeats the 31-minute gap as its own choice. So a webhook handler can throw on a 429 and rely on the redelivery. A queued 429 fault whose `retryAfter` has passed is dropped before the redelivery, because a rate limit does not last half a minute. A sustained fault, such as `server-error`, is not dropped. A handler that answers 2xx and drops the work still breaks the rules. The trace names each delivery that the twin gave up on. Set `immediate: true` on a rule that must also hold directly after a step, before any redelivery. The SDK repository has a complete example: `examples/time-ledger/tests/invariants.ts`.

The emulator answers from responses recorded on a trial workspace. It answers an operation without a recording with HTTP 501 and the header `X-Clockify-Emulator: unknown`. A test prints `warning E_TWIN_REFUSAL <operation>` for such a request of the add-on, and `--ready` and `--workflow verify` fail: the offline result says nothing about that operation, so compare it with a real workspace. The exception is `decisions: "model"`, the `checkInvariants` default. Then the observed outcomes in the behaviour model for the role and plan decide the request, and the reply has `X-Clockify-Emulator-Decision: model`. For recorded answers only, pass `emulator: { decisions: "recorded" }` to `checkInvariants`. The rate limit, retry timing and 429 bodies of the emulator are local choices. A successful simulation does not prove a permission on a real account.
