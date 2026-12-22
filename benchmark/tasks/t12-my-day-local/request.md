# My day in my time zone

People in New York complain that their daily totals include work from the evening before. Add a view of the viewer's own time for one calendar day in the viewer's own time zone (the one in their Clockify profile).

- `GET /api/my-day?date=YYYY-MM-DD` counts the viewer's finished entries whose start falls on that date in the viewer's time zone.
- Answer `{ "date": "YYYY-MM-DD", "seconds": <total>, "entries": <count> }`.
