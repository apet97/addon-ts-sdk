# Clockify add-on

Edit addon.spec.json. Run npm run regenerate. Implement the new files in src/handlers. Run npm run doctor and review each unused file. Keep shared code in src/lib. Keep user code out of src/generated and manifest.json. The generator owns both.

Pages return HTML. Spread page(id) from src/generated/pages.js into defineComponent for the title and one button per page action. An action with start runs generated code and has no handler file. Serve iconPath files from your host.

Run npm install if package.json changed, then npm run verify. Use npm run dev to repeat the signed offline test on changes. No Clockify account is needed. For a new operation, add it to the handler's uses list. Omit scopes to derive the exact list. Use reconcile for entity changes. The once mode treats identical payloads as one business event.

For npm start set PUBLIC_BASE_URL and CLOCKIFY_PARENT_ORIGIN in .env or the host environment. Use exact HTTPS origins. Set DATABASE_URL for the service. Use a separate CLOCKIFY_TEST_POSTGRES_URL for tests. The test user needs permission to create and drop schemas. Keep ADDON_KEY stable in the host secret store. Use 32 random bytes encoded as base64.

Keep credentials and tokens out of logs and browser responses. DELETED runs after the SDK removes the installation. This hook cannot call Clockify.
