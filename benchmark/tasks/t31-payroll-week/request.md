# Weekly payroll hours

Payroll pays by the week and needs every user's hours for one week in one place.

- View `GET /api/payroll?weekStart=YYYY-MM-DD` (a Monday; the week is 7 UTC days from Monday 00:00 UTC) answers `{ "weekStart": "...", "users": [{ "userId": "...", "hours": 12.5 }] }`.
- It lists every workspace user who has finished entries that start in the week, with the total hours of those entries rounded to 2 decimals, ordered by `userId`.
- Running timers do not count.
