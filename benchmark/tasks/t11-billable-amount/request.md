# Billable amount in the workspace currency

Finance wants to know how much we can invoice for a period. Add a view with the billable amount of all users for a date range.

- `GET /api/billable-amount?start=YYYY-MM-DD&end=YYYY-MM-DD` (inclusive, UTC, entries that start in the range).
- Amount = sum over billable finished entries of hours × the entry's hourly rate. Non-billable entries and entries without a rate add nothing.
- Answer `{ "currency": "<workspace default currency code>", "amount": 123.45 }` in major units, rounded to 2 decimals.
