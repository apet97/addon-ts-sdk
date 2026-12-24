import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";

const root = resolve(import.meta.dirname, "../..");

it("starts no project with a build that is not of the source beside it, and links the packages", () => {
  const home = mkdtempSync(join(tmpdir(), "local-new-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const checkout = join(home, "addon-ts-sdk");
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(checkout, name)), { recursive: true });
    writeFileSync(join(checkout, name), text);
  };
  for (const name of ["scripts/local-new.mjs", "addon-sdk/scripts/build-record.mjs"]) {
    write(name, "");
    copyFileSync(join(root, name), join(checkout, name));
  }
  write("node_modules/.keep", "");
  // The creator asks for npm install where it finds no packages.
  write(
    "create-clockify-addon/bin/create-clockify-addon.mjs",
    `import { existsSync, writeFileSync } from "node:fs";
const [directory, option, file] = process.argv.slice(2);
if (option === "--spec" && !existsSync(file)) throw new Error("no " + file);
if (option === "--spec") writeFileSync(directory + "/wrangler.toml", "");
console.log("created, packages:", existsSync(directory + "/node_modules"));
`,
  );
  write("addon-sdk/src/index.ts", "export const every = 1;\n");

  const node = (...args: string[]) => {
    const env = { ...process.env, INIT_CWD: home };
    const run = spawnSync(process.execPath, args, { cwd: checkout, env, encoding: "utf8" });
    return { status: run.status, output: run.stdout + run.stderr };
  };
  const project = join(home, "my-addon");
  const start = () =>
    node("scripts/local-new.mjs", project, "--request", "Tag entries.", "--key", "my-addon");
  /** The last step of the build. */
  const build = () => {
    mkdirSync(join(checkout, "addon-sdk/dist"), { recursive: true });
    expect(node("addon-sdk/scripts/build-record.mjs").status).toBe(0);
  };
  const refused = {
    status: 1,
    output: expect.stringMatching(/addon-sdk\/dist is not the build .* Run npm run build in /),
  };

  expect(start()).toEqual(refused);
  build();
  write("addon-sdk/src/index.ts", "export const every = 2;\n");
  expect(start()).toEqual(refused);
  // A refused start leaves nothing that the next one would trip over.
  expect(existsSync(project)).toBe(false);

  build();
  // The creator makes nothing from a key alone.
  expect(node("scripts/local-new.mjs", project, "--key", "my-addon")).toEqual({
    status: 1,
    output: expect.stringContaining("--request"),
  });
  expect(existsSync(project)).toBe(false);
  expect(start()).toEqual({
    status: 0,
    output: expect.stringContaining("created, packages: true"),
  });
  // The file is where the command ran, not in the new directory.
  writeFileSync(join(home, "addon.spec.json"), "{}");
  const worker = node("scripts/local-new.mjs", "from-spec", "--spec", "addon.spec.json");
  expect(worker).toEqual({
    status: 0,
    output: expect.stringContaining("created, packages: true"),
  });
  // npm start of a Worker project would end with "wrangler: not found".
  expect(worker.output).toContain("npx wrangler@4 dev");
  expect(start().output).not.toContain("wrangler");
  // What the editor or the system puts there is no source.
  write("addon-sdk/src/.DS_Store", "x");
  expect(start().status).toBe(0);
  write("addon-sdk/src/jobs/new.ts", "export {};\n");
  expect(start()).toEqual(refused);

  build();
  // A refusal of the creator says what to do. A stack trace of this script below it would hide that.
  write(
    "create-clockify-addon/bin/create-clockify-addon.mjs",
    'console.error("E_SPEC_FILE: Give --spec a file.");\nprocess.exit(2);\n',
  );
  expect(start()).toEqual({ status: 2, output: "E_SPEC_FILE: Give --spec a file.\n" });
});

it("regenerates no project with a build that is not of the source beside the creator", () => {
  const home = mkdtempSync(join(tmpdir(), "stale-build-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const checkout = join(home, "addon-ts-sdk");
  for (const name of ["bin", "src", "shapes", "package.json", "addon.spec.schema.json"])
    cpSync(
      join(root, "create-clockify-addon", name),
      join(checkout, "create-clockify-addon", name),
      {
        recursive: true,
      },
    );
  symlinkSync(join(root, "node_modules"), join(checkout, "node_modules"));
  const record = join(checkout, "addon-sdk/scripts/build-record.mjs");
  for (const folder of ["scripts", "src", "dist"])
    mkdirSync(join(checkout, "addon-sdk", folder), { recursive: true });
  copyFileSync(join(root, "addon-sdk/scripts/build-record.mjs"), record);
  const source = join(checkout, "addon-sdk/src/index.ts");
  writeFileSync(source, "export const every = 1;\n");
  const node = (...args: string[]) =>
    spawnSync(process.execPath, args, { cwd: home, encoding: "utf8" });
  const creator = join(checkout, "create-clockify-addon/bin/create-clockify-addon.mjs");
  const regenerate = () => node(creator, "my-addon", "--regenerate");
  const stale = /addon-sdk\/dist is not the build of its source\. Run npm run build in .*npm ci/;

  expect(node(record).status).toBe(0);
  // The project has no spec, so the creator itself refuses it.
  expect(regenerate().stderr).toContain("addon.spec.json");
  expect(regenerate().stderr).not.toMatch(stale);
  // git pull brings a new source and leaves the build.
  writeFileSync(source, "export const every = 2;\n");
  const refused = regenerate();
  expect(refused.stderr).toMatch(stale);
  expect(refused.status).toBe(1);
  // Published, the creator has no source beside it.
  rmSync(join(checkout, "addon-sdk"), { recursive: true });
  expect(regenerate().stderr).toContain("addon.spec.json");
});
