# Migration kit

Imports time from Harvest or a CSV file through one engine: locked mappings, a preview that must be current,
receipts that survive restarts, historical rates and a final reconciliation. `create-clockify-addon` generated it from
[`addon.spec.json`](addon.spec.json).

## What an import does not do

- It does not write rows the source read leaves out: a running timer, time dated today or later in Harvest, a row
  without time and a CSV row it cannot read, such as one with a date that does not exist. The read's
  answer counts them (`skipped`), and the page names the first 200 of them with the reason.
- It does not leave out a Harvest entry that starts in the hour that a clock change skips. The entry starts an hour later
  and keeps its duration.
- The final check does not cover every row the read kept. It covers the rows the preview counts as `write`. The preview
  counts the others as `skipped`, and the page names the first 200 of them with the reason, except the rows that an
  earlier import wrote unchanged.
- It writes one of several rows with the same person, project, note, start and end, also when their IDs, rates or
  billable states differ or an earlier import wrote one of them: after a lost answer it could not tell their entries
  apart. Give each row its own note to import all of them.
- It does not write a CSV file in which two different rows have the same `id`: the read refuses the file. An ID also
  counts once across all CSV files with the same name of the list. A file under another name is another source, so its
  rows are written even when an earlier import wrote them under the first name.
- It does not change an entry an earlier import wrote. A row that changed in the source since then is counted in the
  preview (`changedSinceImport`) and left as it is. The final check names the number of these rows and does not
  pass, so the migration closes as `PARTIAL`.
- It does not hide a row Clockify refused. The row counts in the expected total, so the final check fails and the
  migration closes as `PARTIAL`. Remove the cause, then press Preview and Start: each start sends these rows again, and so
  does a later import of the same source.
- It does not write a row again when the answer was lost and Clockify has an entry with the same start, or the same note
  within half a day: a person may have edited it. The other rows go on, the import stops at its end, and the page names
  the row and what to do. An entry whose start and note both changed is not recognized, so that row is written twice.
- It does not write a billable row without a rate, or with rate 0, as billable: the entry becomes non-billable.
- It does not write a billable row with a rate and without a project: the import can set a rate only for a member of a
  project. The preview names these rows as a blocker.
- It does not read more than 20,000 entries at once. Give the Harvest form the first and the last day, and import one part
  after the other.
- It does not set rates on a project it would create, or for a person who is not a member of the project. The preview
  names both as blockers.
- It does not leave a member at a rate of the source: the member has it in the project only while the import writes the
  member's rows there, and then gets the own rate back, also when the import stops. The add-on takes no rate away, so a
  member who had none keeps the latest source rate. In Clockify, `null` as the member's rate in the project's member list
  takes the own rate away.
- It does not change the rate of time that a member logged in Clockify and that started before the import. A logged entry
  with a later start gets the rates of the import, and at the end the rate that the member has then. A rate that somebody
  changes in Clockify during the import stays too, and the page names the member. Each rate counts from one minute before
  the `Date` header of Clockify's answer. Without this header the add-on uses its own clock minus one minute.
- It does not write a row that starts after the source was read: Clockify gives such an entry each new rate of the
  member, so the import could not keep its own. The page names these rows. Read the source again when they have started.
- It does not prove the billable amount where Clockify shows no hourly rate for an entry: the check takes the source's
  amount for that entry.

## Tests

- [`tests/invariants.ts`](tests/invariants.ts): seeded runs of CSV and Harvest imports against the Clockify twin, with
  create faults, a process that dies after Clockify took a create, and an outage among the rows with rates. A row is
  written once; every import that runs to its end is imported; each entry is in Clockify as the source has it; the final
  check's totals match the source data. An import that an outage stopped is closed, and the member has the own rates
  again.
- [`tests/planted.json`](tests/planted.json) lists bugs. `npm run planted` plants each in a copy of the app and fails when no
  test notices it.
- [`tests/outputs.test.ts`](tests/outputs.test.ts): every field of the replies, the page and the final check of a CSV
  import.
- [`tests/rates.test.ts`](tests/rates.test.ts), [`tests/adapters.test.ts`](tests/adapters.test.ts) and
  [`tests/flow.test.ts`](tests/flow.test.ts): historical rates, the Harvest and CSV adapters, and the import flow.
  `rates.test.ts` also runs the final check on billable entries read back with a changed person, time, billable flag
  or rate.
- [`tests/independent.test.ts`](tests/independent.test.ts): acceptance tests written from what the kit promises, not from
  its code, with every expected value worked out by hand.
- [`tests/inputs.test.ts`](tests/inputs.test.ts): source and Clockify inputs the twin runs hold fixed (CSV cost
  rates, a person without an email, Harvest clients and project codes, the suggested mapping).

## Output coverage

| Output               | Field                                                                                                                        | Compared with                                                                                                                                                        | Where                                                                    | Planted                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Time entry written   | `userId`, `start`, `end`, `billable`                                                                                         | the source data the test generated, read in UTC, Europe/Belgrade or America/New_York: CSV rows partly in wall clock without an offset, Harvest days from 09:00 local | source invariant, `adapters.test.ts`                                     | entry ends early (CSV); zone ignored; Harvest day in UTC                                                  |
|                      | `description`                                                                                                                | the source note: entries are found by it, so a cut note is a missing entry                                                                                           | imported invariant                                                       | —                                                                                                         |
|                      | `projectId`                                                                                                                  | the source project's name, through the twin's projects                                                                                                               | source invariant                                                         | —                                                                                                         |
|                      | `hourlyRate`                                                                                                                 | the source's rate for billable rows                                                                                                                                  | source invariant                                                         | —                                                                                                         |
|                      | one entry per row                                                                                                            | the source rows                                                                                                                                                      | once invariant                                                           | uncertain send as absent; lost answer as not sent                                                         |
| Project created      | `name`                                                                                                                       | the source project                                                                                                                                                   | source invariant                                                         | —                                                                                                         |
|                      | `isPublic`                                                                                                                   | true                                                                                                                                                                 | source invariant                                                         | private project                                                                                           |
| Member rates written | hourly and cost rate per project member                                                                                      | the source data in the emulator, a model of Clockify's rate rule                                                                                                     | source invariant, `rates.test.ts`, `independent.test.ts`                 | rate not set; earlier time changed; admin's rate replaced; not given back at the end, at a stop, at Close |
| Read answer          | `status`, `message`, `source`, `entries`, `skipped`, `people`, `projects`, `mapping`                                         | the CSV and the twin's members and projects                                                                                                                          | `outputs.test.ts`                                                        | skipped rows counted; mapping dropped                                                                     |
| Preview answer       | `write`, `writtenEarlier`, `changedSinceImport`, `skipped`, `leftOut`, `blockers`, `createProjects`, `rateStreams`, `digest` | the CSV's rows and member-project pairs                                                                                                                              | `outputs.test.ts`; rows that start later: `independent.test.ts`          | every row as written earlier; row that starts too late kept                                               |
| Final check          | `status`, `compared`, `missing`, `refused`, `issues`                                                                         | the rows of the import                                                                                                                                               | totals invariant, `outputs.test.ts`                                      | —                                                                                                         |
|                      | `expected`, `actual` seconds and billable cents                                                                              | the source data, refused rows included, summed in the test                                                                                                           | totals invariant, `outputs.test.ts`; refused rows: `independent.test.ts` | a minute more per row; fraction counted twice                                                             |
| Page                 | stage text, rows that the read left out, import progress, lock, mapping, preview counts, blockers, final check sentence      | the answers above                                                                                                                                                    | `outputs.test.ts`                                                        | changed count; found seconds; unlocked mapping; progress under the migration ID                           |
| Close answer         | `status`, `migrationId`, `reason`                                                                                            | the read's migration and a checked import                                                                                                                            | `outputs.test.ts`                                                        | closed as partial                                                                                         |

## Input coverage

Every input the app's `src` reads, the values the tests give it, and the planted change that ignores it and must
fail. The invariants import billable rows with different hourly rates into the emulator. Cost rates, a member's
earlier rate and the final check's read-back are varied against small models in unit tests.

| Input                                                                        | Values varied                                                                                               | Where                                                    | Planted                         |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------- |
| CSV `start`, `end`                                                           | with an offset, or wall clock in UTC, Europe/Belgrade or America/New_York, across a DST change              | source invariant, `adapters.test.ts`                     | entry ends early; zone ignored  |
| CSV `duration`                                                               | `1:30`, `1`, `0` (skipped)                                                                                  | `adapters.test.ts`                                       | —                               |
| CSV `person`, `email`                                                        | with an email (matched by it), without one (known by name)                                                  | invariants, `inputs.test.ts`                             | people keyed by email only      |
| CSV `project`                                                                | empty, a public project, a private one, a new project                                                       | source invariant                                         | new project private             |
| CSV `notes`                                                                  | short and long notes                                                                                        | imported invariant                                       | —                               |
| CSV `id`                                                                     | given, or derived from the row                                                                              | invariants, `adapters.test.ts`                           | uncertain send as absent        |
| CSV form `account`                                                           | empty, and a name for a second file with the IDs of the first                                               | `independent.test.ts`                                    | —                               |
| CSV `billable`, `billable_rate`                                              | yes with a rate, yes without one (demoted), no                                                              | source invariant, `adapters.test.ts`, `rates.test.ts`    | rate not set                    |
| CSV `cost_rate`                                                              | 40.50, empty                                                                                                | `inputs.test.ts`                                         | cost rate column ignored        |
| Request `timeZone`                                                           | UTC, Europe/Belgrade, America/New_York                                                                      | source invariant                                         | zone ignored                    |
| Harvest `rounded_hours`, `hours`                                             | 0.75 of 0.76; 1 of 1.01                                                                                     | source invariant, `adapters.test.ts`                     | —                               |
| Harvest `spent_date`, `started_time`                                         | days from 09:00 in the zone; `1:30pm`, `09:00`                                                              | source invariant, `adapters.test.ts`                     | Harvest day in UTC              |
| Harvest `is_running`, negative hours, today, `billable` null, no project     | each skipped with its reason                                                                                | `adapters.test.ts`                                       | —                               |
| Harvest `billable`, `billable_rate`, `cost_rate`                             | false; true with 120.50 and 40; true without a rate                                                         | `adapters.test.ts`                                       | —                               |
| Harvest project `client`, `code`                                             | with and without a client; a shared name with and without a code                                            | `inputs.test.ts`                                         | client left out; code ignored   |
| Harvest user `first_name`, `last_name`, `email`                              | two users with emails, one without                                                                          | invariants, `inputs.test.ts`                             | —                               |
| Harvest `from`, `to`                                                         | one day of two; no day (refused)                                                                            | `independent.test.ts`                                    | —                               |
| Harvest token and account                                                    | accepted, refused (401)                                                                                     | invariants, `adapters.test.ts`                           | —                               |
| Clockify users `email`, `name`                                               | matched by email though the names differ; by name without an email                                          | `inputs.test.ts`, `outputs.test.ts`                      | people matched by name only     |
| Clockify projects `name`, `archived`                                         | an active and an archived project of the source's name                                                      | `inputs.test.ts`                                         | archived project mapped         |
| Clockify project members `hourlyRate`, `costRate`, `membershipStatus`        | a rate or none before the import; active, inactive, absent                                                  | `rates.test.ts`                                          | inactive member taken as active |
| Clockify entry read back: `userId`, `timeInterval`, `billable`, `hourlyRate` | as written; another person; 30 min longer; non-billable; 40.00 instead of 50.00                             | `rates.test.ts`                                          | each one ignored (four plants)  |
| Clockify entry read back: `description`, `projectId`                         | as written; an entry deleted in Clockify                                                                    | `flow.test.ts`, invariants                               | —                               |
| Mapping form, preview `digest`, `migrationId`                                | suggested and changed mappings; malformed JSON, a stale digest and the page of an earlier migration refused | `flow.test.ts`, `outputs.test.ts`, `independent.test.ts` | unlocked mapping                |
