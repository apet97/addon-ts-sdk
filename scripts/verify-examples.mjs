// Usage: node scripts/verify-examples.mjs -w <example> [-w <example>...]
// Runs npm run verify in these workspaces. A project's verify only warns about a planted bug that no test notices, or
// a test that cannot run against the planted bugs. The examples show how to check an add-on, so here a warning fails.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const child = spawn("npm", ["run", "verify", ...process.argv.slice(2)], {
  stdio: ["ignore", "pipe", "inherit"],
});
const closed = new Promise((done) => child.once("close", done));
const warnings = [];
for await (const line of createInterface({ input: child.stdout })) {
  console.log(line);
  if (line.startsWith("warning E_PLANTED")) warnings.push(line);
}
const code = await closed;
if (warnings.length)
  console.error(
    `The tests of the examples miss planted bugs:\n${warnings.join("\n")}`,
  );
process.exitCode = code === 0 && !warnings.length ? 0 : 1;
