# Round up to quarter hours

We bill in 15-minute steps, rounded up per entry. Show the viewer what each of their entries becomes.

- `GET /api/rounded?start=YYYY-MM-DD&end=YYYY-MM-DD` (inclusive, UTC) over the viewer's own finished entries that start in the range, oldest first.
- Answer `{ "entries": [{ "id": "...", "minutes": 31, "roundedMinutes": 45 }], "totalRoundedMinutes": 45 }`. `minutes` is the exact duration in minutes (it may have decimals); `roundedMinutes` rounds it up to the next multiple of 15, so exactly 30 stays 30.
