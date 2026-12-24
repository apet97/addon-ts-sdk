import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { checkAddonReadiness } from "../../create-clockify-addon/src/index.mjs";
import { verifyProject } from "../../create-clockify-addon/src/last-verify.mjs";
import {
  auditHandler,
  auditPage,
  generated,
  project,
  readinessTimeoutMs,
} from "./readiness-projects";

const creator = new URL(
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
  import.meta.url,
).pathname;
const rules = (holds: boolean) => `import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInvariants, formatInvariantReport } from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";

test("the rules hold", async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(Buffer.alloc(32, 1).toString("base64")) },
    invariants: [{ name: "a rule", check(world) { world.compared(1, "a workspace"); return ${holds}; } }],
    steps: [{ name: "nothing happens", run: () => undefined }],
    runs: 1,
  });
  assert.ok(report.ok, formatInvariantReport(report));
  console.log(formatInvariantReport(report));
});
`;
const kept = "The last npm run verify showed it, and nothing has changed since.";

beforeEach(() => {
  vi.stubEnv("NODE_TEST_CONTEXT", undefined);
  return () => vi.unstubAllEnvs();
});

/** A small add-on of which no check of `--ready` stays open, with a rule that holds. */
async function verified() {
  const { directory, at } = await generated({
    ...project,
    webhooks: undefined,
    jobs: undefined,
    settings: undefined,
    decisions: undefined,
    lifecycle: undefined,
  });
  await writeFile(at(auditPage), auditHandler());
  await writeFile(at("tests/invariants.test.ts"), rules(true));
  // Verify runs only the two steps whose result the record keeps. The script in package.json stays the generated one,
  // because --ready refuses another.
  const bin = await mkdtemp(join(tmpdir(), "kept-ready-npm-"));
  onTestFinished(() => rm(bin, { recursive: true, force: true }));
  await writeFile(
    join(bin, "npm"),
    `#!/bin/sh\nnode --import tsx --test tests/invariants.test.ts && node ${creator} --planted\n`,
    { mode: 0o755 },
  );
  const path = process.env.PATH ?? "";
  vi.stubEnv("PATH", bin + delimiter + path);
  expect(await verifyProject(directory)).toBe(0);
  vi.stubEnv("PATH", path);
  const checks = async (options = {}) => {
    const report = await checkAddonReadiness({ directory, audit: false, ...options });
    return (id: string) => report.checks.find((check) => check.id === id);
  };
  return { at, checks };
}

it(
  "--ready takes the rules and the planted bugs from the last green npm run verify, until a file changes",
  { timeout: readinessTimeoutMs },
  async () => {
    const { at, checks } = await verified();
    const before = await checks();
    for (const id of ["invariants", "planted"])
      expect(before(id)).toMatchObject({
        status: "pass",
        message: expect.stringContaining(kept) as string,
      });
    // The other checks read the same output of the rules.
    expect(before("twin.refusals")).toMatchObject({ status: "pass" });

    // An output in which no rule held is no verdict, so the rules run.
    const record = JSON.parse(await readFile(at("dist/verified.json"), "utf8")) as object;
    await writeFile(at("dist/verified.json"), JSON.stringify({ ...record, rules: "all is well" }));
    const again = await checks({ planted: false });
    expect(again("invariants")).toMatchObject({ status: "pass" });
    expect(again("invariants")?.message).not.toContain(kept);

    // A rule that is now broken cannot hide behind the record.
    await writeFile(at("dist/verified.json"), JSON.stringify(record));
    await writeFile(at("tests/invariants.test.ts"), rules(false));
    const after = await checks({ planted: false });
    expect(after("invariants")).toMatchObject({
      status: "fail",
      message: expect.stringContaining('"a rule" failed') as string,
    });
  },
);

it(
  "a generated project runs verify through the record",
  { timeout: readinessTimeoutMs },
  async () => {
    const { directory, at } = await generated(project);
    const { scripts } = JSON.parse(await readFile(at("package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(scripts.verify).toBe("create-clockify-addon --verify");
    // It gives the exit code of the first step that fails: here, a type error.
    await writeFile(at("src/broken.ts"), 'export const count: number = "one";\n');
    const { status, stdout } = spawnSync("npm", ["run", "verify"], {
      cwd: directory,
      encoding: "utf8",
    });
    expect(stdout).toContain("src/broken.ts(1,14): error TS2322");
    expect(status).not.toBe(0);
  },
);
