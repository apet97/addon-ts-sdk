// Start an add-on project that uses this checkout's packages: link its node_modules here, then run
// `create-clockify-addon <dir> --workflow start` with the remaining arguments. Run npm run local:setup first.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [target, ...rest] = process.argv.slice(2);
if (!target || target.startsWith("-")) {
  console.error(
    'Usage: npm run local:new -- <directory> --request "<what the add-on should do>"',
  );
  process.exit(1);
}
const directory = resolve(process.env.INIT_CWD ?? process.cwd(), target);
mkdirSync(directory, { recursive: true });
const modules = join(directory, "node_modules");
if (!existsSync(modules)) {
  symlinkSync(join(root, "node_modules"), modules);
  console.log(`Linked ${modules} -> ${join(root, "node_modules")}`);
}
const args = rest.some((arg) => arg === "--workflow" || arg === "--spec")
  ? rest
  : ["--workflow", "start", ...rest];
execFileSync(
  process.execPath,
  [
    join(root, "create-clockify-addon/bin/create-clockify-addon.mjs"),
    ".",
    ...args,
  ],
  { cwd: directory, stdio: "inherit" },
);
console.log(
  `In ${directory}, run the next steps with npx create-clockify-addon . --workflow <step>. Do not run npm install there.`,
);
