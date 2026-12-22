# Migrating to 2.0

The next release of `@apet97/clockify-addon-sdk` is 2.0.0. This page collects its breaking changes and what to change. Each one is in [`CHANGELOG.md`](../CHANGELOG.md) under "Breaking", with the reason.

| Change | What to do |
|---|---|
| Uninstall deletes every row of the installation's workspace from each SQL table with a `workspace_id` column, before `onDeleted` runs. | Move reads of your own tables out of `onDeleted`; they find the tables empty. |
| Every Clockify request of a `/define` instance waits for a per-workspace budget of 40 requests per second (`requestBudget.perSecond`, 1 to 50), shared through the database on D1 and PostgreSQL. | Set `requestBudget.perSecond` if a burst must go faster, within Clockify's 50. Set `requestBudget.shared: false` only if one process serves the database. |
| `AddonErrorSource` gains `"job"`, `"storage"` and `"health"`. | Handle the new values in a `switch` over `context.source`, or keep a default that does not throw. |
| `ClockifyAddonClient` resends a mutation only after Clockify's own rate-limit refusal, a 429 whose `message` is "Too many requests!" or "Too many requests". After a network error, a timeout, a 5xx or a 429 with another body it throws after one send; only `GET`, `HEAD` and `OPTIONS` repeat then. | Read the record back before you send the mutation again. |
| `/define` no longer exports `JOB_RATE_LIMIT_WAITS`. | `import { policy } from "@apet97/clockify115-sdk/behavior"` and read `policy.addon.waits`, or pass `maxRetries` per call. |
| `JobStore.listRows`, `JobContext.releaseRow`, `JobContext.fencedAtomic`, `AddonJobs.rows` and `AddonJobContext.sleep` are required members. | Code that implements these interfaces itself, such as a test double, adds them. A store double can wrap `createJobStore(db)` over an in-memory SQLite database. |
| `create-clockify-addon --check` reports `E_RAW_TIME_WINDOW` for a direct `timeEntries.listForUser` call that can send `start` or `end`. | Read entries with `timeEntriesIn` (`/define`) or `entriesStartingIn` (`@apet97/clockify115-sdk/dates`). Where a direct call must stay, write `// raw-time-window: <reason>` on the line above it. |
| `checkInvariants` and the local host run the add-on on the Clockify twin's clock, and `create-clockify-addon --check` reports `E_RAW_CLOCK` for `Date.now()`, `new Date()` without an argument and `performance.timeOrigin` in the code a handler reaches. | Read the time from `ctx.now()` and give it to library code as an argument. In a test, date records around `world.now()`, or around `drawn.now` in `emulator: (seed, drawn) => options`, not around the real date. Where a raw read must stay, write `// raw-clock: <reason>` on the line above it. |
| `timeEntriesIn` needs `types` in its options. Without it a TypeScript project does not compile. | Pass `types: ["REGULAR"]` for working time, a list of types, or `types: "all"` for every entry, breaks, holidays and time off included. |
| `create-clockify-addon --check` reports `E_STALE_RESEND`, `E_HOURS_FRACTION` and `E_RECORD_UNNAMED`. | Give `writeOnce` a `read` for each update. Compare a limit in hours through `hoursToMilliseconds`. Stop a timer with `stopTimer`. |

The paired Clockify SDK's own breaking changes are in its [migration guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/migration-1.0.md). The one an add-on meets most is that typed responses now say `T | null` where Clockify returns `null`: test for `null` as well as `undefined`.
