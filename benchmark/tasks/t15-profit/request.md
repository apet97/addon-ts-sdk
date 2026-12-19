# Profit for a period

Owners want to see whether a period made money. Add a view of revenue, cost and profit across all users.

- `GET /api/profit?start=YYYY-MM-DD&end=YYYY-MM-DD` (inclusive, UTC, finished entries that start in the range).
- Revenue = billable hours × each entry's hourly rate. Cost = all hours (billable or not) × each entry's cost rate. A missing rate counts as zero. Profit = revenue − cost.
- Answer `{ "currency": "<workspace default currency>", "revenue": 0, "cost": 0, "profit": 0 }` in major units, each rounded to 2 decimals.
