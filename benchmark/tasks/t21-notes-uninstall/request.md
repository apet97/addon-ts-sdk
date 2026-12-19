# Workspace notes that leave with the add-on

A simple shared notepad for the workspace. Our privacy policy says that uninstalling the add-on deletes everything it stored.

- `POST /api/notes` with `{ "text": "..." }` saves a note and answers 201 with `{ "id": "...", "text": "..." }`. Empty text gets 400.
- `GET /api/notes` answers `{ "notes": [{ "id": "...", "text": "..." }] }`, oldest first, for this workspace.
- After the add-on is uninstalled and installed again, the list is empty.
