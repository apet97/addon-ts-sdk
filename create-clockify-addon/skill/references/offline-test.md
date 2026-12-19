# Write an offline test

The generator writes `tests/addon.e2e.test.ts`. It starts the add-on, connects it to the Clockify emulator from `@apet97/clockify115-testkit/addon` and sends signed lifecycle, page, action and webhook requests. No Clockify account is needed. Put more tests beside it; `npm test` runs `tests/*.test.ts`.

`emulateAddon({ manifest, role, handler, now })` returns the emulator.

It has `addonId`, `publicKeyPem`, `authToken`, `url`, `backendUrl`, `reportsUrl`, `ptoUrl`, `sendLifecycle`, `sendComponent`, `sendWebhook`, `settings`, `workspaceId`, `close`, `fetch`, `state`, `scope`, `workspace`, `userId`, `events`, `role`, `server`, `requests`, `fixtures`, `rateLimit`.

- `jwksUrl`: Use with the emulator fetch, or with HTTP after listen().
- `listen`: Bind 127.0.0.1 and issue credentials with local service URLs.
- `sendFromComponent`: Send a view GET or action POST as the component's script does: same-origin metadata, a fresh x-addon-token, and Origin on POST only.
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

The emulator has its own clock. It starts at `now`, an ISO date or a timestamp with an offset. Without `now`, it starts at a fixed instant, not at the current time. It moves only with `advance(ms)`. The seeded time entries, approval requests and time-off requests are relative to the UTC day of `now`. For example, the seeded time entries are on the day before. The add-on uses the real clock. Thus, when a test examines dates, days or weeks, give `now` to `emulateAddon` and set the add-on clock to the same instant. In a `node:test` test of a Node project, `t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) })` does this. Calculate the expected dates from `now`. Do not compare seeded data with a fixed date in the test.

`inject({ kind, remaining })` queues a fault for a bounded number of matching requests. The kinds: `clockify-429`, `proxy-429`, `before-write`, `after-write`, `server-error`, `disconnect-after-write`, `timeout-after-write`, `expired-token`, `repeat-page`, `skip-page`, `partial-page`, `not-visible`, `stale-rates`. By default a fault takes the next matching request from any caller; set `caller: "addon"` to hit only the add-on's own requests (those that send `X-Addon-Token`) or `caller: "user"` to hit only a person's requests, so a test's simulated users never receive a fault meant for the add-on. `checkInvariants` aims its faults at the add-on unless a fault sets `caller`.

To check business rules, declare invariants with `defineInvariants` from `@apet97/clockify-addon-sdk/testing` and pass them to `checkInvariants({ addon, invariants, steps, faults, upgrade })`. It runs seeded random steps against the emulator with faults, an upgrade from an earlier migration with stored data, and removal, and reports the first broken invariant with the seed that replays it. Steps can act as another roster member with `world.action(path, body, { user })`, restart or crash the process with `world.restart`, and let time pass with `world.advance`; `setup`, `transport` and `removed` prepare each run, stand between the add-on and Clockify, and check what removal leaves. Rules are checked once the world has settled: after each step the harness lets virtual time pass until the twin has made every webhook redelivery it scheduled (Clockify sends a refused delivery again; the twin's default is one more attempt after 34 s), so a webhook handler may throw on a 429 and rely on that redelivery. A queued 429 fault whose `retryAfter` has passed is dropped before the redelivery, since a rate limit does not last half a minute; a sustained fault such as `server-error` is not. A handler that answers 2xx and drops the work still breaks the rules, and a delivery the twin gave up on is named in the trace. Set `immediate: true` on a rule that must also hold straight after a step, before any redelivery. The SDK repository's `examples/time-ledger/tests/invariants.ts` is a complete example.

The emulator answers from responses recorded on a trial workspace. It answers an operation without a recording with HTTP 501 and the header `X-Clockify-Emulator: unknown`, unless it runs with `decisions: "model"`, which `checkInvariants` uses by default: then the behaviour model's observed outcomes for the role and plan decide such a request, and the reply carries `X-Clockify-Emulator-Decision: model`. Pass `emulator: { decisions: "recorded" }` to `checkInvariants` for recorded answers only. Its rate limit, retry timing and 429 bodies are local choices. A successful simulation does not prove a permission on a real account.
