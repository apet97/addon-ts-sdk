# Write the invariants

`workflow/invariants.ts` exports `invariants = defineInvariants({ invariants, steps, faults, settled, upgrade })` from `@apet97/clockify-addon-sdk/testing`. Write one invariant for each promise of the request. An invariant checks the twin records (`world.clock.state`; its lists `entries`, `users` and `expenses` have the types `InvariantEntry`, `InvariantUser` and `InvariantExpense`) and the tables of the add-on (`world.db`), and returns a message when the rule is broken. Do not read the code or the stored settings of the add-on to decide what is correct.

For a complete file, read `node_modules/create-clockify-addon/shapes/team-report/workflow/invariants.ts`. One rule and one step of the short-entries example of the SDK repository:

{{invariants}}

- Each rule says how many records it compared: `world.compared(long.length, "an entry longer than the threshold")`. A rule that compared nothing in all runs proves nothing: the check fails and names the missing record. Then add a step or a record that gives the rule one. `propose` refuses a rule that never says it.
- Keep what the steps did in a `WeakMap` keyed by `world.clock`.
- Let your steps change only the records that they made.

Steps act as users and Clockify do:

| Call or hook                                                  | Does                                                                                                                                                                          |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `world.people()`                                              | The IDs of the people who can log time now.                                                                                                                                   |
| `world.userFetch(userId)`                                     | Calls the twin as a person, and the twin delivers the matching webhooks. It throws when the twin has no measured answer. Give the start and end of an entry in whole seconds. |
| `world.clock.sendLifecycle("SETTINGS_UPDATED", { settings })` | Changes a setting. Draw 0 for a number too: an emptied field arrives as 0.                                                                                                    |
| `world.runSchedules()`                                        | Moves the twin clock, which is also `ctx.now()`, an hour ahead and runs the due jobs.                                                                                         |
| `world.advance(ms)`                                           | Lets time pass.                                                                                                                                                               |
| `world.now()`                                                 | The time that a handler reads from `ctx.now()`. Date the records of a step and a rule about "today" from it.                                                                  |
| `world.action(path, body, { user })`                          | Presses a page button, also as another person with their role.                                                                                                                |
| `world.finished(subjectId)`                                   | Waits until a job ends and gives its last state. A button that starts a job answers before the job ends, so call this at the end of the step.                                 |
| `world.restart`                                               | Restarts or crashes the process.                                                                                                                                              |
| `setup`                                                       | Prepares each run.                                                                                                                                                            |
| `transport`                                                   | Stands between the add-on and Clockify.                                                                                                                                       |
| `removed`                                                     | Checks what removal leaves.                                                                                                                                                   |

The harness adds records, steps and faults of its own, and injects the faults that you list between the steps: `clockify-429`, `proxy-429`, `repeat-page`, `skip-page`, `webhook-repeat` and the others in `emulator.md`. A twin fault hits only the requests of the add-on, never `world.userFetch` or `world.clock.fetch`. So a step can treat any error as a broken test. To aim a fault at people too, set `caller: "user"` or `"any"`. When a rule fails on a record or a step that you did not make, read `invariants-world.md`. The generated `tests/invariants.test.ts` passes the token codec, so the file needs no setup.

The twin starts with a small seeded workspace (`emulator.md`). To add records that a rule needs, such as projects with budgets or entries with rates, give `defineInvariants` an option `emulator: { seed: { projects, entries, clients }, now }`. Seeded IDs must not repeat the default IDs. A request that no recording covers gets an answer from the behaviour model, not a 501. For recorded answers only, set `emulator: { decisions: "recorded" }`.

The twin answers a report only when each entry of its period has a start and an end in whole seconds. When the report shows amounts, each entry also needs a whole number as `hourlyRate` and `costRate`, in the currency of the workspace.

One virtual second passes before each step, so the rate limit of the twin applies to each step. A page, view or action sends a read answered 429 again at most twice. Its transport never sends a write again. `writeOnce` sends a write again only after Clockify's own refusal (`clockify-429`), never after `proxy-429`. So under repeated `clockify-429` faults, or after a `proxy-429` on a write, a page answers an error unless it handles it.
