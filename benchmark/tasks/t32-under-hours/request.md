# Who is under hours

Team leads check each Monday who logged too little in the week before.

- View `GET /api/under-hours?weekStart=YYYY-MM-DD` (a Monday; the week is 7 UTC days from Monday 00:00 UTC) answers `{ "weekStart": "...", "minimumHours": 30, "users": [{ "userId": "...", "hours": 28.5, "missingHours": 1.5 }] }`.
- It totals each workspace user's finished entries that start in the week and lists the users below the minimum, a workspace setting with ID `minimumHours` (a number, default `30`). A user with nothing logged in the week has 0 hours.
- Hours are rounded to 2 decimals, most missing first.
