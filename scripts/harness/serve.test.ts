import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("the live process refuses missing or mismatched workspace identity before storage or listening", () => {
  for (const id of ["", "000000000000000000000001"]) {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/harness/serve.ts"],
      {
        env: { CLOCKIFY_DEV_WORKSPACE_ID: id },
        input: "",
        encoding: "utf8",
        timeout: 10000,
      },
    );
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), "Developer workspace mismatch");
    assert.equal(result.stdout, "");
  }
});
