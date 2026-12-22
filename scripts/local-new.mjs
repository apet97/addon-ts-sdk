// Start an add-on project that uses this checkout's packages: link its node_modules here, then run
// create-clockify-addon in it. Run npm run local:setup and npm run build first.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isBuilt } from "../addon-sdk/scripts/build-record.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [target, ...rest] = process.argv.slice(2);
const starts = ["--request", "--shape", "--spec", "--workflow"].some((option) =>
  rest.some((word) => word === option || word.startsWith(option + "=")),
);
if (!target || target.startsWith("-") || !starts) {
  console.error(
    'Usage: npm run local:new -- <directory> --request "<what the add-on should do>" (add --shape <shape> to start from a working add-on, and --key <key> for its manifest key; or give --spec <file> alone)',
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
// With the packages there, the creator does not ask for npm install.
const modules = join(directory, "node_modules");
if (!existsSync(modules)) {
  symlinkSync(join(root, "node_modules"), modules);
  console.log(`Linked ${modules} -> ${join(root, "node_modules")}`);
}
execFileSync(
  process.execPath,
  [
    join(root, "create-clockify-addon/bin/create-clockify-addon.mjs"),
    ".",
    ...rest,
  ],
  { cwd: directory, stdio: "inherit" },
);
console.log(
  `Do not run npm install in ${directory}: its node_modules links to this checkout. Run the steps of the request workflow there with npx create-clockify-addon . --workflow <step>.`,
);
