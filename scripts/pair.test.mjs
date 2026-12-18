import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

test("pair verification binds both builds to clean sources, CI and the actual packages", (t) => {
  const home = mkdtempSync(join(tmpdir(), "sdk-pair-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const a = join(home, "addon-ts-sdk");
  const c = join(home, "clockify-ts-sdk");
  const write = (name, data) => {
    mkdirSync(dirname(name), { recursive: true });
    writeFileSync(name, data);
  };
  const git = (...args) =>
    execFileSync("git", args, { cwd: c, encoding: "utf8" }).trim();
  write(join(c, ".gitignore"), "dist/\n/wrapper/src/\n/wrapper/generated/\n");
  write(
    join(c, "Makefile"),
    "sdk-wrapper-build:\n\tmkdir -p wrapper/src wrapper/generated wrapper/dist/esm\n\techo source >wrapper/src/index.ts\n\techo version >wrapper/generated/version.ts\n\techo sdk >wrapper/dist/esm/index.js\n\tif [ -f ../addon-ts-sdk/block ]; then mkdir ../addon-ts-sdk/node_modules/.clockify-pair.json; fi\n",
  );
  write(
    join(c, "package.json"),
    JSON.stringify({ private: true, workspaces: ["testkit"] }),
  );
  const deps = join(a, "node_modules/@apet97");
  mkdirSync(deps, { recursive: true });
  for (const [pkg, dir] of [
    ["sdk", "wrapper"],
    ["testkit", "testkit"],
  ]) {
    const name = "@apet97/clockify115-" + pkg;
    write(
      join(c, dir, "package.json"),
      JSON.stringify({
        name,
        version: "1.0.0",
        scripts: { build: "mkdir -p dist && echo built >dist/index.mjs" },
      }),
    );
    symlinkSync(join(c, dir), join(deps, "clockify115-" + pkg), "dir");
  }
  git("init", "-q");
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  );
  const head = git("rev-parse", "HEAD");
  const step = "      - uses: actions/checkout@v7\n        with:\n";
  const pin = (name, sha = head) =>
    write(
      join(a, ".github/workflows", name + ".yml"),
      "env:\n  CLOCKIFY_TS_SDK_REF: " +
        sha +
        "\njobs:\n  build:\n    steps:\n" +
        step +
        "          repository: apet97/clockify-ts-sdk\n          ref: ${{ env.CLOCKIFY_TS_SDK_REF }}\n",
    );
  pin("ci");
  pin("workers-compat");
  const run = (failure, mode = "check") => {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("pair.mjs", import.meta.url)), mode],
      { cwd: a, encoding: "utf8" },
    );
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    if (failure) assert.match(result.stderr, failure);
    else assert.ok(result.stdout.includes(head));
  };
  run(/Missing tree wrapper\/src/);
  run(null, "build");
  run();
  const receipt = join(a, "node_modules/.clockify-pair.json");
  const proof = readFileSync(receipt, "utf8");
  rmSync(receipt);
  run(/No build attestation/);
  write(receipt, proof.replace(head, "0".repeat(40)));
  run(/does not match the recorded/);
  write(receipt, proof);
  for (const file of [
    "wrapper/dist/esm/index.js",
    "testkit/dist/index.mjs",
    "wrapper/src/index.ts",
    "wrapper/generated/version.ts",
  ]) {
    const path = join(c, file);
    const old = readFileSync(path);
    write(path, "stale");
    run(/does not match the recorded/);
    write(path, old);
  }
  const leftover = join(c, "wrapper/generated/old.ts");
  write(leftover, "stale");
  run(/Unexpected generated source/, "build");
  rmSync(leftover);
  run(null, "build");
  pin("ci", "0".repeat(40));
  run(/Pin one/);
  pin("workers-compat", "0".repeat(40));
  run(new RegExp("Pin both workflow checkouts to clockify-ts-sdk " + head));
  pin("workers-compat");
  pin("ci");
  const workflow = join(a, ".github/workflows/ci.yml");
  write(workflow, readFileSync(workflow, "utf8").replace("ref:", "other:"));
  run(/Use CLOCKIFY_TS_SDK_REF in both checkout steps/);
  pin("ci");
  const valid = readFileSync(workflow, "utf8");
  write(
    workflow,
    valid +
      step +
      "          repository: apet97/clockify-ts-sdk\n          ref: main\n",
  );
  run(/Use CLOCKIFY_TS_SDK_REF/);
  write(
    workflow,
    valid +
      step +
      "          repository: 'apet97/clockify-ts-sdk' # second job\n          ref: main\n",
  );
  run(/Use CLOCKIFY_TS_SDK_REF/);
  write(workflow, valid.replace(" }}", " }}-different"));
  run(/Use CLOCKIFY_TS_SDK_REF/);
  write(
    workflow,
    valid.replace(
      "    steps:",
      "    env: { CLOCKIFY_TS_SDK_REF: main }\n    steps:",
    ),
  );
  run(/Use CLOCKIFY_TS_SDK_REF/);
  write(workflow, valid + "        env: { CLOCKIFY_TS_SDK_REF: main }\n");
  run(/Use CLOCKIFY_TS_SDK_REF/);
  write(workflow, valid.replace("actions/checkout@v7", "unrelated/action@v1"));
  run(/Use CLOCKIFY_TS_SDK_REF/);
  write(
    workflow,
    valid +
      step +
      "          ref: ${{ env.CLOCKIFY_TS_SDK_REF }}\n          repository: 'apet97/clockify-ts-sdk' # additional checkout\n",
  );
  run();
  pin("ci");
  write(join(c, "local.ts"), "extra");
  run(/clean/);
  rmSync(join(c, "local.ts"));
  const source = join(c, "Makefile");
  const original = readFileSync(source);
  write(source, "changed");
  run(/clean/);
  run(/clean/, "build");
  write(source, original);
  run();
  const abandoned = receipt + ".abandoned";
  write(abandoned, "old");
  write(join(a, "block"), "");
  run(/rename/, "build");
  assert.deepEqual(
    readdirSync(dirname(receipt)).filter((x) =>
      x.startsWith(".clockify-pair.json."),
    ),
    [".clockify-pair.json.abandoned"],
  );
  run(/Expected an attestation file/, "build");
  rmSync(join(a, "block"));
  rmSync(receipt, { recursive: true });
  run(null, "build");
  run();
  assert.equal(readFileSync(abandoned, "utf8"), "old");
  const linked = join(deps, "clockify115-sdk");
  rmSync(linked);
  symlinkSync(join(c, "testkit"), linked, "dir");
  run(/link/i);
});
