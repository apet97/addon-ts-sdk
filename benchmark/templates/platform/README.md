# Your toolkit: the Clockify add-on platform

`node_modules/` already holds `@apet97/clockify-addon-sdk`, `@apet97/clockify115-sdk`,
`@apet97/clockify115-testkit`, `create-clockify-addon`, TypeScript and `tsx`. There is no network:
do not run `npm install`.

- The skill `.claude/skills/build-clockify-addon/SKILL.md` walks from a request to a tested add-on.
  Its recipes are in `node_modules/create-clockify-addon/skill/references/`.
- Write `addon.spec.json` here, then generate the project into `./addon`:
  `npx create-clockify-addon ./addon --spec ./addon.spec.json`. The generated project resolves its
  packages from this folder's `node_modules/`. `npm start` here runs `npm start` in `./addon`.
- `npm run verify`, `npm run studio` and `npm run ready` in `./addon` test it offline.

The grader's twin signs tokens with its own key and serves Clockify on a loopback origin (see
`TASK.md`). The runtime does not read those variables by itself, so start the add-on like this in
`addon/src/index.ts`:

```ts
import { randomBytes } from "node:crypto";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { addon } from "./generated/addon.js";
import { tokenCodec } from "./generated/codec.js";

const local = process.env.CLOCKIFY_LOCAL_ORIGIN;
await serve(addon, {
  codec: tokenCodec(
    process.env.ADDON_KEY ?? randomBytes(32).toString("base64"),
  ),
  databasePath: process.env.DATA_DIR
    ? `${process.env.DATA_DIR}/addon.sqlite`
    : undefined,
  ...(local && {
    publicKey: process.env.CLOCKIFY_PUBLIC_KEY,
    localEmulatorOrigin: local,
    developer: true,
  }),
});
```
