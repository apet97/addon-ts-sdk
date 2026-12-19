# Team utilization

Team leads compare each person's logged hours with their capacity. Add a view for a date range.

- `GET /api/utilization?start=YYYY-MM-DD&end=YYYY-MM-DD&capacityHours=<number>` (inclusive, UTC, finished entries that start in the range).
- Answer `{ "users": [{ "userId": "...", "name": "...", "hours": 12.5, "utilization": 31.3 }] }` with every active user of the workspace, including those with no time, sorted by name. `hours` is rounded to 2 decimals and `utilization` = hours / capacityHours × 100, rounded to 1 decimal.
