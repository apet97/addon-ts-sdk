import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test("the live process refuses missing or mismatched workspace identity before storage or listening", (t) => {
  const root = mkdtempSync(join(tmpdir(), "harness-workspace-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "addon");
  cpSync("scripts/harness", join(cwd, "scripts/harness"), { recursive: true });
  symlinkSync(resolve("node_modules"), join(cwd, "node_modules"), "dir");
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  writeFileSync(
    join(cwd, "deny-listen.mjs"),
    `
    import {Server} from "node:net";
    import {writeFileSync} from "node:fs";
    Server.prototype.listen = function () {
      writeFileSync("listened", "");
      throw new Error("Unexpected listener");
    };
  `,
  );
  for (const id of ["", "000000000000000000000001"]) {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--import",
        "./deny-listen.mjs",
        "scripts/harness/serve.ts",
      ],
      {
        cwd,
        env: { CLOCKIFY_DEV_WORKSPACE_ID: id },
        input: "",
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), "Developer workspace mismatch");
    assert.equal(result.stdout, "");
    assert.equal(existsSync(join(root, ".local")), false);
    assert.equal(existsSync(join(cwd, "listened")), false);
  }
});
