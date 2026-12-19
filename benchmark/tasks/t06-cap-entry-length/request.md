# Cap forgotten timers

People forget to stop their timers and log 20-hour days. When a finished time entry is created that is longer than a maximum, shorten it so it ends exactly the maximum number of hours after its start.

- The maximum is a workspace setting with ID `maxHours` (a number, default `12`).
- Keep the entry's start, description and billable flag. Entries within the maximum stay unchanged.
