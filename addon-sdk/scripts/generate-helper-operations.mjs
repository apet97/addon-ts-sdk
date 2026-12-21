#!/usr/bin/env node
// Generate helper-operations.json: the Clockify operations that each helper exported from src/define calls
// on the client it is given. create-clockify-addon reads the file, so a handler that reads through a helper
// is seen to use those operations. The walk is the one the creator runs over an add-on project.
//   node scripts/generate-helper-operations.mjs [--check]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { helperOperations } from "../../create-clockify-addon/src/scopes.mjs";

const OUTPUT = fileURLToPath(new URL("../helper-operations.json", import.meta.url));
const manifest = helperOperations({
  directory: fileURLToPath(new URL("..", import.meta.url)),
  entry: "src/define/index.ts",
});
const text = JSON.stringify(manifest, null, 2) + "\n";
if (process.argv.includes("--check")) {
  if (!existsSync(OUTPUT) || readFileSync(OUTPUT, "utf8") !== text) {
    console.error(
      `${OUTPUT} differs from the helpers in src/define. Run npm run generate:helpers.`,
    );
    process.exit(1);
  }
  console.log("helper-operations.json matches the helpers in src/define.");
} else {
  writeFileSync(OUTPUT, text);
  console.log(`Wrote ${OUTPUT}.`);
}
