# Required fields audit

Lists finished time entries that miss a field the workspace requires: project, task, tag or description. Clockify checks
these fields when an entry is saved, so entries from before the requirement can miss them.

- **Sidebar**: the required fields, the number of changes received for the viewer, and the viewer's own latest 50 entries
  that miss a field, with the start in UTC. Every member can open it.
- **Settings page**: the number of these entries for each user, and the Backfill button. Only workspace admins can open it.
- **Backfill**: checks the entries of every user that started in the last 30 days, and removes entries from the list that
  Clockify no longer has.
- **Webhooks**: created, stopped, edited, split, deleted and restored entries update the list. The add-on reads the entry
  again, so a repeated or late delivery of a new or edited entry does not bring back an older state.

## What it does not do

- It does not list a running timer. Clockify does not let a timer stop before the required fields are set.
- It does not check required custom fields.
- When an entry is split, Clockify names its first part. The second part shows after its next change or the next backfill.
- When the workspace requires another field, entries that were checked before show it only after the next backfill. When
  the workspace no longer requires a field, it leaves the list at once.
- An entry older than 30 days is checked only when it changes.
- The number of changes is approximate: Clockify's deliveries have no event ID. A delivery equal to the last one of the
  same entry counts as a repeat, and a change that arrives while the same kind of change to that entry is handled may
  not be counted.
