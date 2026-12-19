# Weekly overtime run

HR runs an overtime check each week. It can take a while on big workspaces, so it runs in the background and the result is kept.

- Action `POST /api/overtime/run` with `{ "weekStart": "YYYY-MM-DD" }` (a Monday; the week is 7 UTC days from it) starts the check and answers 200 or 202 at once.
- The check totals each user's finished entries that start in the week and keeps the users above the weekly limit, a workspace setting with ID `weeklyLimitHours` (a number, default `40`).
- View `GET /api/overtime?weekStart=YYYY-MM-DD` answers 404 until a run for that week has finished, then `{ "weekStart": "...", "users": [{ "userId": "...", "hours": 45, "overtimeHours": 5 }] }`, hours rounded to 2 decimals, most overtime first.
