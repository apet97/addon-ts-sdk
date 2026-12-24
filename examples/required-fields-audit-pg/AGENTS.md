# Clockify add-on

The add-on is done only when npm run verify passes, also when it already does what was asked. After each change, run npm run format, then npm run verify. It stops at the first check that fails: repair that one, and run both again. If it still fails when you stop, say so first.

Use the build-clockify-addon skill in .claude/skills/build-clockify-addon/SKILL.md (copy in .agents/skills). Its recipes are in node_modules/create-clockify-addon/skill/references.

## Change the add-on

1. Edit addon.spec.json.
2. Run npm run regenerate.
3. Write the new files in src/handlers. Keep shared code in src/lib.

An entry with "by": "open" in addon.spec.json is a question that nobody has answered, so the work is not done yet. Before you submit a version for review, run npm run ready, which lists these questions too.

Do not edit src/generated, manifest.json or the skill copies: the generator owns them. It also updates its other files, such as tests/twin.ts, until you edit them.

## Run the add-on

This project runs on node with the postgres store. For npm start, set these in .env or in the host environment:

- PUBLIC_BASE_URL and CLOCKIFY_PARENT_ORIGIN: exact HTTPS origins.
- DEVELOPER_MODE=true: with the parent origin https://developer.clockify.me, and only with it.
- DATABASE_URL: the PostgreSQL database of the service.
- ADDON_KEY: 32 random bytes in base64. Keep it stable, in the host secret store.

For tests, set a separate CLOCKIFY_TEST_POSTGRES_URL. Its user needs permission to create and drop schemas.

Keep credentials and tokens out of logs and browser responses.
