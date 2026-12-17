---
name: verify-addon
description: Verify the Clockify add-on after a spec or handler change.
---

After a spec change, run npm run regenerate and implement the new files in src/handlers. Run npm run doctor and review each unused file against addon.spec.json. Run npm install if package.json changed. Run npm run verify from the project root. Check the signed lifecycle, page, action and webhook results. Before a release, run npm run ready and fix each fail line.
