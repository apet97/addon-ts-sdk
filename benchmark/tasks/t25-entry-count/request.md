# Count entries on a busy workspace

Admins want the number of time entries in a period, across all users, on workspaces with thousands of entries.

- `GET /api/entry-count?start=YYYY-MM-DD&end=YYYY-MM-DD` (inclusive, UTC) answers `{ "count": <finished entries of all users that start in the range> }`.
- Read every page of results. Clockify can answer 429 under load; the count must still be exact.
