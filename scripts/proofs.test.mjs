import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the proof list checks the promised npm scripts in the checkout", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "proofs-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("proofs.mjs", import.meta.url));
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  const run = () => {
    writeFileSync(join(cwd, "package.json"), JSON.stringify(pkg));
    return spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
  };
  const listed = run();
  assert.equal(listed.status, 0, listed.stderr);
  for (const [command, purpose] of Object.entries(pkg.proofs)) {
    assert.ok(listed.stdout.includes(`npm run ${command}  ${purpose}`));
  }
  pkg.proofs["proofs:check"] = " ";
  assert.match(run().stderr, /Missing purpose: proofs:check/);
  pkg.proofs["proofs:check"] = "Validate the list";
  delete pkg.scripts["proofs:check"];
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Missing npm script: proofs:check/);
  delete pkg.scripts;
  const empty = run();
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /Missing npm script: proofs:check/);
  pkg.proofs = {};
  assert.match(run().stderr, /No proofs declared/);
  delete pkg.proofs;
  assert.match(run().stderr, /No proofs declared/);
});
