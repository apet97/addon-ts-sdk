# Count entries per person

Show how many time entries each person has created since the add-on was installed.

- Count each created time entry once per user, even when Clockify delivers the same event again (same `idempotency-key`). A deleted time entry lowers its user's count by one.
- View `GET /api/entry-counts` returns `{ "counts": { "<userId>": <number> } }`, listing only users with a count above zero.
