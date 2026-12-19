# Your toolkit: Node.js, the raw Clockify API and a local Clockify

A bare TypeScript project: `npm start` runs `src/index.ts` with `tsx`. `node_modules/` holds
TypeScript, `tsx`, `@types/node` and `@apet97/clockify115-testkit` (a local twin of Clockify, for
testing only). The add-on itself may use only Node's standard library besides TypeScript and `tsx`.
There is no network: do not run `npm install`.

- `docs/marketplace/` is Clockify's add-on documentation: manifest, lifecycle, webhooks,
  authentication, components and settings.
- `docs/clockify.openapi.json` is Clockify's REST API (OpenAPI 3).

## Try the add-on against the local Clockify

`twin/twin.mjs` starts the twin and runs your add-on against it the way `TASK.md` describes: it
runs `npm start` with `PORT`, `CLOCKIFY_PUBLIC_KEY`, `CLOCKIFY_LOCAL_ORIGIN` and the other
variables pointing at the twin, reads `/manifest`, and signs lifecycle requests, webhooks and
viewer tokens with the twin's key.

- `npm run twin` starts both, sends `INSTALLED`, opens the first component, prints the result and
  the add-on's output, and stops. Use it as a smoke check.
- For real checks, write a script that imports `startTwin` (the usage is at the top of
  `twin/twin.mjs`): change the workspace as the owner with `twin.api("POST", "{ws}/tags", {...})`
  (a write delivers the webhooks your manifest subscribes to), call your views and actions with
  `twin.call("/api/...")`, and inspect `twin.emulator.state` (tags, entries, projects, ...) and
  `twin.log`. Call `twin.close()` at the end.
- The twin's clock starts at `2026-12-16T12:00:00Z` and moves with real time; like Clockify, it
  answers 429 beyond 50 requests a second.
- The twin answers only what it has recorded; anything else gets HTTP 501 with code
  `emulator_unknown`. Its API reference is
  `node_modules/@apet97/clockify115-testkit/README.md` ("Test an add-on offline").
