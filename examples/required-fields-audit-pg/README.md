# Required fields audit

Lists finished time entries that miss a project, task, tag or description when the workspace requires that field.
[`required-fields-audit`](../required-fields-audit/addon.spec.json) is the same add-on on SQLite.
Change the spec, the handlers, `src/lib`, `tests/invariants.ts` and `tests/routes.test.ts` there: `npm run docs:agents`
in the root of the repository copies them to this folder.

- The sidebar page shows each person their own entries that miss a field, latest 50 first, and how many entry changes
  the add-on received for them.
- The admin settings page counts the entries of everyone, names the time of the last backfill that finished and starts the backfill, which checks the entries that started
  in the last 30 days and removes entries that Clockify no longer has.
- After that, webhooks for created, edited, deleted and restored entries update the list. For each delivery, the add-on
  reads the entry as Clockify has it now, so a repeated or late delivery does not bring back an older state. When Clockify
  still returns an entry that a delivery calls deleted, a person restored it, and the add-on lists the entry as it is now.

## What it does not do

- It does not notice by itself that the workspace requires another field: Clockify sends no webhook for that. Run the
  backfill again. A field that the workspace no longer requires leaves the list at once.
- It does not notice by itself that a project, task or tag was deleted: Clockify takes it out of the entries and sends no
  webhook for them. Run the backfill again. An entry that started more than 30 days ago stays off the list.
- For one minute after a webhook, the webhook's result outranks a backfill, because a list can trail a change. Run the
  backfill a minute after the last edit.
- It does not list a running timer. Clockify itself refuses to stop a timer that misses a required project.
- It does not check required custom fields.
- When Clockify does not return a new, edited or restored entry yet, the add-on uses the delivery for an entry that it
  does not know, and keeps what it has for an entry that it knows. So a restored entry can stay off the list. The next
  change of the entry or a backfill corrects this.
- When Clockify still returns an entry right after its deletion, the entry stays on the list until an admin starts the
  next backfill. When the entry started more than 30 days ago, a backfill does not check it, and it stays.
- When entries are deleted while a backfill reads the lists, the backfill can miss an entry that it did not know before.
  Run it again.
- An entry older than 30 days is checked only when it changes.
- The number of changes is approximate: Clockify's deliveries have no event ID. A delivery equal to the last one of the
  same entry counts as a repeat, and a change that arrives while the same kind of change to that entry is handled may
  not be counted.
- It changes no time entry.

## Tests

[`tests/independent.test.ts`](tests/independent.test.ts) checks this page from outside. Set `CLOCKIFY_TEST_POSTGRES_URL` to a test database, then run `npm run verify`.
