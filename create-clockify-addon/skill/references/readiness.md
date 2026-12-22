# Run the readiness check

Run `npm run ready` before you submit a version. It checks the spec and generated files, that each question of the spec has an answer, the source for fixed hosts, secrets, IDs and token logs, the plan of each operation, storage and deployment settings, the manifest key, the listing fields, and then runs the add-on in the emulator. It exits with code 1 if a check fails. Add `--json` for a report that a tool can read. Fix each `fail` line, then run it again.

It also checks that each handler calls exactly the operations in its `uses` list and that each manifest scope is needed, that no table holds the installation token in plain text, that removal leaves no row holding the workspace's ID in any table of the database, and that each request answers within 2 seconds. Each failed check names the Marketplace guidance that it enforces.

It uses the add-on in a workspace that has records. It calls each view and action, as the generated buttons do too, sends each webhook event about a record that exists and, unless the event reports a new record, about one that is gone, runs the scheduled jobs, sends wrong input, and opens each page while Clockify fails. The pauses of the add-on pass on the emulator's clock. A `warn` line names what this run could not show: an action that refused the example values or got no real ID, a job that failed or returned before its first call to Clockify, a list that was read to its first page only or not at all, an answer of an outside service that the add-on needed, a table without a row. Write a test for each, or make sure that the add-on is meant to do so.

The list of checks is in the Readiness section of `node_modules/create-clockify-addon/README.md`. `npm run studio` shows the same checks after each change.

The checker never contacts the Marketplace. Enter the descriptions, privacy policy, screenshots and pricing in the Developer Portal yourself.
