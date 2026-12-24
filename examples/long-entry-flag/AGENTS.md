# Clockify add-on

The add-on is done only when npm run verify passes, also when it already does what was asked. After each change, run npm run format, then npm run verify. It stops at the first check that fails: repair that one, and run both again. If it still fails when you stop, say so first.

Use the build-clockify-addon skill in .claude/skills/build-clockify-addon/SKILL.md (copy in .agents/skills). Its recipes are in node_modules/create-clockify-addon/skill/references.

## Change the add-on

1. Edit addon.spec.json.
2. Run npm run regenerate.
3. Write the new files in src/handlers. Keep shared code in src/lib.

An entry with "by": "open" in addon.spec.json is a question that nobody has answered, so the work is not done yet. Before you submit a version for review, run npm run ready, which lists these questions too.

Do not edit src/generated, manifest.json or the skill copies: the generator owns them. It also updates its other files, such as tests/twin.ts, until you edit them.

Test each page, view and action in tests/routes.test.ts, which the generator writes once the spec has one. Seed the emulated workspace with twin.user. Call the route with a signed token with twin.call. Check the reply and the workspace. npm test needs no Clockify account.

## Run the add-on

This project runs on node with the sqlite store. For npm start, set these in .env or in the host environment:

- PUBLIC_BASE_URL and CLOCKIFY_PARENT_ORIGIN: exact HTTPS origins.
- DEVELOPER_MODE=true: with the parent origin https://developer.clockify.me, and only with it.
- DATABASE_PATH: the SQLite file.
- ADDON_KEY: 32 random bytes in base64. Keep it stable, in the host secret store.

Keep credentials and tokens out of logs and browser responses.
