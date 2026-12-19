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
- an export carries exactly the lines a manager approved and payroll confirmed (the payroll system's copy of each
  line is compared field by field with the stored approved line)
- an approved value never changes silently (after the work settles)
- every confirmed week whose time did not change is exported, once (after the work settles)

[`tests/planted.test.ts`](tests/planted.test.ts) plants three bugs in a copy of `src` and shows that each breaks
one rule. The rules are declared in [`tests/invariants.ts`](tests/invariants.ts) with `defineInvariants` and checked
by `checkInvariants` of `@apet97/clockify-addon-sdk/testing`, which acts as each person and restarts the process.

## Checks

```sh
npm run verify   # types, spec, lint, format and all tests, including PostgreSQL
npm run ready    # the Marketplace readiness audit
npx create-clockify-addon --host --offline --screenshots shots   # install, screenshot and uninstall offline
```
