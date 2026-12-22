import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";

const file = resolve(import.meta.dirname, "../../scripts/verify-examples.mjs");

/** Run the script in a workspace with one package for each command, which is that part of its scripts. */
function run(part: "verify" | "planted", commands: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "verify-examples-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const names = Object.keys(commands);
  writeFileSync(join(root, "package.json"), JSON.stringify({ private: true, workspaces: names }));
  for (const name of names) {
    mkdirSync(join(root, name));
    writeFileSync(
      join(root, name, "package.json"),
      JSON.stringify({ name, version: "1.0.0", scripts: { [part]: commands[name] } }),
    );
  }
  const args = names.flatMap((name) => ["-w", name]);
  if (part === "planted") args.unshift("--planted");
  return spawnSync(process.execPath, [file, ...args], { cwd: root, encoding: "utf8" });
}

it("runs each part of verify but the planted bugs", () => {
  const { status, stdout } = run("verify", {
    a: "echo types && echo tests && npm run planted -- --within 60",
    b: "echo no bugs here",
  });
  expect(stdout).toMatch(/^types$/m);
  expect(stdout).toMatch(/^tests$/m);
  expect(stdout).toMatch(/^no bugs here$/m);
  expect(stdout).not.toContain("npm run planted");
  expect(status).toBe(0);
});

it("fails when an example fails, and still runs the next one", () => {
  const { status, stdout } = run("verify", { a: "echo broken && exit 3", b: "echo next" });
  expect(stdout).toMatch(/^next$/m);
  expect(status).toBe(1);
});

it("passes when no example has a warning about a planted bug", () => {
  const { status, stdout } = run("planted", {
    a: "echo Planted bugs: 3 tried",
    b: "echo note src/a.ts:1",
  });
  expect(stdout).toContain("Planted bugs: 3 tried");
  expect(stdout).toContain("note src/a.ts:1");
  expect(status).toBe(0);
});

it.each([
  "warning E_PLANTED_BUG src/a.ts:1: no test notices this",
  "warning E_PLANTED_TEST tests/a.test.ts fails in a copy",
  "warning E_PLANTED_UNSTABLE src/a.ts:1: two runs differ",
])("fails on %s, although npm run planted passes", (warning) => {
  const { status, stderr } = run("planted", { a: `echo '${warning}'`, b: "echo fine" });
  expect(stderr).toContain(warning);
  expect(status).toBe(1);
});
