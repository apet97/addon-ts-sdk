# Migration kit

Imports time from Harvest or a CSV file through one engine: locked mappings, a preview that must be current,
receipts that survive restarts, historical rates and a final reconciliation. `create-clockify-addon` generated it from
[`addon.spec.json`](addon.spec.json).

## Tests

- [`tests/invariants.ts`](tests/invariants.ts): seeded runs of CSV and Harvest imports against the Clockify twin, with
  create faults and a process that dies after Clockify took a create. A row is written once; every import ends
  imported; each entry is in Clockify as the source has it; the final check's totals match the source data.
- [`tests/planted.test.ts`](tests/planted.test.ts): five planted bugs, each breaking one invariant.
- [`tests/outputs.test.ts`](tests/outputs.test.ts): every field of the replies, the page and the final check of a CSV
  import, with eight planted changes.
- [`tests/rates.test.ts`](tests/rates.test.ts), [`tests/adapters.test.ts`](tests/adapters.test.ts) and
  [`tests/flow.test.ts`](tests/flow.test.ts): historical rates, the Harvest and CSV adapters, and the import flow.

## Output coverage

| Output               | Field                                                                                                             | Compared with                                                              | Where                               | Planted                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------- |
| Time entry written   | `userId`, `start`, `end`, `billable`                                                                              | the source data the test generated                                         | source invariant                    | entry ends early (CSV)                            |
|                      | `description`                                                                                                     | the source note: entries are found by it, so a cut note is a missing entry | imported invariant                  | —                                                 |
|                      | `projectId`                                                                                                       | the source project's name, through the twin's projects                     | source invariant                    | —                                                 |
|                      | `hourlyRate`                                                                                                      | the source's rate for billable rows                                        | source invariant                    | —                                                 |
|                      | one entry per row                                                                                                 | the source rows                                                            | once invariant                      | uncertain send as absent; lost answer as not sent |
| Project created      | `name`                                                                                                            | the source project                                                         | source invariant                    | —                                                 |
|                      | `isPublic`                                                                                                        | true                                                                       | source invariant                    | private project                                   |
| Member rates written | hourly and cost rate per project member                                                                           | a model of Clockify's rate rule                                            | `rates.test.ts`                     | —                                                 |
| Read answer          | `status`, `source`, `entries`, `skipped`, `people`, `projects`, `mapping`                                         | the CSV and the twin's members and projects                                | `outputs.test.ts`                   | skipped rows counted; mapping dropped             |
| Preview answer       | `write`, `writtenEarlier`, `changedSinceImport`, `skipped`, `blockers`, `createProjects`, `rateStreams`, `digest` | the CSV's rows and member-project pairs                                    | `outputs.test.ts`                   | every row as written earlier                      |
| Final check          | `status`, `compared`, `missing`, `refused`, `issues`                                                              | the rows of the import                                                     | totals invariant, `outputs.test.ts` | —                                                 |
|                      | `expected`, `actual` seconds and billable cents                                                                   | the source data, summed in the test                                        | totals invariant, `outputs.test.ts` | a minute more per row; fraction counted twice     |
| Page                 | stage text, lock, mapping, preview counts, blockers, final check sentence                                         | the answers above                                                          | `outputs.test.ts`                   | changed count; found seconds; unlocked mapping    |
| Close answer         | `status`, `migrationId`, `reason`                                                                                 | the read's migration and a checked import                                  | `outputs.test.ts`                   | closed as partial                                 |
