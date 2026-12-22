# Use the emulator: the generated test, records, clock and faults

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

| In `clock.state` | Records |
| --- | --- |
| `users`, `groups` | `Mock User` owns the workspace and installed the add-on. `Other User` is a plain member. Both are in `Mock Group`. |
| `projects`, `tasks`, `clients` | `Joined Project` and `Hidden Project`, which are private and have both people, and `Public Project`. Each has one task: `Joined Task`, `Hidden Task`, `Public Task`. `Joined Project` belongs to `Mock Client`. |
| `entries` | One finished hour of each person on the day before `now`, without a project. |
| `approvals` | The timesheet of `Other User` for the week before waits for a decision. |
| `policies`, `timeOffRequests` | The policy `Mock Vacation`, in days. A request of `Other User` for one day waits for a decision. Clockify counts it as used, so the balance of `Other User` is 0 with 1 day used. |
| `tags`, `expenseCategories` | `Mock Tag` and `Mock Travel`. |

A rule about time off, approvals or totals meets these records too. The option `seed` adds records, and a test can change these through the API with `user`.

`inject({ kind, remaining })` queues a fault for a bounded number of matching requests. The kinds: `server-error`, `clockify-429`, `proxy-429`, `before-write`, `after-write`, `disconnect-after-write`, `timeout-after-write`, `expired-token`, `repeat-page`, `skip-page`, `partial-page`, `not-visible`, `stale-rates`. By default, a fault takes the next matching request from any caller. Set `caller: "addon"` to hit only the add-on's own requests, which send `X-Addon-Token`. Set `caller: "user"` to hit only a person's requests. Then the simulated users of a test never get a fault meant for the add-on. Set `operation` to hit only requests of one Clockify operation, by its name in `uses`, such as `operation: "timeEntries.update"`. Without it, a fault for a write can hit another request than the one that the test means. The kinds `not-visible`, `stale-rates` do not take `operation`. `checkInvariants` aims its faults at the add-on unless a fault sets `caller`.

The emulator answers from responses recorded on a trial workspace. It answers an operation without a recording with HTTP 501 and the header `X-Clockify-Emulator: unknown`. A test prints `warning E_TWIN_REFUSAL <operation>` for such a request of the add-on, and `--ready` and `--workflow verify` fail: the offline result says nothing about that operation, so compare it with a real workspace. Under `startTwin` and `checkInvariants`, the error of the add-on names the operation and the reason too. The exception is `decisions: "model"`, the default of both. Then the observed outcomes in the behaviour model for the role and plan decide the request, and the reply has `X-Clockify-Emulator-Decision: model`. For recorded answers only, pass `emulator: { decisions: "recorded" }` to `checkInvariants`, or `decisions: "recorded"` to `startTwin`. The rate limit, retry timing and 429 bodies of the emulator are local choices. A successful simulation does not prove a permission on a real account.
