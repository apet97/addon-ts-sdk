import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";

function gate(group: string, body: string, ...args: string[]) {
  const root = mkdtempSync(resolve(".formal-gate-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const source = resolve("../formal");
  const formal = join(root, "formal");
  const runner = join(root, "scripts", "verify-formal.mjs");
  mkdirSync(formal);
  mkdirSync(join(root, "scripts"));
  copyFileSync(resolve("../scripts/verify-formal.mjs"), runner);
  copyFileSync(join(source, "harness.mjs"), join(formal, "harness.mjs"));
  const pass = 'r.equal("sample", [], 1, 1);';
  writeFileSync(
    join(formal, "databases.mjs"),
    `
    export const dialects = ["sqlite", "postgres", "d1"];
    export function verifyDialect(r) { ${pass} }
  `,
  );
  for (const name of readdirSync(source)) {
    if (!name.endsWith(".mjs") || name === "harness.mjs" || name === "databases.mjs") continue;
    writeFileSync(
      join(formal, name),
      `export function run(r) { ${name === group + ".mjs" ? body : pass} }`,
    );
  }
  const result = spawnSync(process.execPath, [runner, "--json", ...args], {
    encoding: "utf8",
    cwd: root,
  });
  expect(result.stderr).toBe("");
  const { results } = JSON.parse(result.stdout);
  return {
    code: result.status,
    group: results.find((item: { name: string }) => item.name === group),
  };
}

const blocked = 'return { status: "blocked", reason: "fixture unavailable" };';

it.each([
  ["tla", blocked, []],
  ["jobs", 'r.equal("ran", [], 1, 1);' + blocked, ["--check", "all"]],
  ["storage", "", ["--check", "all"]],
  ["define", 'return { status: "pass" };', ["--check", "define"]],
  ["tla", blocked, ["--check", "tla"]],
] as const)("requires a nonempty, unblocked %s group by default", (name, body, args) => {
  const failure = gate(name, body, ...args);
  expect(failure.code).toBe(2);
  expect(failure.group).toMatchObject({ status: "blocked", reason: expect.any(String) });
  const allowed = gate(name, body, ...args, "--allow-blocked");
  expect(allowed.code).toBe(0);
  expect(allowed.group).toEqual(failure.group);
});

it("never lets --allow-blocked hide violations, errors or invalid outcomes", () => {
  const run = (body: string) => gate("jobs", body, "--allow-blocked", "--check", "jobs");
  expect(run('r.equal("failed", [], 1, 0);' + blocked)).toMatchObject({
    code: 1,
    group: { status: "fail" },
  });
  expect(run('throw Error("broken");')).toMatchObject({ code: 2, group: { status: "error" } });
  expect(run('return { status: "unknown" };')).toMatchObject({
    code: 2,
    group: { status: "error" },
  });
  expect(run('r.equal("ran", [], 1, 1);')).toMatchObject({ code: 0, group: { status: "pass" } });
});
