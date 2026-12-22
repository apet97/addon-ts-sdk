import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";

const script = resolve(import.meta.dirname, "../../scripts/verify-examples.mjs");

/** Run the script in a workspace with one package for each verify command. */
function verify(commands: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "verify-examples-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const names = Object.keys(commands);
  writeFileSync(join(root, "package.json"), JSON.stringify({ private: true, workspaces: names }));
  for (const name of names) {
    mkdirSync(join(root, name));
    writeFileSync(
      join(root, name, "package.json"),
      JSON.stringify({ name, version: "1.0.0", scripts: { verify: commands[name] } }),
    );
  }
  return spawnSync(process.execPath, [script, ...names.flatMap((name) => ["-w", name])], {
    cwd: root,
    encoding: "utf8",
  });
}

it("passes when each example passes without a warning about a planted bug", () => {
  const { status, stdout } = verify({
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
])("fails on %s, although npm run verify passes", (warning) => {
  const { status, stderr } = verify({ a: `echo '${warning}'`, b: "echo fine" });
  expect(stderr).toContain(warning);
  expect(status).toBe(1);
});

it("fails when an example fails", () => {
  expect(verify({ a: "exit 3", b: "echo fine" }).status).toBe(1);
});
