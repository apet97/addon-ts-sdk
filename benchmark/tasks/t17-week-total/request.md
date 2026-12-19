# This week's hours, my way

People want their weekly total the way they see the week in Clockify: in their own time zone and starting on the day set in their Clockify profile (week start).

- `GET /api/week-total?date=YYYY-MM-DD` takes the week that contains this date, starting on the viewer's week-start day, with days in the viewer's time zone.
- Count the viewer's own finished entries that start in that week. Answer `{ "weekStart": "YYYY-MM-DD", "hours": 7.5 }`, where `weekStart` is the first day of the week and hours are rounded to 2 decimals.
