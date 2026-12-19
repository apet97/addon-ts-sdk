# Bulk-fill missing descriptions

Before invoicing, people want to fill all their blank descriptions at once.

- Action `POST /api/fill-descriptions` with `{ "start": "YYYY-MM-DD", "end": "YYYY-MM-DD", "text": "..." }` (inclusive, UTC) sets the description of each of the viewer's own finished entries that start in the range and have an empty description. Answer `{ "updated": <number of entries changed> }`.
- Clockify rate-limits busy workspaces. The action must still update every matching entry when some requests are answered 429, and must not change entries that already have a description.
