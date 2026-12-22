# Long entry flag

Flags each finished time entry longer than an admin-set threshold (default 10 hours) with the tag `long-entry`, and
lists this week's flagged entries on an admin sidebar page. The request workflow made it from
[`workflow/request.md`](workflow/request.md); the approved invariants are in
[`workflow/invariants.ts`](workflow/invariants.ts).

## Tests

- [`tests/invariants.test.ts`](tests/invariants.test.ts) runs the approved invariants against the Clockify twin with
  repeated deliveries.
- [`tests/outputs.test.ts`](tests/outputs.test.ts) compares every field of the page and of the entries the add-on
  writes, on a Wednesday and on a Sunday.
- [`tests/planted.json`](tests/planted.json) lists 15 bugs. `npm run planted` plants each in a copy of the app and warns
  when no test notices it.
- [`tests/flags.test.ts`](tests/flags.test.ts) checks the threshold and the week's bounds.

## Output coverage

| Output       | Field                                                                                                             | Compared with                                                                                                            | Where                                                              | Planted                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Entry update | `tagIds`                                                                                                          | `long-entry` added above the threshold, removed below it, other tags kept; lengths at and one second over each threshold | tag invariant, `outputs.test.ts`                                   | other tags dropped; tag left on a short entry; length rounded to hours |
|              | every other field (`description`, `billable`, `projectId`, `taskId`, `start`, `end`, `customFieldValues`, `type`) | the entry before the update                                                                                              | `outputs.test.ts`; description, start and end also by an invariant | billable flipped; description cleared; project dropped; end moved      |
| Tag created  | `name`, one per workspace                                                                                         | `long-entry`                                                                                                             | at-most-one-tag invariant                                          | —                                                                      |
| Stored list  | user, start, seconds                                                                                              | the twin's entry                                                                                                         | admin-page invariant                                               | —                                                                      |
| Page         | threshold, week                                                                                                   | the setting; Monday of this week, computed in the test                                                                   | `outputs.test.ts`                                                  | another threshold; week named by its Sunday                            |
|              | each row: user, start (UTC), length                                                                               | the entry, formatted in the test                                                                                         | `outputs.test.ts`                                                  | length rounded up; start cut; user left out                            |
|              | which rows, and their order                                                                                       | this week's entries, longest first                                                                                       | `outputs.test.ts`                                                  | next Monday included; shortest first                                   |

## Input coverage

Every input the app's `src` reads, the values the runs give it, and the planted change that ignores it and must
fail.

| Input                             | Values varied                                                        | Where                                   | Planted                                        |
| --------------------------------- | -------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------- |
| Entry `timeInterval.start`, `end` | 1 h to 26 h, at and one second over each threshold                   | tag invariant                           | length rounded to hours                        |
| Running entry (`end` null)        | a timer without an end is never long                                 | `flags.test.ts`                         | —                                              |
| Entry `tagIds`                    | none, other tags, the long-entry tag; a user's save that clears them | tag invariant, `outputs.test.ts`        | other tags dropped; tag left on a short entry  |
| Entry `userId`, `id`              | every member of the twin                                             | admin-page invariant, `outputs.test.ts` | user left out                                  |
| Webhook event                     | created, updated, deleted; repeated deliveries                       | tag and admin-page invariants           | —                                              |
| Setting `thresholdHours`          | 8, 10, 12                                                            | tag invariant, `outputs.test.ts`        | another threshold on the page                  |
| Existing `long-entry` tag         | absent (created once) or present                                     | at-most-one-tag invariant               | —                                              |
| Page time (`now`)                 | this week's Monday to Sunday                                         | `outputs.test.ts`, `flags.test.ts`      | next Monday included; week named by its Sunday |
