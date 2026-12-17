# Clockify add-on

Edit addon.spec.json. Run npm run regenerate. Implement the new files in src/handlers. Run npm run doctor and review each unused file. Keep shared code in src/lib. Keep user code out of src/generated and manifest.json. The generator owns both.

Pages return HTML. Spread page(id) from src/generated/pages.js into defineComponent for the title, the default style and one button per page action. A button shows a readable result. To show your own text, return { message } from the action handler. An action with start runs generated code and has no handler file. Set icon to serve an SVG from the add-on at iconPath, by default /icon.svg. Without icon, serve iconPath files from your host.

A job with every starts once per hour or day for each active installation.

Run npm install if package.json changed, then npm run verify. Use npm run dev to repeat the signed offline test on changes. Use npm run studio to preview pages and send lifecycle events, webhooks and jobs to the add-on at a local URL, with its state, logs and readiness checks; it restarts on each change. No Clockify account is needed. For a new operation, add it to the handler's uses list. Omit scopes to derive the exact list. Use reconcile for entity changes. The once mode treats identical payloads as one business event.

For npm start set PUBLIC_BASE_URL and CLOCKIFY_PARENT_ORIGIN in .env or the host environment. Use exact HTTPS origins. Add DEVELOPER_MODE=true for the parent origin https://developer.clockify.me. Set DATABASE_URL for the service. Use a separate CLOCKIFY_TEST_POSTGRES_URL for tests. The test user needs permission to create and drop schemas. Keep ADDON_KEY stable in the host secret store. Use 32 random bytes encoded as base64.

Keep credentials and tokens out of logs and browser responses. DELETED runs after the SDK removes the installation. This hook cannot call Clockify.

Before you submit a version for review, run npm run ready. It runs the add-on in the emulator and checks the Marketplace rules that local code can show. Fix each fail line.
