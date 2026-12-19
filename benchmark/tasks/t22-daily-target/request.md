# Daily target tracker

Show people how far they are from their daily hours target.

- The target is a workspace setting with ID `dailyTargetHours` (a number, default `8`).
- `GET /api/target?date=YYYY-MM-DD` covers the viewer's own finished entries that start on that UTC date. Answer `{ "targetHours": 8, "loggedHours": 6.5, "remainingHours": 1.5 }`, hours rounded to 2 decimals, remaining never below 0.
