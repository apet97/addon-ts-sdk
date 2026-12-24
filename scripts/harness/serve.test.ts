import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";

/** A copy of the harness in a checkout without neighbours. */
function checkout(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "harness-serve-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "addon");
  cpSync("scripts/harness", join(cwd, "scripts/harness"), { recursive: true });
  symlinkSync(resolve("node_modules"), join(cwd, "node_modules"), "dir");
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  return { root, cwd };
}

test("the live process refuses missing or mismatched workspace identity before storage or listening", (t) => {
  const { root, cwd } = checkout(t);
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

test("a clone without neighbours keeps a receipt beside the token store", (t) => {
  const { root, cwd } = checkout(t);
  // serve.ts opens the store before it listens, and saves at the end of the observation.
  writeFileSync(
    join(cwd, "observe.ts"),
    `
    import { fileURLToPath } from "node:url";
    import { pin, saveReceipt, storageFolder } from "./scripts/harness/receipt.ts";
    import { openVault } from "./scripts/harness/vault.ts";
    const vault = await openVault(fileURLToPath(storageFolder));
    saveReceipt({ ...pin, status: "blocked", workspaceMatch: null, at: 1, reason: "sign-in-required" });
    vault.close();
  `,
  );
  const run = (file: string) =>
    spawnSync(process.execPath, ["--import", "tsx", file], {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
    });
  const saved = run("observe.ts");
  assert.equal(saved.status, 0, saved.stderr);
  const read = run("scripts/harness/receipt.ts");
  assert.equal(read.stdout.trim(), "Developer observation blocked");
  assert.equal(read.status, 2);
  assert.deepEqual(readdirSync(root).sort(), [".local", "addon"]);
  const receipt = join(root, ".local/harness/receipt.json");
  assert.equal(statSync(receipt).mode & 0o777, 0o600);
});
