# Write the invariants

`workflow/invariants.ts` exports `invariants = defineInvariants({ invariants, steps, faults, settled, upgrade })` from `@apet97/clockify-addon-sdk/testing`. Write one invariant for each promise in the request. An invariant checks the twin records (`world.clock.state`, for example `entries` and `users`) and the add-on tables (`world.db`). It returns a message when the rule is broken. It says how many records it looked at with `world.compared(count, "the record that the rule needs")`: a rule that never had one fails the run, and `propose` refuses a rule that never says it. Do not read the add-on code or its stored settings to decide what is correct. Keep what the steps did in a `WeakMap` keyed by `world.clock`.

Steps act as users and Clockify do:

| Call | Does |
| --- | --- |
| `world.people()` | The IDs of the people who can log time now. |
| `world.userFetch(userId)` | Calls the twin as a person. The twin delivers the matching webhooks. It throws when the twin has no measured answer, so the run names the request. Round the start and the end of an entry down to the second: the clock can stand between two seconds, and the twin takes whole ones. |
| `world.clock.sendLifecycle("SETTINGS_UPDATED", { settings })` | Changes a setting. Draw 0 for a number too: an emptied field arrives as 0. |
| `world.runSchedules()` | Moves the twin clock, which is also `ctx.now()`, an hour ahead and runs the jobs that are due. |
| `world.now()` | The time a handler reads from `ctx.now()`. Date the records of a step and a rule about "today" from it. |
| `world.action(path)` | Presses a page button. |
| `world.finished(subjectId)` | Waits until a job has ended and gives its last state. A button that starts a job answers before the job ends, so call it at the end of that step. |

The harness adds the records of an ordinary workspace, and steps and faults that follow from the spec. `invariants-world.md` lists them. Let your steps change only the records that they made. Leave a default out only with a reason in `defaults`, which the reviewer reads in the proposal.

The harness also injects the faults that you list, between steps: `clockify-429`, `proxy-429`, `repeat-page`, `skip-page`, `webhook-repeat` and the others in `emulator.md`. A twin fault hits only the add-on's own requests, never the `world.userFetch` or `world.clock.fetch` calls of a step. So a step can treat any error as a broken test. To aim a fault at people too, set `caller: "user"` or `"any"` on it. The generated `tests/invariants.test.ts` passes the token codec, so the file needs no setup. `invariants-world.md` describes the world.

A rule says how many records it compared: `world.compared(long.length, "an entry longer than the threshold")`. Every rule calls it in its check. A rule that compared nothing in all runs proves nothing: the check fails and names the record that was missing. Then add a step or a record that gives the rule one.

| Step or hook | Does |
| --- | --- |
| `world.action(path, body, { user })` | Acts as another person, with the role from the workspace. |
| `world.restart` | Restarts or crashes the process. |
| `world.advance` | Lets time pass. |
| `setup` | Prepares each run. |
| `transport` | Stands between the add-on and Clockify. |
| `removed` | Checks what removal leaves. |

The twin starts with a small seeded workspace, which `emulator.md` lists. To add the records that a rule needs, such as projects with budgets or entries with rates, add `emulator: { seed: { projects, entries, clients }, now }` to `defineInvariants`. Seeded IDs must not repeat the default IDs.

`checkInvariants` runs the twin with `decisions: "model"` by default. A request that no recording covers gets a "synthetic" reply from the observed outcomes in the behaviour model for the role and plan, not a local 501. To allow only recorded answers, set `emulator: { decisions: "recorded" }`.

The twin answers a report only when each entry of its period has:

- a start and an end in whole seconds
- when the report shows amounts, a whole number as `hourlyRate` and as `costRate`, in the currency of the workspace

The two entries of the default workspace, on the day before the start of the clock, have no rates. Seed your entries on other days, or let the report hide its amounts.

One virtual second passes before each step, so the per-second rate limit of the twin applies to each step. A page, view or action sends a read answered 429 again at most twice. Its transport never sends a write again; `writeOnce` sends a write again only after Clockify's own refusal (`clockify-429`), never after a `proxy-429`. So a page under repeated `clockify-429` faults, or a page whose write gets a `proxy-429`, answers an error unless it handles it.

One rule and one step of the short-entries example in the SDK repository. For a complete file, read `node_modules/create-clockify-addon/shapes/team-report/workflow/invariants.ts`.

```ts
export const invariants = defineInvariants({
  invariants: [
    {
      name: "every short entry a user saved is listed",
      description:
        "A finished entry saved during the run and shorter than the minimum appears on the page, once.",
      async check(world) {
        const ids = new Set((await listed(world)).map(({ id }) => id));
        const short = finishedSaved(world).filter(
          (entry) => secondsOf(entry) < limit(world),
        );
        world.compared(
          short.length,
          "a saved entry that is shorter than the minimum",
        );
        const missing = short.filter((entry) => !ids.has(entry.id));
        if (missing.length)
          return `${missing.length} short entries are missing from the list, such as ${missing[0]!.id}.`;
      },
    },
  ],
  steps: [
    {
      name: "a user saves a finished entry",
      weight: 4,
      async run(world) {
        const userId = world.random.pick(world.people())!;
        const start = Date.UTC(
          2026,
          0,
          1 + world.random.int(28),
          8 + world.random.int(8),
        );
        const length = seconds(world);
        const response = await send(world, userId, "POST", "/time-entries", {
          start: new Date(start).toISOString(),
          end: new Date(start + length * SECOND).toISOString(),
          description: "Invariant step",
        });
        const created = (await response.json()) as TwinEntry;
        run(world).touched.add(created.id);
        world.note(`${userId} saved ${created.id} (${length} s)`);
      },
    },
  ],
});
```
