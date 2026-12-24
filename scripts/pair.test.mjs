import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
} from "node:fs";
import { join, dirname, sep } from "node:path";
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
  // The paired checkout is installed: a build does not run npm ci in it.
  mkdirSync(join(c, "node_modules"));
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
  // The steps of the real workflow that give a job its SDK.
  const ci = readFileSync(
    fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url)),
    "utf8",
  );
  const [restore, install, save] = [
    "Restore the built Clockify SDK",
    "Install dependencies and the pinned Clockify SDK",
    "Save the built Clockify SDK",
  ].map(
    (name) =>
      ci.match(new RegExp(`^ {6}- name: ${name}\\n(?: {8}.*\\n)+`, "m"))[0],
  );
  const job = (...steps) => "jobs:\n  build:\n    steps:\n" + steps.join("");
  const workflowFile = (name) =>
    write(
      join(a, ".github/workflows", name + ".yml"),
      job(restore, install, save),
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
  // The build would stop on such a checkout after it has deleted the old one.
  run(new RegExp("not " + head + " or one of its ancestors"), "setup");
  git("checkout", "-q", "-");
  git("reset", "-q", "--hard", head);
  pin();
  const workflow = join(a, ".github/workflows/ci.yml");
  const valid = readFileSync(workflow, "utf8");
  const checkout = (repository, path = "") =>
    valid + step + "          repository: " + repository + "\n" + path;
  const refused = /run npm run local:setup and save the cache/;
  for (const [label, body] of [
    ...["$GITHUB_ENV", "${{ github.env }}", "${{ github[ 'env' ] }}"].map(
      (file) => [
        "environment write before the setup through " + file,
        valid.replace(
          install,
          `      - run: echo "CLOCKIFY_TS""_SDK_DIR=/elsewhere" >> "${file}"\n` +
            install,
        ),
      ],
    ),
    [
      "workflow-level checkout folder",
      "env:\n  CLOCKIFY_TS_SDK_DIR: /elsewhere\n" + valid,
    ],
    [
      "workflow-level copy of the pin",
      "env:\n  CLOCKIFY_TS_SDK_REF: " + head + "\n" + valid,
    ],
    ["checkout of the SDK", checkout("apet97/clockify-ts-sdk")],
    [
      "quoted with comment",
      checkout("'apet97/clockify-ts-sdk' # beside this one"),
    ],
    [
      "mixed-case checkout of another repository at the sibling path",
      valid +
        step.replace("actions/checkout@", "Actions/Checkout@") +
        "          repository: fork/other\n          path: ./clockify-ts-sdk/\n",
    ],
    ["non-string repository", checkout("2")],
    ["no setup", valid.replace("npm run local:setup", "npm run build")],
    ["setup before the restore", job(install, restore, save)],
    ["setup after the save", job(restore, save, install)],
    ["second setup", job(restore, install, install, save)],
    ["no save", job(restore, install)],
    ["save without its condition", valid.replace(/^ {8}if: .*\n/m, "")],
    [
      "cache key without the pin",
      valid.replace(
        "hashFiles('addon-ts-sdk/.clockify-ts-sdk-ref')",
        "github.sha",
      ),
    ],
    [
      "cache key without the runner OS",
      valid.replace("${{ runner.os }}", "any"),
    ],
    [
      "cache of another folder",
      valid.replace("path: addon-ts-sdk/.sdk\n", "path: addon-ts-sdk\n"),
    ],
    [
      "second job without the setup",
      valid + "  other:\n    steps:\n      - run: npm test\n",
    ],
    ["null step", valid + "      - null\n"],
    ["no jobs", "on: push\n"],
  ]) {
    await t.test(label, () => {
      assert.notEqual(body, valid);
      write(workflow, body);
      run(refused);
    });
  }
  await t.test("later steps are free", () => {
    write(
      workflow,
      checkout("fork/other", "          path: other\n") +
        '      - run: echo "X=y" >> "$GITHUB_ENV"\n',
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

test("local:setup fetches, builds and links the pinned SDK in a fresh clone with no sibling", (t) => {
  const repo = fileURLToPath(new URL("..", import.meta.url));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "sdk-setup-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const clone = join(home, "work/addon-ts-sdk");
  const remote = join(home, "remote");
  const write = (name, data) => {
    mkdirSync(dirname(name), { recursive: true });
    writeFileSync(name, data);
  };
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  // The clone holds what a fresh clone of this working tree holds: no node_modules, no build.
  for (const file of git(
    repo,
    "ls-files",
    "-co",
    "--exclude-standard",
    "-z",
  ).split("\0")) {
    if (!file || !existsSync(join(repo, file))) continue;
    mkdirSync(dirname(join(clone, file)), { recursive: true });
    copyFileSync(join(repo, file), join(clone, file));
  }

  // A stand-in for the SDK repository on GitHub: the same commands build it, in a second.
  const makefile = (label, recipe = "") =>
    "sdk-wrapper-build:\n\tmkdir -p wrapper/src wrapper/generated wrapper/dist/esm\n" +
    "\techo source >wrapper/src/index.ts\n\techo version >wrapper/generated/version.ts\n" +
    `\techo 'export const built = "${label}";' >wrapper/dist/esm/index.js\n${recipe}`;
  write(
    join(remote, ".gitignore"),
    "node_modules/\ndist/\n/wrapper/src/\n/wrapper/generated/\n",
  );
  write(
    join(remote, "package.json"),
    JSON.stringify({ private: true, workspaces: ["wrapper", "testkit"] }),
  );
  write(
    join(remote, "wrapper/package.json"),
    JSON.stringify({
      name: "@apet97/clockify115-sdk",
      version: "1.0.0",
      type: "module",
      exports: "./dist/esm/index.js",
    }),
  );
  write(
    join(remote, "testkit/package.json"),
    JSON.stringify({
      name: "@apet97/clockify115-testkit",
      version: "1.0.0",
      type: "module",
      exports: "./dist/index.mjs",
      scripts: {
        build:
          "mkdir -p dist && echo 'export const built = true;' >dist/index.mjs",
      },
    }),
  );
  execFileSync(
    "npm",
    ["install", "--package-lock-only", "--ignore-scripts", "--offline"],
    { cwd: remote, stdio: "ignore" },
  );
  git(remote, "init", "-q");
  git(remote, "config", "uploadpack.allowReachableSHA1InWant", "true");
  const commit = (label, recipe) => {
    write(join(remote, "Makefile"), makefile(label, recipe));
    git(remote, "add", "-A");
    git(
      remote,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      label,
    );
    return git(remote, "rev-parse", "HEAD");
  };
  const first = commit("first");
  const broken = commit("broken", "\tfalse\n");
  const second = commit("second");

  const env = {
    ...process.env,
    // Git reads the stand-in wherever a command names the SDK repository on GitHub.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${remote}.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/apet97/clockify-ts-sdk",
    npm_config_prefer_offline: "true",
    npm_config_audit: "false",
    npm_config_fund: "false",
  };
  delete env.CLOCKIFY_TS_SDK_DIR;
  const npm = (args, extra = {}) =>
    spawnSync("npm", args, {
      cwd: clone,
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  const pin = (sha) => write(join(clone, ".clockify-ts-sdk-ref"), sha + "\n");
  const setup = (extra) => {
    const result = npm(["run", "local:setup"], extra);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  };
  const linked = (pkg) =>
    realpathSync(join(clone, "node_modules/@apet97/clockify115-" + pkg));
  const imported = () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          'const [sdk, testkit] = await Promise.all([import("@apet97/clockify115-sdk"), import("@apet97/clockify115-testkit")]); console.log(JSON.stringify([sdk.built, testkit.built]));',
        ],
        { cwd: clone, encoding: "utf8" },
      ),
    );
  const fetchedAt = (sha) => {
    const store = join(clone, ".sdk", sha) + sep;
    for (const [pkg, folder] of [
      ["sdk", "wrapper"],
      ["testkit", "testkit"],
    ]) {
      const target = linked(pkg);
      assert.ok(target.startsWith(store), `${pkg} resolves to ${target}`);
      assert.equal(target.split(sep).pop(), folder);
      assert.equal(git(dirname(target), "rev-parse", "HEAD"), sha);
    }
    assert.deepEqual(readdirSync(join(clone, ".sdk")), [sha]);
  };
  const state = () =>
    [".sdk", "node_modules/@apet97"].flatMap((base) =>
      readdirSync(join(clone, base), { recursive: true })
        .sort()
        .map((name) => {
          const info = lstatSync(join(clone, base, name));
          return [
            join(base, name),
            info.ino,
            info.mtimeMs,
            info.size,
            info.isSymbolicLink() ? readlinkSync(join(clone, base, name)) : "",
          ].join(" ");
        }),
    );

  pin(first);
  const install = npm(["ci"]);
  assert.equal(install.status, 0, install.stderr);
  assert.match(setup(), /fetched mode.*no sibling checkout/s);
  fetchedAt(first);
  assert.deepEqual(imported(), ["first", true]);
  // Git does not see the fetched SDK.
  git(repo, "check-ignore", "-q", ".sdk/" + first);

  const before = state();
  assert.match(setup(), /current/);
  assert.deepEqual(state(), before);

  // pair:check names the mode. In the fetched mode it checks the links, the commit and the record.
  const check = (failure, extra) => {
    const result = npm(["run", "pair:check"], extra);
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    assert.match(failure ? result.stderr : result.stdout, failure ?? /mode/);
    return result.stdout;
  };
  assert.match(check(), new RegExp("fetched mode[^]*" + first));
  assert.deepEqual(state(), before);
  const link = join(clone, "node_modules/@apet97/clockify115-sdk");
  const target = readlinkSync(link);
  rmSync(link);
  symlinkSync(target.replace(/wrapper$/, "testkit"), link);
  check(/link/i);
  rmSync(link);
  symlinkSync(target, link);
  const record = join(clone, ".sdk", first, "build.json");
  const recorded = readFileSync(record, "utf8");
  write(record, recorded.replace(first, second));
  check(/does not match the recorded/);
  write(record, recorded);
  check();
  const checkout = dirname(linked("sdk"));
  git(checkout, "fetch", "-q", remote, second);
  git(checkout, "checkout", "-q", "--detach", "FETCH_HEAD");
  check(/not at the pin/);
  // pair:build repairs the fetched SDK as local:setup does.
  const repair = npm(["run", "pair:build"]);
  assert.equal(repair.status, 0, repair.stderr);
  assert.match(repair.stdout, /fetched mode/);
  fetchedAt(first);
  check();

  // A fetch or build that stopped leaves a temporary folder. A failed build leaves nothing to link.
  write(join(clone, ".sdk/tmp-abandoned/Makefile"), "stopped");
  pin(broken);
  assert.equal(npm(["run", "local:setup"]).status, 1);
  assert.deepEqual(readdirSync(join(clone, ".sdk")), []);

  // The pin moved: the build of the old pin is gone and the new one is linked.
  pin(second);
  setup();
  fetchedAt(second);
  assert.deepEqual(imported(), ["second", true]);

  // A build that no longer matches its record is fetched and built again.
  const output = join(linked("sdk"), "dist/esm/index.js");
  write(output, 'export const built = "edited";');
  assert.match(setup(), /record/);
  fetchedAt(second);
  assert.deepEqual(imported(), ["second", true]);
  rmSync(join(linked("testkit"), "dist"), { recursive: true });
  setup();
  assert.deepEqual(imported(), ["second", true]);

  // A sibling checkout comes before the fetch, and CLOCKIFY_TS_SDK_DIR before the sibling.
  const sibling = join(home, "work/clockify-ts-sdk");
  const named = join(home, "named");
  for (const checkout of [sibling, named])
    git(home, "clone", "-q", remote, checkout);
  assert.match(setup(), /paired mode.*sibling checkout/s);
  assert.equal(linked("sdk"), join(sibling, "wrapper"));
  assert.equal(linked("testkit"), join(sibling, "testkit"));
  assert.deepEqual(imported(), ["second", true]);
  assert.match(
    setup({ CLOCKIFY_TS_SDK_DIR: named }),
    /paired mode.*CLOCKIFY_TS_SDK_DIR/s,
  );
  assert.equal(linked("sdk"), join(named, "wrapper"));
  assert.equal(linked("testkit"), join(named, "testkit"));

  // The paired checks hold for either paired checkout, and for a sibling that is a link.
  const paired = { CLOCKIFY_TS_SDK_DIR: named };
  check(/No build attestation/, paired);
  // Nothing shows that this build belongs to its sources, so the last line names the repair and not "Ready".
  const last = (output) =>
    output
      .trim()
      .split(/\n(?=\S)/)
      .at(-1);
  assert.match(last(setup(paired)), /^Not ready.*npm run pair:build/);
  assert.equal(npm(["run", "pair:build"], paired).status, 0);
  assert.match(check(null, paired), new RegExp("paired mode[^]*" + second));
  assert.match(last(setup(paired)), /^Ready\. Run npm run build/);
  assert.doesNotMatch(setup(paired), /npm run pair:build/);
  // The checkout moved after its build.
  write(join(named, "wrapper/src/index.ts"), "changed");
  assert.match(last(setup(paired)), /^Not ready.*npm run pair:build/);
  assert.equal(npm(["run", "pair:build"], paired).status, 0);
  rmSync(sibling, { recursive: true });
  symlinkSync(named, sibling);
  assert.match(check(), /paired mode.*sibling checkout/s);
});
