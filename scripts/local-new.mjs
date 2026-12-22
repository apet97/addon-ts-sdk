// Start an add-on project that uses this checkout's packages: link its node_modules here, then run
// create-clockify-addon in it, with --workflow start when the arguments give a --request. Run npm run local:setup and npm run build first.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isBuilt } from "../addon-sdk/scripts/build-record.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [target, ...rest] = process.argv.slice(2);
if (!target || target.startsWith("-")) {
  console.error(
    'Usage: npm run local:new -- <directory> --request "<what the add-on should do>" (with --shape <shape> to start from a working add-on; or creator options such as --key <key>)',
  );
  process.exit(1);
}
// An older build refuses what the source allows, and nothing in that error names the build.
if (!isBuilt()) {
  console.error(
    "addon-sdk/dist is not the build of the source in addon-sdk/src. Run npm run build first.",
  );
  process.exit(1);
}
const directory = resolve(process.env.INIT_CWD ?? process.cwd(), target);
mkdirSync(directory, { recursive: true });
// A request starts the spec workflow; other options create a template project, which needs an empty directory. A spec
// does not, and with the packages there the creator does not ask for npm install.
const shape = rest.includes("--shape");
const workflow =
  shape || rest.includes("--request") || rest.includes("--workflow");
const args =
  rest.includes("--request") && !rest.includes("--workflow") && !shape
    ? ["--workflow", "start", ...rest]
    : rest;
const modules = join(directory, "node_modules");
const link = () => {
  if (existsSync(modules)) return;
  symlinkSync(join(root, "node_modules"), modules);
  console.log(`Linked ${modules} -> ${join(root, "node_modules")}`);
};
if (workflow || rest.includes("--spec")) link();
execFileSync(
  process.execPath,
  [
    join(root, "create-clockify-addon/bin/create-clockify-addon.mjs"),
    ".",
    ...args,
  ],
  { cwd: directory, stdio: "inherit" },
);
link();
console.log(
  `Do not run npm install in ${directory}: its node_modules links to this checkout.` +
    (workflow
      ? " Run the steps of the request workflow there with npx create-clockify-addon . --workflow <step>."
      : ""),
);
