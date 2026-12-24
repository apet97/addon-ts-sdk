import { spawnSync } from "node:child_process";
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lastVerify, verifyProject } from "../../create-clockify-addon/src/last-verify.mjs";
import { workflowRunsInvariants } from "../../create-clockify-addon/src/approval.mjs";

const HELD = "checkInvariants: 2 rules held in 5 runs.";
const folders: string[] = [];
afterAll(() => Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true }))));

const write = async (folder: string, files: Readonly<Record<string, string>>) => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), text);
  }
};

/** As in a real project: Node 22.13 runs no TypeScript by itself. */
const tsx = import.meta.resolve("tsx");

/** A project with the parts that the record depends on. `steps` stands for the checks of `npm run verify`. */
async function projectWith(steps = `node --import ${tsx} --test tests/invariants.test.ts`) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "last-verify-")));
  folders.push(folder);
  const kit = (name: string) => ({
    [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: "1.0.0" }),
    [`node_modules/${name}/dist/index.js`]: "export {};\n",
  });
  await write(folder, {
    "package.json": JSON.stringify({ type: "module", scripts: { "verify:steps": steps } }),
    "src/handler.ts": "export const answer = 1;\n",
    "src/coverage/rate.ts": "export const rate = 1;\n",
    "tests/invariants.test.ts": `import { test } from "node:test";\ntest("rules", () => console.log("${HELD}"));\n`,
    "node_modules/.package-lock.json": "{}\n",
    ...kit("@apet97/clockify-addon-sdk"),
    ...kit("@apet97/clockify115-sdk"),
    ...kit("@apet97/clockify115-testkit"),
    ...kit("create-clockify-addon"),
  });
  return folder;
}
const recordOf = (folder: string) => join(folder, "dist/verified.json");
const changed = async (folder: string, change: (record: Record<string, unknown>) => unknown) => {
  const record = JSON.parse(await readFile(recordOf(folder), "utf8")) as Record<string, unknown>;
  await writeFile(recordOf(folder), JSON.stringify(change(record)));
};

beforeEach(() => {
  // The runner of these tests marks its processes, and a `node --test` below it would run nothing.
  vi.stubEnv("NODE_TEST_CONTEXT", undefined);
  return () => vi.unstubAllEnvs();
});

describe("the last lines of npm run verify", () => {
  const lastLines = async (scripts: Readonly<Record<string, string>>) => {
    const folder = await projectWith();
    await write(folder, { "package.json": JSON.stringify({ type: "module", scripts }) });
    const main = `import { verifyProject } from ${JSON.stringify(
      import.meta.resolve("../../create-clockify-addon/src/last-verify.mjs"),
    )}; process.exitCode = await verifyProject(${JSON.stringify(folder)});`;
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--input-type=module", "--eval", main],
      { encoding: "utf8" },
    );
    return { status, stdout, stderr: stderr.trimEnd().split("\n").at(-1) };
  };
  const check = "node -e 0";

  it("say after a failure that the add-on is not done, which check failed and what comes next", async () => {
    const { status, stderr } = await lastLines({
      "verify:steps": "npm run typecheck && npm run spec:check && npm run lint",
      typecheck: check,
      // Another script inside the check does not change the name of the check.
      "spec:check": `${check} && npm run lint && exit 1`,
      lint: check,
    });
    expect(status).toBe(1);
    expect(stderr).toBe(
      "The add-on is not done: npm run verify failed at spec:check, and no check after it ran. Repair the first error of spec:check, then run npm run format and npm run verify, until it passes.",
    );
  });

  it("name no check when none started, and say nothing after a success", async () => {
    const failed = await lastLines({ "verify:steps": "exit 2" });
    expect(failed.status).toBe(2);
    expect(failed.stderr).toContain("The add-on is not done: npm run verify failed.");
    const passed = await lastLines({ "verify:steps": check });
    expect(passed.status).toBe(0);
    expect(passed.stdout + passed.stderr).not.toContain("not done");
  });
});

describe("the record of the last green npm run verify", () => {
  it("holds what the invariants test printed, while nothing has changed", async () => {
    const folder = await projectWith();
    expect(await lastVerify(folder)).toBeUndefined();
    expect(await verifyProject(folder)).toBe(0);
    expect(await lastVerify(folder)).toEqual({ rules: expect.stringContaining(HELD) });
    // The time of a file says nothing about its bytes.
    await utimes(join(folder, "src/handler.ts"), new Date(), new Date());
    expect(await lastVerify(folder)).toBeDefined();
  });

  const kit = "node_modules/@apet97/clockify-addon-sdk";
  it.each<[string, (folder: string) => Promise<unknown>]>([
    ["a changed source file", (at) => appendFile(join(at, "src/handler.ts"), " ")],
    ["a changed file in src/coverage", (at) => appendFile(join(at, "src/coverage/rate.ts"), " ")],
    ["a new file", (at) => write(at, { "src/new.ts": "" })],
    ["a deleted file", (at) => rm(join(at, "src/handler.ts"))],
    ["a changed test", (at) => appendFile(join(at, "tests/invariants.test.ts"), "\n")],
    ["a changed .env", (at) => write(at, { ".env": "A=1" })],
    [
      "a new version of the kit",
      (at) => write(at, { [`${kit}/package.json`]: '{"version":"1.0.1"}' }),
    ],
    [
      "a new build of the kit",
      (at) => write(at, { [`${kit}/dist/index.js`]: "export const a = 1;" }),
    ],
    [
      "another SDK",
      (at) => write(at, { "node_modules/@apet97/clockify115-sdk/dist/index.js": "1" }),
    ],
    [
      "another emulator",
      (at) => rm(join(at, "node_modules/@apet97/clockify115-testkit"), { recursive: true }),
    ],
    [
      "another creator",
      (at) => write(at, { "node_modules/create-clockify-addon/dist/index.js": "1" }),
    ],
    ["another npm install", (at) => write(at, { "node_modules/.package-lock.json": '{"a":1}' })],
    ["a linked folder, whose files nobody read", (at) => symlink(tmpdir(), join(at, "src/linked"))],
    ["a record that is no JSON", (at) => writeFile(recordOf(at), "{")],
    ["a record that is null", (at) => writeFile(recordOf(at), "null")],
    [
      "a record without a state",
      (at) => changed(at, ({ rules, at: time }) => ({ rules, at: time })),
    ],
    ["a record without a time", (at) => changed(at, ({ rules, state }) => ({ rules, state }))],
    [
      "a record from tomorrow",
      (at) =>
        changed(at, (record) => ({
          ...record,
          at: new Date(Date.now() + 3_600_000).toISOString(),
        })),
    ],
    [
      "a record from yesterday",
      (at) =>
        changed(at, (record) => ({
          ...record,
          at: new Date(Date.now() - 25 * 3_600_000).toISOString(),
        })),
    ],
    ["another time zone", async () => vi.stubEnv("TZ", "Asia/Tokyo")],
    ["a test database", async () => vi.stubEnv("CLOCKIFY_TEST_POSTGRES_URL", "postgres://db")],
  ])("does not count after %s", async (_, change) => {
    const folder = await projectWith();
    await verifyProject(folder);
    expect(await lastVerify(folder)).toBeDefined();
    await change(folder);
    expect(await lastVerify(folder)).toBeUndefined();
  });

  it("does not count in a copy of the project", async () => {
    const folder = await projectWith();
    await verifyProject(folder);
    const copy = join(await mkdtemp(join(tmpdir(), "last-verify-copy-")), "project");
    folders.push(dirname(copy));
    await cp(folder, copy, { recursive: true });
    expect(existsSync(recordOf(copy))).toBe(true);
    expect(await lastVerify(copy)).toBeUndefined();
  });

  it("goes away with a verify that fails, and gives its exit code", async () => {
    const folder = await projectWith();
    await verifyProject(folder);
    await write(folder, { "package.json": '{"scripts":{"verify:steps":"exit 3"}}' });
    expect(await verifyProject(folder)).toBe(3);
    expect(existsSync(recordOf(folder))).toBe(false);
  });

  it("is not written when a file changed during the run", async () => {
    const folder = await projectWith(
      `node --import ${tsx} --test tests/*.test.ts && echo 1 >> src/handler.ts`,
    );
    expect(await verifyProject(folder)).toBe(0);
    expect(existsSync(recordOf(folder))).toBe(false);
  });

  it("is not written by the workflow, whose run skips the invariants", async () => {
    vi.stubEnv(workflowRunsInvariants, "1");
    const folder = await projectWith();
    expect(await verifyProject(folder)).toBe(0);
    expect(existsSync(recordOf(folder))).toBe(false);
  });

  it("takes no output from another test, or from a copy of the project", async () => {
    const folder = await projectWith(
      `node --import ${tsx} --test tests/other.test.ts && node --import ${tsx} --test copy/tests/invariants.test.ts`,
    );
    const says = `import { test } from "node:test";\ntest("x", () => console.log("${HELD}"));\n`;
    await write(folder, { "tests/other.test.ts": says, "copy/tests/invariants.test.ts": says });
    expect(await verifyProject(folder)).toBe(0);
    expect(await lastVerify(folder)).toEqual({});
  });

  it("holds the verdict about the planted bugs only from a run that passed", async () => {
    const say = (ok: boolean) =>
      `node -e "require('fs').appendFileSync(process.env.CLOCKIFY_VERIFY_SHOWN, JSON.stringify({planted:{ok:${ok},message:'all'}})+'\\n')"`;
    const good = await projectWith(say(true));
    await verifyProject(good);
    expect(await lastVerify(good)).toEqual({ planted: { ok: true, message: "all" } });
    const bad = await projectWith(say(false));
    await verifyProject(bad);
    expect(await lastVerify(bad)).toEqual({});
  });

  it("is what npm run verify uses in a generated project", () => {
    const bin = resolve(
      import.meta.dirname,
      "../../create-clockify-addon/bin/create-clockify-addon.mjs",
    );
    const { status, stderr } = spawnSync(process.execPath, [bin, "--verify", "--json"], {
      encoding: "utf8",
    });
    expect(status).not.toBe(0);
    expect(stderr).toContain("Use --verify with at most one directory.");
  });
});
