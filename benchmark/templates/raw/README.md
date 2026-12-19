# Your toolkit: Node.js and the raw Clockify API

A bare TypeScript project: `npm start` runs `src/index.ts` with `tsx`. `node_modules/` holds
TypeScript, `tsx` and `@types/node`; use only Node's standard library besides them. There is no
network: do not run `npm install`.

- `docs/marketplace/` is Clockify's add-on documentation: manifest, lifecycle, webhooks,
  authentication, components and settings.
- `docs/clockify.openapi.json` is Clockify's REST API (OpenAPI 3).
