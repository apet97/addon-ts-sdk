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
  readlinkSync,
  renameSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

test("pair verification binds both builds to clean sources, CI and the actual packages", async (t) => {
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
  write(join(c, "wrapper/generated/committed.ts"), "committed\n");
  git("init", "-q");
  git("add", ".");
  git("add", "-f", "wrapper/generated/committed.ts");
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
  const pinStep = readFileSync(
    fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url)),
    "utf8",
  ).match(/^ {6}- name: Read the clockify-ts-sdk pin\n(?: {8}.*\n)+/m)[0];
  const workflowFile = (name) =>
    write(
      join(a, ".github/workflows", name + ".yml"),
      "jobs:\n  build:\n    steps:\n" +
        pinStep +
        step +
        "          path: clockify-ts-sdk\n          repository: apet97/clockify-ts-sdk\n          ref: ${{ steps.sdk-pin.outputs.ref }}\n",
    );
  const pin = (sha = head) =>
    write(join(a, ".clockify-ts-sdk-ref"), sha + "\n");
  workflowFile("ci");
  workflowFile("workers-compat");
  pin();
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
  pin("main");
  run(/must hold one 40-character/);
  pin("0".repeat(40));
  run(/does not know commit 0{40}/);
  // A pin behind the paired HEAD stays valid after the SDK moves ahead of it.
  write(join(c, "later.txt"), "later\n");
  git("add", "later.txt");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "later",
  );
  const later = git("rev-parse", "HEAD");
  pin(head);
  run(/does not match the recorded/);
  // ...but not a pin the paired HEAD does not contain.
  git("checkout", "-q", head);
  pin(later);
  run(new RegExp("not " + head + " or one of its ancestors"));
  git("checkout", "-q", "-");
  git("reset", "-q", "--hard", head);
  pin();
  const workflow = join(a, ".github/workflows/ci.yml");
  const valid = readFileSync(workflow, "utf8");
  const stray = (repository) =>
    valid +
    step +
    "          repository: " +
    repository +
    "\n          ref: main\n";
  for (const [label, body] of [
    ...["$GITHUB_ENV", "${{ github.env }}", "${{ github[ 'env' ] }}"].map(
      (file) => [
        "environment write through " + file,
        valid.replace(
          step,
          `      - run: echo "CLOCKIFY_TS""_SDK_REF=main" >> "${file}"\n` +
            step,
        ),
      ],
    ),
    [
      "mixed-case checkout at same path",
      valid +
        step.replace("actions/checkout@", "Actions/Checkout@") +
        "          repository: fork/other\n          path: ./clockify-ts-sdk/\n",
    ],
    ["missing ref", valid.replace("ref:", "other:")],
    ["second checkout", stray("apet97/clockify-ts-sdk")],
    ["quoted with comment", stray("'apet97/clockify-ts-sdk' # second")],
    ["suffix", valid.replace(" }}", " }}-different")],
    [
      "workflow-level ref copy",
      "env:\n  CLOCKIFY_TS_SDK_REF: " + head + "\n" + valid,
    ],
    ["changed pin step", valid.replace("tr -d", "tr -cd")],
    [
      "pin step in another directory",
      valid.replace("working-directory: addon-ts-sdk", "working-directory: ."),
    ],
    [
      "pin step with env",
      valid.replace(
        "        id: sdk-pin\n",
        "        id: sdk-pin\n        env: { X: y }\n",
      ),
    ],
    ["checkout before the pin", valid.replace(pinStep, "") + pinStep],
    ["second pin step", valid.replace(pinStep, pinStep + pinStep)],
    [
      "runtime override",
      valid.replace(
        step,
        '      - run: echo "X=main" >> "$GITHUB_ENV"\n' + step,
      ),
    ],
    [
      "stray sdk-pin reference",
      valid + "      - run: echo ${{ steps.sdk-pin.outputs.ref }}\n",
    ],
    [
      "unrelated action",
      valid.replace("actions/checkout@v7", "unrelated/action@v1"),
    ],
    [
      "different repository at same path",
      stray("fork/other") + "          path: ./clockify-ts-sdk/\n",
    ],
    [
      "missing checkout at path",
      valid.replace("path: clockify-ts-sdk", "path: other"),
    ],
    ["null step", valid + "      - null\n"],
    ["non-string repository", stray("2")],
  ]) {
    await t.test(label, () => {
      write(workflow, body);
      run(/Read \.clockify-ts-sdk-ref in one sdk-pin step/);
    });
  }
  await t.test("a second pinned copy can use different key order", () => {
    write(
      workflow,
      valid +
        step +
        "          ref: ${{ steps.sdk-pin.outputs.ref }}\n          repository: 'apet97/clockify-ts-sdk' # second\n          path: copy\n",
    );
    run();
  });
  workflowFile("ci");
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
  await t.test("a dangling link is left alone", () => {
    symlinkSync("missing", receipt);
    run(/Expected an attestation file/, "build");
    assert.equal(readlinkSync(receipt), "missing");
  });
  rmSync(receipt, { force: true });
  run(null, "build");
  run();
  assert.equal(readFileSync(abandoned, "utf8"), "old");
  await t.test(
    "an archive cannot reuse a build attestation without Git metadata",
    () => {
      const archive = join(home, "metadata");
      renameSync(join(c, ".git"), archive);
      try {
        for (const mode of ["check", "build"])
          run(/checkout with Git metadata/, mode);
        assert.equal(readFileSync(receipt, "utf8"), proof);
      } finally {
        renameSync(archive, join(c, ".git"));
      }
    },
  );
  const linked = join(deps, "clockify115-sdk");
  rmSync(linked);
  symlinkSync(join(c, "testkit"), linked, "dir");
  run(/link/i);
});
