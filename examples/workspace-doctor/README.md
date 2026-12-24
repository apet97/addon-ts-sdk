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
stays unknown, never zero. Clockify sends 0 where nobody set a rate, so a billable entry with a rate of 0 counts as
billable time without a rate. When the project, the member or the workspace has a rate now, the answer gives that rate
and what the time would come to. An amount is the sum of the exact amounts of its entries, rounded once. The doctor
does not know which rate applies to time without a project, or to time on a task when the workspace has task rates, and
it reads the rates of at most 25 projects. For other
time the answer says that the current rate is not known, gives no amount and does not ask for a new rate. Dates are calendar days in the member's
profile time zone, at most 31 days, the audit window of the behaviour model. When a page of a list comes back empty or
twice, the answer says what was not checked instead of concluding from missing records. The doctor reads at most 2,000
records of a list; an admin beyond the first 2,000 members enters their own email. Clockify can send a short page in
the middle of a list, so the doctor reads on after one and does not report it. When Clockify answers a read with an
error, there is no answer: the request fails and the page keeps the last diagnosis. Only the check for a deactivated
member may fail alone; the answer then says so.

## Read only

The add-on declares only `*_READ` scopes and four read operations: `workspaces.get`, `users.list`,
`timeEntries.listForUser` and `projects.get`. At startup it checks each against the behaviour model of
`@apet97/clockify115-sdk/behavior` and refuses to run if the model does not record it as a read. The latest diagnosis of
each admin is kept in `ctx.storage`, which uninstall deletes.

## Tests

`npm test` runs, offline against the Clockify twin:

- `tests/scenarios.test.ts`: one seeded twin per planted cause (DST shift, rounding rule, rate change, deactivated
  member) and the explanation it must give.
- `tests/rates.test.ts`: the reads as the developer workspace answered them live: a project rate of 0 is no rate,
  and new time falls back to the member's workspace rate. It also checks that an amount is rounded once, and what the
  answer says when the doctor does not know the current rate.
- `tests/invariants.test.ts`: seeded property runs with `checkInvariants` of `@apet97/clockify-addon-sdk/testing`,
  with random planted causes (DST shift, rounding, rate change, deactivated member, another day in the viewer's zone,
  running timer, non-billable time, billable time without a rate), symptoms, periods, rates, rounding settings and
  429 or page faults. The invariants, declared in `tests/invariants.ts`,
  are: it never writes; every explanation cites records it read; it names each planted cause, or says
  what it could not read, and names nothing else; no token reaches a log or an answer; the answer and the page say
  what the doctor read; uninstall leaves no rows.
- `tests/outputs.test.ts`: the same invariants with every cause at once, and in workspaces that differ in one input:
  a member's own rate, reports that do not round, another rounding step, another period.
- `tests/planted.json` lists bugs. `npm run planted` plants each in a copy of the app and fails when no test notices it.
- `tests/independent.test.ts`: the promises of this README as an admin meets them, with expected figures worked out
  by hand.
- `tests/host.test.ts`: `create-clockify-addon --host --offline` installs, screenshots and removes it.

## Output coverage

| Output          | Field                                               | Compared with                                                                                                                           | Where                                          | Planted                                                                                                                  |
| --------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Diagnose answer | `message`                                           | `diagnosis.answer`                                                                                                                      | answer-and-page invariant                      | message cut short                                                                                                        |
|                 | `symptom`, `subject`                                | what was asked; the twin's member                                                                                                       | answer-and-page invariant                      | —                                                                                                                        |
|                 | `window` (`from`, `to`, `timeZone`, `start`, `end`) | the asked days in the member's zone, instants fixed in the test                                                                         | answer-and-page invariant                      | —                                                                                                                        |
|                 | `answer`                                            | the opening, each finding and each gap, in order                                                                                        | answer-and-page invariant                      | —                                                                                                                        |
|                 | `findings[].cause`                                  | the planted causes                                                                                                                      | named-cause invariant                          | zone ignored                                                                                                             |
|                 | `findings[].evidence`                               | records the doctor read, of the member                                                                                                  | cites invariant                                | evidence dropped                                                                                                         |
|                 | `findings[].title`, `explanation`                   | the scenario's pinned words; the rounding step and figures, worked out in the test                                                      | `scenarios.test.ts`, answer-and-page invariant | every step 15 minutes                                                                                                    |
|                 | `evidence[].text`, `kind`                           | the twin's entry, member, setting and project, formatted in the test; runs in USD, EUR or JPY, one entry with seconds within its minute | answer-and-page invariant                      | UTC start; rate without currency; no leading zero; rounding mode; durations truncated to the minute; every amount in EUR |
|                 | `reads[].operation`                                 | the twin's requests                                                                                                                     | cites invariant                                | —                                                                                                                        |
|                 | `reads[].records`                                   | the twin's member list, entries and projects                                                                                            | answer-and-page invariant                      | settings counted twice                                                                                                   |
|                 | `readOnly`                                          | the SDK behaviour model's effect claims                                                                                                 | answer-and-page invariant                      | —                                                                                                                        |
| Clockify writes | none                                                | no request but GET, only `*_READ` scopes                                                                                                | never-writes invariant                         | fixes rates                                                                                                              |
| Doctor page     | heading, causes, evidence, gaps, reads table        | the latest answer                                                                                                                       | answer-and-page invariant                      | record counts left off; period ends a day early                                                                          |

## Input coverage

Every input the app's `src` reads, the values the runs give it, and the planted change that ignores it and must
fail.

| Input                                                                                       | Values varied                                                                                                             | Where                                       | Planted                                                   |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------- |
| Question `member`                                                                           | the member's email; an unknown email (form error)                                                                         | invariants, `invariants.test.ts`            | —                                                         |
| Question `from`, `to`                                                                       | 2 to 10 March, 1 to 12 March                                                                                              | answer-and-page invariant (window, heading) | first day fixed; last day fixed                           |
| Question `symptom`                                                                          | any, wrong amounts, missing entries, rounding, time zone                                                                  | named-cause invariant                       | —                                                         |
| Member `settings.timeZone`                                                                  | America/Los_Angeles; the viewer's zone is the installing user's, one of six by seed                                       | named-cause invariant                       | zone ignored; viewer's zone as UTC                        |
| Member `name`, `email`, workspace membership status                                         | active or INACTIVE                                                                                                        | named-cause and answer invariants           | —                                                         |
| Entry `timeInterval.start`, `end`                                                           | whole hours, 1 h 07 min 40 s, across the DST change, early UTC morning, running                                           | named-cause and answer invariants           | UTC start; durations truncated                            |
| Entry `billable`                                                                            | billable, non-billable                                                                                                    | named-cause invariant                       | every entry billable                                      |
| Entry `hourlyRate`                                                                          | 80.00 or 50.00 in EUR or USD, none, 0 (`independent.test.ts`, `rates.test.ts`)                                            | named-cause and answer invariants           | billable entry without a rate priced; every amount in EUR |
| Entry `description`, `id`, `projectId`                                                      | six descriptions on one project                                                                                           | answer invariant                            | —                                                         |
| Project `hourlyRate`, member rate (`memberships[].hourlyRate`)                              | project 80.00 without a member rate; project 60.00 with the member at 80.00                                               | named-cause and answer invariants           | project rate read where the member has one                |
| Project `hourlyRate` 0, workspace member rate (`workspaces.get` `memberships[].hourlyRate`) | project 0 (Clockify's "no rate") with the member's workspace rate 12.00 or 15.00 USD, as the developer workspace answered | `rates.test.ts`                             | —                                                         |
| Setting `round` mode and minutes                                                            | nearest 15; up 15 or up 10 when rounding is planted                                                                       | named-cause and answer invariants (figures) | rounding mode shown; every step 15 minutes                |
| Setting `timeRoundingInReports`                                                             | true, false                                                                                                               | answer invariant                            | always true                                               |
| Workspace currency                                                                          | EUR, USD                                                                                                                  | answer invariant                            | every amount in EUR                                       |
