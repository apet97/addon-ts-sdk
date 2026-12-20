// Set up this checkout and a sibling clockify-ts-sdk checkout for local add-on development, until the
// 1.4 creator and its peers are on npm. `--check` only reports whether the Clockify packages are linked.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const client = resolve(
  process.env.CLOCKIFY_TS_SDK_DIR ?? join(root, "../clockify-ts-sdk"),
);
const links = {
  "@apet97/clockify115-sdk": join(client, "wrapper"),
  "@apet97/clockify115-testkit": join(client, "testkit"),
};
const missing = Object.keys(links).filter(
  (name) => !existsSync(join(root, "node_modules", name, "package.json")),
);

if (process.argv.includes("--check")) {
  if (missing.length) {
    console.error(
      `Missing from node_modules: ${missing.join(", ")}. The Clockify SDK and testkit come from a clockify-ts-sdk checkout next to this one: run npm run local:setup (README, "Build your first add-on").`,
    );
    process.exit(1);
  }
  process.exit(0);
}

const run = (cwd, command, ...args) => {
  console.log(
    `\n> (${relative(process.cwd(), cwd) || "."}) ${command} ${args.join(" ")}`,
  );
  execFileSync(command, args, { cwd, stdio: "inherit" });
};

if (!existsSync(join(client, "wrapper/package.json"))) {
  console.error(
    `No clockify-ts-sdk checkout at ${client}. Clone it next to this repository:\n  git clone https://github.com/apet97/clockify-ts-sdk ${relative(process.cwd(), client)}\nor set CLOCKIFY_TS_SDK_DIR to its path.`,
  );
  process.exit(1);
}
const rebuild = process.argv.includes("--rebuild");
if (!existsSync(join(client, "node_modules"))) run(client, "npm", "ci");
if (rebuild || !existsSync(join(client, "wrapper/dist/esm/index.js"))) {
  run(client, "make", "sdk-codegen");
  run(client, "npm", "run", "build", "-w", "wrapper");
}
if (rebuild || !existsSync(join(client, "testkit/dist/emulator.mjs")))
  run(client, "npm", "run", "build", "-w", "testkit");

if (!existsSync(join(root, "node_modules"))) run(root, "npm", "ci");
for (const [name, target] of Object.entries(links)) {
  const path = join(root, "node_modules", name);
  const wanted = relative(dirname(path), target);
  let current;
  try {
    current = lstatSync(path).isSymbolicLink() ? readlinkSync(path) : "";
  } catch {
    current = undefined;
  }
  if (current === wanted) continue;
  if (current !== undefined) rmSync(path, { recursive: true, force: true });
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(wanted, path);
  console.log(`Linked node_modules/${name} -> ${target}`);
}
run(root, "npm", "run", "build");

console.log(`
Ready. Create an add-on next to this checkout (its node_modules links to this one, so skip npm install):
  npm run local:new -- ../my-addon --request "<what the add-on should do>"`);
