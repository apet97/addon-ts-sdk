# Team hours board

Show how much time each person has tracked, on a board that many people keep open all day.

- Count every finished time entry of the workspace, also those from before the add-on was installed. A running timer does not count.
- View `GET /api/team-hours` returns `{ "people": [{ "userId": "...", "entries": 3, "seconds": 12600 }] }`, sorted by `userId`, with only the people who have at least one finished entry.
- The board reloads every few seconds on many screens. So the view answers from what the add-on keeps, and makes no request to Clockify.
- A change in Clockify is on the board within a few seconds: a new entry, changed times or a deleted entry. The entries from before the installation are there within 20 seconds of it.
- Clockify can deliver an event twice, late, or after a newer one. The board always shows the entries as Clockify has them now.
