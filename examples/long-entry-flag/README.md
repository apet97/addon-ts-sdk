# Long entry flag

Flags each finished time entry longer than an admin-set threshold (default 10 hours) with the tag `long-entry`, and
lists this week's flagged entries on an admin sidebar page. The request workflow made it from
[`workflow/request.md`](workflow/request.md); the approved invariants are in
[`workflow/invariants.ts`](workflow/invariants.ts).

## Tests

- [`tests/invariants.test.ts`](tests/invariants.test.ts) runs the approved invariants against the Clockify twin with
  repeated deliveries.
- [`tests/outputs.test.ts`](tests/outputs.test.ts) compares every field of the page and of the entries the add-on
  writes, with fourteen planted changes.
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
