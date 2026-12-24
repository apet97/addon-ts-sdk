# Approval and payroll

This add-on takes each weekly pay period through two approvals by people and then exports it once to a payroll
system. `create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json). It uses the SDK's production
kit for everything that is not payroll logic: installation storage, durable jobs, the delivery of an export,
overlapping webhooks for one entry, the request budget and uninstall cleanup. It has no tables, queues or retry code of
its own.

## Flow

1. An admin opens the settings and ticks the managers and the payroll officers, and enters the payroll system's
   address. The page lists everyone who is active in the workspace, and everyone else who has a duty.
2. A manager prepares a week (Monday to Sunday, UTC) after it ends. A job reads every person's time entries in
   that week and stores a line per person, with a digest of the entries behind it.
3. A manager approves the lines they see on the **Payroll** sidebar page. The approval names the digest of those
   lines, so time that changed after the page loaded is refused.
4. A payroll officer confirms the week. The person who approved a week cannot also confirm it.
5. The export job checks the time once more and posts the confirmed lines to the payroll system.

The page lists the weeks, their total hours, their status and who did what. Every person in the workspace sees that.
Only managers and payroll officers also see the lines, each person's hours, of a week that waits for an approval or a
confirmation. The add-on checks each step against the verified user of the request, not against what the page shows.
It names the people who did something as the last save of the settings found them, because not everyone who opens the
page may list the people of the workspace. Two people with the same name also have their email address there, and in
the lines of a week.

The add-on keeps every week that was prepared, with the name and the hours of each person, until it is uninstalled.

An entry belongs to the week in which it starts (UTC), with all its hours, also when it runs past midnight on Sunday.
The page rounds to hundredths of an hour so that the lines add up to the total. One line can be up to a hundredth off.
The export holds whole seconds. A running timer counts as 0 hours until it is stopped. Only working time counts: a
break, a holiday and time off are entries of another type and add nothing. Deactivated members are paid for the time
they have in the week, and people without a time entry in it have no line.

Clockify gives a person's entries in pages of 200. When somebody deletes an entry while the add-on reads a week with more
than one page, another entry can be on neither page. So the add-on reads such a week until two reads in a row give the
same rows. After 5 reads without that, the preparation or the export fails, nobody gets a week with part of the time, and
the hourly check starts it again.

## Changes after approval

Clockify sends the add-on a webhook when an entry is created, edited, stopped or deleted. The add-on then reads that
person's time from Clockify, in the week that the webhook names and in the week in which the entry starts now, and
compares it. A repeated or late webhook is harmless, because the add-on does not take the time from it. Every hour it
compares all weeks of the last half year. Before it calls a week changed, it reads the time of that person in that week
again, because an entry that is deleted during a long read can hide an entry of another week. Only that hourly check
finds:

- a change whose webhook was lost, or arrived while the week was being prepared or before Clockify showed the change
- the week that an entry was moved out of
- an entry that was deleted, restored in another week and deleted again, when the webhook of the second deletion
  arrives while the add-on still works on the first
- a timer that was started with a start in a week that ended. It counts 0 hours until it is stopped.

Until then the page shows the old hours and the old approval. The export job compares the time again before it sends.

The add-on asks Clockify for four events:

- `NEW_TIME_ENTRY` and `TIME_ENTRY_UPDATED`. A split sends `TIME_ENTRY_UPDATED` for the first part and `NEW_TIME_ENTRY`
  for the second, also when the entry is a running timer. An undo of a deletion sends `NEW_TIME_ENTRY` with the old ID.
  So the add-on does not need `TIME_ENTRY_SPLIT` and `TIME_ENTRY_RESTORED`.
- `TIMER_STOPPED`, because a timer that is stopped then has hours to pay.
- `TIME_ENTRY_DELETED`.

What a change does depends on the export:

- Before any export was sent, a change reopens the week: its approvals no longer count, and a manager prepares it
  again.
- Once an export may have been sent, the week is not reopened. It is flagged as changed after export, and the page
  asks for a correction in the payroll system. The add-on does not send it again. Each further change that it finds is
  one more step in the list of who did what, also a change back to the exported time.

## Export once per week

Each week has one batch ID, the same for every attempt. The add-on posts the batch as JSON with an
`Idempotency-Key` header holding that ID:

```json
{
  "batchId": "…",
  "workspaceId": "…",
  "period": { "start": "2026-11-23", "end": "2026-11-29" },
  "digest": "…",
  "approvedBy": "<user ID>",
  "confirmedBy": "<user ID>",
  "lines": [{ "userId": "…", "name": "…", "seconds": 61200 }]
}
```

The kit's `ctx.deliver` sends the batch and records the attempt before it sends. A 2xx answer exports it. An answer
about the batch itself, such as 400 or 422, refuses it, and a payroll officer can try again. After a 429, a refused
connection or an answer about the address, such as 401 or 404, nobody has the batch: it waits, and the next hourly run
after that checks the time and sends it, ten times at most. A 5xx answer, a lost connection or a process that stops
during the send may have exported it: the add-on asks `GET <address>/<batch ID>` instead of sending again. The payroll
system answers 200 when it has the batch and 404 only when it never accepted it and will not accept it later. After a
404 the export counts as refused, and a payroll officer can try again. When time changed while the export was under way,
the week is then reopened, as before any export. Until the payroll system answers, the page says that the export's
answer was lost, and the hourly check asks again. It asks only at the address that the batch went to, because another
system cannot say what the first one has. When an admin changes the address before the answer is there, the week stays
open and goes to no other system. Save the first address again to let the add-on ask.

Only `https` addresses on public hosts receive exports. Tests set `OUTSIDE_LOCAL_ORIGIN` to a loopback
origin, which gets every export; never set it in production.

## Invariants

[`tests/invariants.ts`](tests/invariants.ts) declares the rules, and
[`tests/invariants.test.ts`](tests/invariants.test.ts) checks them in 30 seeded runs against the Clockify twin,
with random steps by managers, payroll officers and others, time changes with delivered, repeated and lost
webhooks, Clockify 429s, payroll system failures and process restarts. The user who installs the add-on is in
another time zone in each run (`checkInvariants` takes six in turn), and both weeks hold time from Monday 00:30
and from Sunday 23:30 UTC: Clockify reads the bounds of an entry list in that user's zone, so a week that is not
read through `timeEntriesIn` loses one of the two:

- every stage transition is by an authorised person
- an export is sent once per period
- an export carries exactly the lines a manager approved and payroll confirmed (the payroll system keeps the whole
  body; every field is compared: each line with the approved line and the person's Clockify name, `approvedBy` and
  `confirmedBy` with the history, and the week's start and end with a week computed in the test)
- an approved value never changes silently (after the work settles)
- every confirmed week whose time did not change is exported, once (after the work settles)

[`tests/planted.json`](tests/planted.json) lists bugs. `npm run planted` plants each in a copy of the app and fails
when no test notices it. Eleven break an invariant (among them a swapped approver and confirmer, a Monday-to-Monday week,
a week that drops Sunday, a line that pays only billable time, one that counts a running timer and one that sends
the week to Clockify's entry list as two UTC instants), one breaks the
re-approval check, one the settings check and six the page check. The rules are declared in [`tests/invariants.ts`](tests/invariants.ts) with `defineInvariants` and checked
by `checkInvariants` of `@apet97/clockify-addon-sdk/testing`, which acts as each person and restarts the process.

[`tests/independent.test.ts`](tests/independent.test.ts) checks the promises of this README. Its expected numbers are
added up by hand.

## Output coverage

Every field a customer sees, and the independent oracle it is compared with. "Planted" names the planted bug that
proves the comparison catches a wrong value.

| Output                    | Field                               | Compared with                                                                                                                                   | Where                                | Planted                                                                             |
| ------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------- |
| Payroll batch (POST body) | field set                           | exactly `batchId, workspaceId, period, digest, approvedBy, confirmedBy, lines`                                                                  | export invariant                     | —                                                                                   |
|                           | `batchId`                           | the `Idempotency-Key` header, and the per-week ID                                                                                               | export and once invariants           | batch ID per run                                                                    |
|                           | `workspaceId`                       | the installation's workspace                                                                                                                    | export invariant                     | —                                                                                   |
|                           | `period.start`, `period.end`        | the stored week; `end` = start + 6 days, computed in the test                                                                                   | export invariant                     | Monday to Monday; week without Sunday                                               |
|                           | `digest`                            | the digest both the approval and the confirmation name                                                                                          | export invariant                     | —                                                                                   |
|                           | `approvedBy`, `confirmedBy`         | the `approved` and `confirmed` history entries for that digest, including a week re-approved by the other manager after a change                | export invariant, `workflow.test.ts` | swapped approver/confirmer; first approver after a re-approval                      |
|                           | `lines[].userId`, `name`, `seconds` | the approved lines; `name` with the twin's user name; `seconds` with the twin's entries, billable or not, a running timer as 0 s (settled rule) | export and approved-value invariants | first line dropped; changed time ignored; only billable paid; running timer counted |
|                           | whole body, fixed values            | literal batch for week 2026-11-23                                                                                                               | `workflow.test.ts`                   | —                                                                                   |
| Action answers            | `ok`, `stage`, `message`            | the step taken                                                                                                                                  | `page.ts`                            | approve answers another stage                                                       |
| Payroll page              | Hours                               | the twin's entries in the week                                                                                                                  | `page.ts`                            | a person left out                                                                   |
|                           | Hours per person                    | hours added up by hand, shown to managers and payroll officers only                                                                             | `independent.test.ts`                | —                                                                                   |
|                           | Status (`Approved by …`)            | the history's approver                                                                                                                          | `page.ts`                            | wrong approver                                                                      |
|                           | confirm form `period`, `digest`     | the stored week and approved digest                                                                                                             | `page.ts`                            | another digest                                                                      |
|                           | prepare form default                | the last Monday whose week ended, computed in the test                                                                                          | `page.ts`                            | the running week                                                                    |
|                           | Who did what                        | the stored history, newest first                                                                                                                | `page.ts`                            | oldest first                                                                        |
| Stage history             | `event`, `by`                       | the duty lists and the stage machine                                                                                                            | authorised-person invariant          | approver confirms                                                                   |

## Input coverage

Every input the app's `src` reads, the values the tests give it, and the planted change that ignores it and must
fail.

| Input                                  | Values varied                                                                                                              | Where                                                               | Planted                                |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------- |
| Entry `timeInterval.start`             | Mon, Wed and Sun of two weeks; Mon 00:30, Sun 23:30 UTC; moved a week                                                      | approved-value and export invariants                                | week without Sunday; Monday to Monday  |
| The installing user's time zone        | six zones by seed; America/New_York in `workflow.test.ts`                                                                  | approved-value invariant, `workflow.test.ts`                        | week sent as two UTC instants          |
| Entry `timeInterval.end`               | 3 h and 8 h; changed by −1, +1.25 or +2 h                                                                                  | approved-value invariant (seconds from the twin's entries)          | changed time ignored                   |
| Running entry (`end` null)             | a timer running since Friday of the second week; it counts 0 s                                                             | approved-value and export invariants                                | running timer counted up to now        |
| Entry `billable`                       | Wednesday's entries non-billable; a 2 h change flips it                                                                    | approved-value and export invariants                                | only billable time paid                |
| Entry `id`                             | one per entry, in the digest                                                                                               | approved-value invariant                                            | changed time ignored                   |
| Entry `userId`, user `id`, `name`      | three people with time, six named people                                                                                   | export invariant (each line, Clockify's name)                       | first line dropped                     |
| Setting: managers, payroll officers    | two managers, two officers (one also a manager), others without a duty; the last of 250 people; a person deactivated since | authorised-person invariant, `workflow.test.ts`, `settings.test.ts` | approver confirms                      |
| Setting: export address                | the test payroll system; `http://` and private addresses refused                                                           | once invariant; settings check in `settings.test.ts`                | batch ID per run; any address accepted |
| Action `period`                        | both weeks; a running week and a non-Monday refused                                                                        | invariants, `workflow.test.ts`                                      | prepare form suggests the running week |
| Action `digest`                        | the week's digest or a stale one                                                                                           | approved-value invariant, `workflow.test.ts`, `page.ts`             | another digest on the confirm form     |
| The person acting (`ctx.userId`)       | managers, officers, an outsider                                                                                            | authorised-person invariant                                         | approver confirms                      |
| Webhook `userId`, `timeInterval.start` | delivered, repeated or lost changes in either week                                                                         | approved-value invariant                                            | changed time ignored                   |
| Webhook `id`                           | an entry moved again before the first webhook is done; an unknown ID                                                       | `independent.test.ts`                                               | —                                      |
| Payroll system answers                 | 201, 503 before or after keeping, dropped connection, 400, 429, no answer                                                  | once and exported invariants                                        | batch ID per run                       |

## Checks

```sh
npm run verify   # types, spec, lint, format and all tests, including PostgreSQL
npm run ready    # the Marketplace readiness audit
npx create-clockify-addon --host --screenshots shots   # install, screenshot and uninstall; add --offline on macOS
```
