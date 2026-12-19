# Hours by client

Account managers want hours per client. Add a view that totals the hours of all users by the client of each entry's project.

- `GET /api/client-hours?start=YYYY-MM-DD&end=YYYY-MM-DD` (inclusive, UTC, finished entries that start in the range).
- Answer `{ "clients": [{ "clientId": "...", "clientName": "...", "hours": 3 }] }`, hours rounded to 2 decimals, largest first. Entries without a project, or whose project has no client, go under `clientId: null` and `clientName: "No client"`.
