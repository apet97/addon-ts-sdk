# Run the readiness check

Run `npm run ready` before you submit a version. It checks the spec and generated files, the source for fixed hosts, secrets, IDs and token logs, the plan of each operation, storage and deployment settings, the manifest key, the listing fields, and then runs the add-on in the emulator. It exits with code 1 if a check fails. Add `--json` for a report that a tool can read. Fix each `fail` line, then run it again.

The list of checks is in the Readiness section of `node_modules/create-clockify-addon/README.md`. `npm run studio` shows the same checks after each change.

The checker never contacts the Marketplace. Enter the descriptions, privacy policy, screenshots and pricing in the Developer Portal yourself.
