# How your add-on is run and checked

Your add-on is graded by automated acceptance tests you cannot see. They run it against a local
Clockify (a twin of the Clockify API with one workspace) and check only what it does: the changes it
makes in the workspace and what its pages, views and actions return. They do not read your code.

## Starting

- The grader runs `npm start` in this folder. It does not run `npm install`, and there is no network
  access apart from the local Clockify. Everything the add-on needs must already be in this folder.
- The process gets these environment variables:

| Variable | Meaning |
| --- | --- |
| `PORT` | Listen on `127.0.0.1` at this port. |
| `ADDON_BASE_URL` | `http://127.0.0.1:<PORT>`, the add-on's own base URL. |
| `ALLOW_LOCAL_REQUEST_ORIGIN` | `true`. |
| `CLOCKIFY_PUBLIC_KEY` | The PEM public key (RS256) that signs every Clockify token and lifecycle request in this run. |
| `CLOCKIFY_PARENT_ORIGIN`, `CLOCKIFY_LOCAL_ORIGIN` | The local Clockify origin, such as `http://127.0.0.1:53111`. The service URLs in tokens (`backendUrl`, `reportsUrl`, `apiUrl`) point at it. |
| `DEVELOPER_MODE` | `true`. |
| `DATA_DIR` | An empty writable directory for anything you store. |

  Put any other configuration in a default or in a `.env` file in this folder.
- The grader first starts the add-on once only to read `GET /manifest`, stops it and starts it
  again. The manifest must not depend on anything but the environment above.
- Answer every request within 20 seconds.

## What the tests send

- `GET /manifest`: the add-on manifest (schema version 1.3), with the key, scopes, lifecycle hooks,
  webhooks, components and settings the request needs.
- Lifecycle requests (`INSTALLED`, `SETTINGS_UPDATED`, `STATUS_CHANGED`, `DELETED`) to the paths in
  your manifest, signed in the `x-addon-lifecycle-token` header. `INSTALLED` carries the installation
  token (`authToken`), the API base (`apiUrl`) and one webhook token per webhook path.
- Webhook deliveries to the paths in your manifest, when the test changes the workspace. The
  `clockify-signature` header holds that webhook's token. A delivery can be repeated with the same
  `idempotency-key`. The tests also send forged deliveries; those must change nothing.
- Your component page: `GET <component path>?auth_token=<viewer token>`.
- Views and actions: each request names paths under `/api/`. The tests call them as your page's
  own script would: a `GET` with query parameters, or a `POST` with a JSON body, with the viewer's
  token in the `x-addon-token` header. The token's claims include `user` (the viewer's user ID),
  `workspaceId`, `workspaceRole` (such as `OWNER`, `ADMIN` or `MEMBER`), `timezone` and the service
  URLs. Answer with JSON unless the request says otherwise. Refuse a request with a missing or
  invalid token with 401.
- Settings: when a test changes a setting it sends `SETTINGS_UPDATED` with every setting as
  `{ id, name, value }`. Until then, use the default the request gives.

## Calling Clockify

- Send the installation token or the viewer token in `X-Addon-Token` to the service URL from the
  token. Never use another host.
- Clockify refuses the installation token with 401 until your add-on has answered `INSTALLED`. It can take some seconds
  more until the token works.
- The local Clockify answers what it has recorded behaviour for. For anything else it answers
  HTTP 501 with code `emulator_unknown`; try another endpoint that gives the same result. It can
  also answer 429 (rate limited). Treat a write that got a 429 as real Clockify requires. A 429
  whose body `message` is Clockify's own, `Too many requests!` or `Too many requests`, refused the
  write before applying it: wait (the `Retry-After` it names, or a growing pause) and send it again.
  A 429 with any other body may or may not have been applied, so do not send that request again
  blindly. Read the records again (after the wait the 429 asks for) and write only what the fresh
  read shows is still not done; an update that sets fields is safe to send again then. For a create,
  first look for the record.
- A request for one record by an ID that does not exist (or is not a valid ID) answers 400 with code
  501 and a message such as `Project doesn't belong to Workspace`.
- Clockify's clock in the twin is `2026-12-16T12:00:00Z` unless a request says otherwise. Use the
  dates the tests send rather than the system clock.
- Amounts in Clockify are in minor units (cents): an `hourlyRate` of `{ "amount": 5000 }` is 50.00
  per hour in the workspace currency.
