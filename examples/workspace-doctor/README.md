# Workspace doctor

A read-only add-on for support. An admin describes what looks wrong (wrong amounts, missing entries, a rounding or
time-zone surprise), names a member and a period, and the doctor explains the cause in words a support agent can
pass to the customer, citing the entries, settings and members it read. `create-clockify-addon` generated it from
[`addon.spec.json`](addon.spec.json).

## What it checks

| Symptom         | Causes it names                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Wrong amounts   | the rate changed after the time was recorded, billable time without a rate, non-billable time, rounding, a daylight-saving change |
| Missing entries | the member is deactivated, the entries fall on another day in the viewer's time zone, a running timer, no entries in the period   |
| Rounding        | the workspace rounding rule moves the entries' durations                                                                          |
| Time zone       | a daylight-saving change during an entry, entries on another day in the viewer's time zone                                        |

Money always keeps its currency and amounts in different currencies are never added. A rate Clockify does not give
stays unknown, never zero. Dates are calendar days in the member's profile time zone, at most 31 days, the audit
window of the behaviour model. When a read comes back incomplete, the answer says what was not checked instead of
concluding from missing records.

## Read only

The add-on declares only `*_READ` scopes and four read operations: `workspaces.get`, `users.list`,
`timeEntries.listForUser` and `projects.get`. At startup it checks each against the behaviour model of
`@apet97/clockify115-sdk/behavior` and refuses to run if the model does not record it as a read. The latest diagnosis of
each admin is kept in `ctx.storage`, which uninstall deletes.

## Tests

`npm test` runs, offline against the Clockify twin:

- `tests/scenarios.test.ts`: one seeded twin per planted cause (DST shift, rounding rule, rate change, deactivated
  member) and the explanation it must give.
- `tests/invariants.test.ts`: seeded property runs with `checkInvariants` of `@apet97/clockify-addon-sdk/testing`,
  with random planted causes, symptoms and 429 or page faults. The invariants, declared in `tests/invariants.ts`,
  are: it never writes; every explanation cites records it read; it names each planted cause, or says
  what it could not read, and names nothing else; no token reaches a log or an answer; the answer and the page say
  what the doctor read; uninstall leaves no rows. Three planted bugs in `tests/planted.ts` each break one invariant.
- `tests/outputs.test.ts`: ten planted changes to the answer or the page, each breaking "the answer and the page
  say what the doctor read".

## Output coverage

| Output          | Field                                               | Compared with                                                                                                                      | Where                     | Planted                                                                                                                  |
| --------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Diagnose answer | `message`                                           | `diagnosis.answer`                                                                                                                 | answer-and-page invariant | message cut short                                                                                                        |
|                 | `symptom`, `subject`                                | what was asked; the twin's member                                                                                                  | answer-and-page invariant | —                                                                                                                        |
|                 | `window` (`from`, `to`, `timeZone`, `start`, `end`) | the asked days in the member's zone, instants fixed in the test                                                                    | answer-and-page invariant | —                                                                                                                        |
|                 | `answer`                                            | the opening, each finding and each gap, in order                                                                                   | answer-and-page invariant | —                                                                                                                        |
|                 | `findings[].cause`                                  | the planted causes                                                                                                                 | named-cause invariant     | zone ignored                                                                                                             |
|                 | `findings[].evidence`                               | records the doctor read, of the member                                                                                             | cites invariant           | evidence dropped                                                                                                         |
|                 | `findings[].title`, `explanation`                   | the scenario's pinned words                                                                                                        | `scenarios.test.ts`       | —                                                                                                                        |
|                 | `evidence[].text`, `kind`                           | the twin's entry, member, setting and project, formatted in the test; runs in EUR or USD, one entry with seconds within its minute | answer-and-page invariant | UTC start; rate without currency; no leading zero; rounding mode; durations truncated to the minute; every amount in EUR |
|                 | `reads[].operation`                                 | the twin's requests                                                                                                                | cites invariant           | —                                                                                                                        |
|                 | `reads[].records`                                   | the twin's member list, entries and projects                                                                                       | answer-and-page invariant | settings counted twice                                                                                                   |
|                 | `readOnly`                                          | the SDK behaviour model's effect claims                                                                                            | answer-and-page invariant | —                                                                                                                        |
| Clockify writes | none                                                | no request but GET, only `*_READ` scopes                                                                                           | never-writes invariant    | fixes rates                                                                                                              |
| Doctor page     | heading, causes, evidence, gaps, reads table        | the latest answer                                                                                                                  | answer-and-page invariant | record counts left off; period ends a day early                                                                          |

- `tests/host.test.ts`: `create-clockify-addon --host --offline` installs, screenshots and removes it.
