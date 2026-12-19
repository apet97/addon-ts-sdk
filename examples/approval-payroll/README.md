# Approval and payroll

This add-on takes each weekly pay period through two approvals by people and then exports it once to a payroll
system. `create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json). It uses the SDK's production
kit for everything that is not payroll logic: installation storage, durable jobs and their row ledger, webhook
deduplication, the request budget and uninstall cleanup. It has no tables, queues or retry code of its own.

## Flow

1. An admin opens the settings and ticks the managers and the payroll officers, and enters the payroll system's
   address.
2. A manager prepares a week (Monday to Sunday, UTC) after it ends. A job reads every person's time entries in
   that week and stores a line per person, with a digest of the entries behind it.
3. A manager approves the lines they see on the **Payroll** sidebar page. The approval names the digest of those
   lines, so time that changed after the page loaded is refused.
4. A payroll officer confirms the week. The person who approved a week cannot also confirm it.
5. The export job checks the time once more and posts the confirmed lines to the payroll system.

The page lists the weeks, their status and who did what. Every person in the workspace sees the page; the add-on
checks each step against the verified user of the request, not against what the page shows.

## Changes after approval

The add-on compares a week with Clockify after each time-entry webhook for a person in it, and every hour for all
weeks of the last half year, which also catches lost deliveries and entries moved between weeks.

- Before any export was sent, a change reopens the week: its approvals no longer count, and a manager prepares it
  again.
- Once an export may have been sent, the week is not reopened. It is flagged as changed after export, and the page
  asks for a correction in the payroll system. The add-on does not send it again.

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

A 2xx answer exports it. A 3xx or 4xx answer, or a refused connection, refuses it, and a payroll officer can try
again. A 5xx answer, a lost connection or a process that stops during the send may have exported it: the job's
row ledger records the attempt before sending, and the next run asks `GET <address>/<batch ID>` instead of
sending again. The payroll system answers 200 when it has the batch and 404 only when it never accepted it and
will not accept it later. Until it answers, the week shows the export as uncertain and the hourly check asks
again.

Only `https` addresses on public hosts receive exports. Tests set `APPROVAL_PAYROLL_LOCAL_ORIGIN` to a loopback
test destination; never set it in production.

## Invariants

[`tests/invariants.ts`](tests/invariants.ts) declares the rules, and
[`tests/invariants.test.ts`](tests/invariants.test.ts) checks them in 12 seeded runs against the Clockify twin,
with random steps by managers, payroll officers and others, time changes with delivered, repeated and lost
webhooks, Clockify 429s, payroll system failures and process restarts:

- every stage transition is by an authorised person
- an export is sent once per period
- an export carries exactly the lines a manager approved and payroll confirmed (the payroll system keeps the whole
  body; every field is compared: each line with the approved line and the person's Clockify name, `approvedBy` and
  `confirmedBy` with the history, and the week's start and end with a week computed in the test)
- an approved value never changes silently (after the work settles)
- every confirmed week whose time did not change is exported, once (after the work settles)

[`tests/planted.test.ts`](tests/planted.test.ts) plants bugs in a copy of `src` and shows that each breaks one rule
or the page check: seven break an invariant (among them a swapped approver and confirmer, a Monday-to-Monday week
and a week that drops Sunday) and six break the page check. The rules are declared in [`tests/invariants.ts`](tests/invariants.ts) with `defineInvariants` and checked
by `checkInvariants` of `@apet97/clockify-addon-sdk/testing`, which acts as each person and restarts the process.

## Output coverage

Every field a customer sees, and the independent oracle it is compared with. "Planted" names the planted bug that
proves the comparison catches a wrong value.

| Output                    | Field                               | Compared with                                                                                                                    | Where                                | Planted                                                        |
| ------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------- |
| Payroll batch (POST body) | field set                           | exactly `batchId, workspaceId, period, digest, approvedBy, confirmedBy, lines`                                                   | export invariant                     | —                                                              |
|                           | `batchId`                           | the `Idempotency-Key` header, and the per-week ID                                                                                | export and once invariants           | 5xx as refusal                                                 |
|                           | `workspaceId`                       | the installation's workspace                                                                                                     | export invariant                     | —                                                              |
|                           | `period.start`, `period.end`        | the stored week; `end` = start + 6 days, computed in the test                                                                    | export invariant                     | Monday to Monday; week without Sunday                          |
|                           | `digest`                            | the digest both the approval and the confirmation name                                                                           | export invariant                     | —                                                              |
|                           | `approvedBy`, `confirmedBy`         | the `approved` and `confirmed` history entries for that digest, including a week re-approved by the other manager after a change | export invariant, `workflow.test.ts` | swapped approver/confirmer; first approver after a re-approval |
|                           | `lines[].userId`, `name`, `seconds` | the approved lines; `name` with the twin's user name; `seconds` with the twin's entries (settled rule)                           | export and approved-value invariants | first line dropped; changed time ignored                       |
|                           | whole body, fixed values            | literal batch for week 2026-11-23                                                                                                | `workflow.test.ts`                   | —                                                              |
| Action answers            | `ok`, `stage`, `message`            | the step taken                                                                                                                   | `page.ts`                            | approve answers another stage                                  |
| Payroll page              | Hours                               | the twin's entries in the week                                                                                                   | `page.ts`                            | a person left out                                              |
|                           | Status (`Approved by …`)            | the history's approver                                                                                                           | `page.ts`                            | wrong approver                                                 |
|                           | confirm form `period`, `digest`     | the stored week and approved digest                                                                                              | `page.ts`                            | another digest                                                 |
|                           | prepare form default                | the last Monday whose week ended, computed in the test                                                                           | `page.ts`                            | the running week                                               |
|                           | Who did what                        | the stored history, newest first                                                                                                 | `page.ts`                            | oldest first                                                   |
| Stage history             | `event`, `by`                       | the duty lists and the stage machine                                                                                             | authorised-person invariant          | approver confirms                                              |

## Checks

```sh
npm run verify   # types, spec, lint, format and all tests, including PostgreSQL
npm run ready    # the Marketplace readiness audit
npx create-clockify-addon --host --offline --screenshots shots   # install, screenshot and uninstall offline
```
