// Usage: node scripts/verify-examples.mjs [--planted] -w <example> [-w <example>...]
// Runs the verify script of these workspaces without its last part, the planted bugs. With --planted it runs only that
// part, without a time limit. A project's own run warns about a planted bug that no test notices, or a test that cannot
// run against the planted bugs. The examples show how to check an add-on, so here a warning fails.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    planted: { type: "boolean" },
    workspace: { type: "string", short: "w", multiple: true, default: [] },
  },
});

/** Run npm and return its exit code and the lines it printed. */
async function npm(args, print = true) {
  const child = spawn("npm", args, { stdio: ["ignore", "pipe", "inherit"] });
  const closed = new Promise((done) => child.once("close", done));
  const lines = [];
  for await (const line of createInterface({ input: child.stdout })) {
    if (print) console.log(line);
    lines.push(line);
  }
  return { code: await closed, lines };
}

const plantedPart = / && npm run planted\b[^&]*$/;
const failed = [];
for (const name of values.workspace) {
  let args = ["run", "planted", "-w", name];
  if (!values.planted) {
    const { lines } = await npm(
      ["pkg", "get", "scripts.verify", "--json", "-w", name],
      false,
    );
    const verify = JSON.parse(lines.join("\n"))[name];
    if (typeof verify !== "string")
      throw new Error(`${name} has no verify script.`);
    args = ["exec", "-w", name, "-c", verify.replace(plantedPart, "")];
  }
  console.log(`\n${name}: npm ${args.join(" ")}`);
  const { code, lines } = await npm(args);
  const warnings = lines.filter((line) => line.startsWith("warning E_PLANTED"));
  if (code !== 0) failed.push(`${name} ended with exit code ${code}.`);
  failed.push(...warnings.map((line) => `${name}: ${line}`));
}
if (failed.length) {
  console.error(`The examples fail:\n${failed.join("\n")}`);
  process.exitCode = 1;
}
