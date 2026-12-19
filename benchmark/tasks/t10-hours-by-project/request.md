# Hours by project

Managers want a quick view of where the time went. Add a view that totals the hours of all users per project for a date range.

- `GET /api/hours-by-project?start=YYYY-MM-DD&end=YYYY-MM-DD`. Both dates are inclusive, in UTC. Count each finished entry that starts within the range.
- Answer `{ "projects": [{ "projectId": "...", "projectName": "...", "hours": 2.5 }] }`, with hours rounded to 2 decimals, sorted by hours (largest first), then by name. Entries without a project are grouped under `projectId: null` and `projectName: "No project"`.
