# Clockify add-on

Use the build-clockify-addon skill in .claude/skills/build-clockify-addon/SKILL.md, also in .agents/skills. It covers the spec, the handlers, offline tests, readiness and deployment. Its recipes are in node_modules/create-clockify-addon/skill/references.

Edit addon.spec.json, run npm run regenerate and write the new files in src/handlers. Keep shared code in src/lib. The generator owns src/generated, manifest.json and the skill copies. It also updates its other files, such as tests/twin.ts, until you edit them. After each change, run npm run format, then npm run verify. The work is done only when npm run verify passes. Before you submit a version for review, run npm run ready.

Test each view and action in tests/routes.test.ts, which the generator writes once the spec has one: seed the emulated workspace with twin.user, call the route with a signed token with twin.call and check the reply and the workspace. npm test runs it with no Clockify account.

This project runs on node with the sqlite store. For npm start set PUBLIC_BASE_URL and CLOCKIFY_PARENT_ORIGIN in .env or the host environment. Use exact HTTPS origins. Add DEVELOPER_MODE=true for the parent origin https://developer.clockify.me. Set DATABASE_PATH to the SQLite file. Keep ADDON_KEY stable in the host secret store. Use 32 random bytes encoded as base64.

Keep credentials and tokens out of logs and browser responses.
