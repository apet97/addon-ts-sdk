# CSV time import

This add-on imports time entries from a CSV file. An admin chooses the file, checks a preview of each row and presses
Start. A background job writes the entries and continues after a stop. `create-clockify-addon` generated it from
[`addon.spec.json`](addon.spec.json).

## What it does

- **Preview.** It reads the file, matches names to Clockify records and shows one outcome and, when needed, one problem
  for each row. A preview changes nothing in Clockify. A new preview replaces the one that did not start.
- **Import.** It creates one entry for each row that waits, at most 20 in one second. Rows with a problem stay out, and
  the other rows are imported. An earlier import that did not end runs first.
- **Resume.** A process that starts again continues the import. An hourly job also starts it again.
- **Cancel.** The import stops after the rows in progress. Entries that are already in Clockify stay there.

Only an owner or admin can open the page, preview, start or cancel. The page shows the rows of the newest file and the
nine imports before it.

## The file

The first row names the columns: `user`, `project`, `task`, `tags`, `description`, `start`, `end`, `duration` and
`billable`. `user`, `start`, and `end` or `duration` are necessary. A file has at most 1,000 rows and 1 MiB.

- A time without an offset is wall-clock time in the profile time zone of the row's user, or UTC when the profile has
  none. A time with an offset, such as `2026-12-01T09:00+01:00`, is that instant.
- A time that the clock change skips is not valid. A time that it repeats is the first of the two: write the offset to
  name the second one. A duration is real time: across a clock change, the end on the wall clock can differ.
- When a row has an end and a duration, they must agree.
- `billable` is `yes` or `no`. A row without it is billable when its project is, and not billable without a project. The
  preview shows the value of each row.

## How it decides

| Case                                                                                        | What happens to the row                                                             |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| A name matches no user, active project, active task or tag, or more than one                | not valid                                                                           |
| A project, task, tag or description that the workspace requires is empty                    | not valid                                                                           |
| The entry is over a limit of Clockify, such as 999 hours or 3,000 characters of description | not valid                                                                           |
| It repeats an earlier row of the file                                                       | not valid                                                                           |
| Clockify has a finished entry with the same user, start, end, description, project and task | already in Clockify                                                                 |
| Clockify, or an earlier row of the file, has the same entry with another end                | not valid; correct the entry in Clockify, or keep one row                           |
| Clockify refuses the write for its rate limit                                               | sent again after a pause; after 10 refusals the import stops and Start continues it |
| Clockify answers with another error, or the answer is lost                                  | not sent again; the add-on looks for the entry                                      |
| No row of a page of 20 gets an answer, or each gets a 5xx                                   | the import stops; the rows that were not sent wait, and Start sends them            |
| The search finds exactly one matching entry, with the same tags and billable flag           | created                                                                             |
| The search finds no entry, two entries or a different one                                   | unknown; the import stops at the end and Start looks again                          |

An unknown row is never sent again by its own import. To import the unknown rows that Clockify does not have, preview the
same file again and press Start: the rows that Clockify has stay out.

A row whose start, description, project or task was corrected after an import is another entry for the add-on. Delete the
old entry in Clockify before you import such a row again.

An entry that was deleted or moved in Clockify after an import is not there any more, so the same file imports it again.

## What it does not do

- It does not run on the FREE plan. The add-on adds entries for other people, and Clockify's documentation gives this from
  the BASIC plan on. So BASIC is the lowest plan of the add-on. It was not measured on a FREE workspace.
- It does not change or delete an entry.
- It does not create a user, project, task or tag.
- It does not fill or check custom fields. When a time entry field is required, Clockify answers each row with an error,
  and the row stays unknown with that error as its problem.
- It does not start a timer, and a running timer does not count as an entry that is already there.
- It does not find a project or task that is archived or done.
- It does not check whether a user is active. Clockify decides whether it accepts the entry.
- It does not send a row again while Clockify can have its entry.

## Tests

- [`tests/independent.test.ts`](tests/independent.test.ts) checks the promises above from the outside, with expected
  instants worked out by hand.
- [`tests/preview.test.ts`](tests/preview.test.ts) checks the mapping, the problems and the required fields.
- [`tests/import.test.ts`](tests/import.test.ts) checks refusals, rate limits, cancellation, removal and a second process.
- [`tests/ambiguous.test.ts`](tests/ambiguous.test.ts) checks lost and unclear answers.
- [`tests/killed.test.ts`](tests/killed.test.ts) stops the process during an import.
- [`tests/overlap.test.ts`](tests/overlap.test.ts) checks that a file which is previewed or started twice adds each row
  once.
- [`tests/invariants.test.ts`](tests/invariants.test.ts) compares a completed import with Clockify in many made-up
  workspaces.
- [`tests/browser.test.ts`](tests/browser.test.ts) does one import in a real browser.

```sh
npm run verify   # types, spec, lint, format and all tests
npm run ready    # Marketplace readiness audit
```
