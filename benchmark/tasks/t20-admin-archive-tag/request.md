# Admins archive tags

Only admins may clean up tags. Add an action that archives a tag by name.

- `POST /api/archive-tag` with `{ "name": "<tag name>" }` archives the tag with exactly that name and answers `{ "archived": true, "tagId": "..." }`.
- Only viewers whose workspace role is `OWNER` or `ADMIN` may use it. Anyone else gets 403 and nothing changes. An unknown tag name gets 404.
