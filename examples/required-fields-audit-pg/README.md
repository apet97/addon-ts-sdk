# Required fields audit

Lists finished time entries that miss a project, task, tag or description when the workspace requires that field.
[`required-fields-audit`](../required-fields-audit/addon.spec.json) is the same add-on on SQLite.

- The sidebar page shows each person their own entries that miss a field, latest 50 first, and how many entry changes
  the add-on received for them.
- The admin settings page counts the entries of everyone and starts the backfill, which checks the entries that started
  in the last 30 days.
- After that, webhooks keep the list current. Each delivery makes the add-on read the entry as Clockify has it now, so a
  repeated or late delivery does no harm.

## What it does not do

- It does not notice a change of the required fields by itself: Clockify sends no webhook for that. Run the backfill
  again. Until then, the list shows what each entry missed when it was last checked.
- For one minute after a webhook, the webhook's result outranks a backfill, because a list can trail a change. Run the
  backfill a minute after the last edit.
- It does not list a running timer, and it gets no event when a timer stops. Clockify itself refuses to stop a timer that
  misses a required project.
- It does not check required custom fields.
- A change counts once however often Clockify sends it. Clockify's webhooks have no change ID, so two changes within two
  days that leave an entry exactly the same also count once.
- It changes no time entry.

## Tests

[`tests/independent.test.ts`](tests/independent.test.ts) checks this page from outside. Its author wrote it before reading
the handlers. Set `CLOCKIFY_TEST_POSTGRES_URL` to a test database, then run `npm run verify`.
