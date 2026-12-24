# Long entry flag

Flags each finished time entry longer than an admin-set threshold (default 10 hours) with the tag `long-entry`, and
lists this week's flagged entries on an admin sidebar page. The request workflow made it from
[`workflow/request.md`](workflow/request.md); the approved invariants are in
[`workflow/invariants.ts`](workflow/invariants.ts).

## What it does

- The add-on checks an entry when Clockify reports that it was saved, edited, split or restored, or that its timer was
  stopped. The add-on never flags a running timer. An entry of exactly the threshold is not flagged.
- With a threshold of 0 the add-on flags nothing, and the page says so. Clockify sends 0 when an admin empties the field.
- An edit decides again. An entry that is now short loses the tag and its row, and a long entry whose tag a person
  removed gets it back.
- A repeated, late or overlapping webhook changes nothing: the add-on handles the webhooks of an entry one after another,
  and reads the entry for each.
- The length is the time that passed, also when the clocks change. A week runs from Monday to Sunday in UTC, for every
  admin, and an entry belongs to the week in which it starts.

## What it does not do

- It does not run on the FREE plan. The add-on saves entries of other people, and Clockify's documentation gives this from
  the BASIC plan on. So BASIC is the lowest plan of the add-on. It was not measured on a FREE workspace.
- It does not check entries that were saved before it was installed.
- A new threshold does not check existing entries again. It decides for each entry when it is next saved. Until then, the
  entry keeps the flag it has, also after a change to 0, and the page says so.
- When someone splits an entry, Clockify reports each part in an event of its own: the old entry with its new end, and
  the rest as a new entry. The add-on checks each part by its own length.
- A timer that someone starts with the tag keeps it while it runs. The next edit or the stop decides.
- Clockify can answer "not found" for an entry that was just created. The add-on asks again for up to 4 seconds, and once
  more when Clockify sends the webhook again. An entry that is not there by then counts as deleted. So does an edited
  entry that Clockify does not find for 4 seconds. The entry is checked again when it is next saved.
- Clockify has no request that changes only the tags. The add-on saves the whole entry with the values that it read just
  before, so it can undo an edit that a person saves in the same moment.
- When Clockify refuses to save the entry, the entry keeps the tags that it has and is not listed. So a long entry can
  stay without the tag, for example when the workspace requires a project and the entry has none. An entry that is now
  short can keep the tag, for example when the workspace requires a tag and the entry has no other one.
- It does not follow a new name of the tag. Do not rename `long-entry` in Clockify: the add-on finds the tag by its name
  and makes a new one after a rename. Entries that were flagged before keep the renamed tag, also when they become short.
- The page lists at most 1000 entries, the longest ones, and says how many there are.
- The page shows the name that the last webhook about an entry of the person had. After a person changes their name, the
  old one stays until they save an entry again. When no webhook had a name, the page shows the user ID.

## Tests

- [`tests/independent.test.ts`](tests/independent.test.ts) checks the promises above as a person would, with two people
  and two projects.
- [`tests/overlap.test.ts`](tests/overlap.test.ts) changes an entry while the add-on still handles its last webhook, and
  refuses the add-on's reads.
- [`tests/page.test.ts`](tests/page.test.ts) checks the page with more than 1000 entries.
- [`tests/invariants.test.ts`](tests/invariants.test.ts) runs the approved invariants against the Clockify twin with
  repeated deliveries.
- [`tests/outputs.test.ts`](tests/outputs.test.ts) compares every field of the page and of the entries the add-on
  writes, on a Wednesday and on a Sunday.
- [`tests/planted.json`](tests/planted.json) lists bugs. `npm run planted` plants each in a copy of the app and fails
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
|              | each row: person's name, start (UTC), length                                                                      | the entry, formatted in the test                                                                                         | `outputs.test.ts`                                                  | length rounded up; start cut; person left out; ID instead of the name  |
|              | which rows, and their order                                                                                       | this week's entries, longest first                                                                                       | `outputs.test.ts`                                                  | next Monday included; shortest first                                   |

## Input coverage

Every input the app's `src` reads, the values the runs give it, and the planted change that ignores it and must
fail.

| Input                             | Values varied                                                                                   | Where                                                | Planted                                                                                               |
| --------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Entry `timeInterval.start`, `end` | 1 h to 26 h; exactly the threshold and one second more                                          | tag invariant                                        | length rounded to hours                                                                               |
| Running entry (`end` null)        | a timer without an end is never long; the same timer stopped after 3 h and 11.5 h               | `flags.test.ts`, `independent.test.ts`               | —                                                                                                     |
| Entry `tagIds`                    | none, other tags, the long-entry tag; a user's save that clears them                            | tag invariant, `outputs.test.ts`                     | other tags dropped; tag left on a short entry                                                         |
| Entry `userId`, `id`              | every member of the twin; two people of the same name                                           | admin-page invariant, `outputs.test.ts`              | person left out                                                                                       |
| Webhook event                     | created, updated, deleted; repeated deliveries; timer stopped, split, restored, late deliveries | tag and admin-page invariants, `independent.test.ts` | —                                                                                                     |
| Setting `thresholdHours`          | 0, 7.5, 8.2, 10, 12                                                                             | tag invariant, `outputs.test.ts`                     | another threshold on the page; threshold rounded to hours, or not rounded at all; 0 flags every entry |
| Existing `long-entry` tag         | absent (created once) or present                                                                | at-most-one-tag invariant                            | —                                                                                                     |
| Page time (`now`)                 | this week's Monday to Sunday                                                                    | `outputs.test.ts`, `flags.test.ts`                   | next Monday included; week named by its Sunday                                                        |
