# Project budget burn

Project managers set a money budget per project and want to see how much is used. Add a view.

- `GET /api/budget?projectId=<id>&budget=<amount in major units>` covers all finished billable entries of that project, of all users and all dates.
- Spent = sum of billable hours × each entry's hourly rate. Answer `{ "currency": "<workspace default currency>", "spent": 0, "remaining": 0, "percentUsed": 0, "overBudget": false }`: spent and remaining (budget − spent, never below 0) rounded to 2 decimals, percentUsed = spent / budget × 100 rounded to 1 decimal.
- Answer 404 for a project that does not exist.
