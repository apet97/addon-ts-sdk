// Start an add-on project that uses this checkout's packages: link its node_modules here, then run
// create-clockify-addon in it. Run npm run local:setup and npm run build first.
import { spawnSync } from "node:child_process";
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
// The paths of the command line are those of the folder where npm was called.
const caller = process.env.INIT_CWD ?? process.cwd();
const directory = resolve(caller, target);
mkdirSync(directory, { recursive: true });
// With the packages there, the creator does not ask for npm install.
const modules = join(directory, "node_modules");
if (!existsSync(modules)) {
  symlinkSync(join(root, "node_modules"), modules);
  console.log(`Linked ${modules} -> ${join(root, "node_modules")}`);
}
const { status, error } = spawnSync(
  process.execPath,
  [
    join(root, "create-clockify-addon/bin/create-clockify-addon.mjs"),
    directory,
    ...rest,
  ],
  { cwd: caller, stdio: "inherit" },
);
if (error) throw error;
// The creator has said what is wrong.
if (status !== 0) process.exit(status ?? 1);
if (
  existsSync(join(directory, "wrangler.toml")) &&
  !existsSync(join(modules, ".bin/wrangler"))
)
  console.log(
    "This checkout has no wrangler, which npm start and npm run deploy need. Start the add-on with npx wrangler@4 dev. To deploy, run npm install --global wrangler@4 first.",
  );
console.log(
  `Do not run npm install in ${directory}: its node_modules links to this checkout. Run the steps of the request workflow there with npx create-clockify-addon . --workflow <step>.`,
);
