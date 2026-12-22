// An agent can leave anything in its folder. What the runner measures and keeps of it must not end a paid run.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { emulatorGaps, keepSource, ownVerify } from "./evidence.mjs";
import { runCommand } from "./processes.mjs";

function folder(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "bench-evidence-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}
const project = (scripts) =>
  JSON.stringify({ name: "planted", version: "1.0.0", scripts });
/** The benchmark can itself be started with `npm run -s`, and npm hands that on to every npm below it. */
const env = { ...process.env, npm_config_loglevel: "silent" };
const limited = (timeoutMs) => (command, cwd) =>
  runCommand(command, { cwd, env, timeoutMs });

test("the project of a run is in its folder or directly below it, and a verify that hangs is ended at its limit", async (t) => {
  const dir = folder(t, {
    "package.json": project({ start: "npm --prefix addon start" }),
    "addon/package.json": project({
      verify: "npm run types && npm test",
      types: "node -e 0",
      test: "sleep 60",
    }),
    "broken/package.json": "{",
    "node_modules/tool/package.json": project({ verify: "exit 9" }),
    ".hidden/package.json": project({ verify: "exit 9" }),
    "docs/old/package.json": project({ verify: "exit 9" }),
  });
  const [only, ...more] = await ownVerify(
    dir,
    limited(5_000),
    join(dir, "verify.log"),
  );
  assert.deepEqual(more, []);
  const { ms, ...rest } = only;
  assert.ok(ms >= 5_000 && ms < 30_000, `${ms} ms`);
  assert.deepEqual(rest, {
    project: "addon",
    exitCode: null,
    timedOut: true,
    lastScript: "test",
    lastStep: "sleep 60",
  });
});

test("a source keeps its links and leaves out packages, built files and what cannot be copied", async (t) => {
  const dir = folder(t, {
    "addon/src/index.ts": "",
    "addon/dist/index.js": "",
    "addon/node_modules/tool/index.js": "",
    "docs/marketplace/index.md": "",
    "docs/notes.md": "",
  });
  const socket = createServer().listen(join(dir, "addon/a.sock"));
  await new Promise((done) => socket.once("listening", done));
  t.after(() => socket.close());
  symlinkSync("src/index.ts", join(dir, "addon/link.ts"));
  const to = join(folder(t, {}), "source");
  keepSource(dir, to);
  assert.deepEqual(readdirSync(to, { recursive: true }).sort(), [
    "addon",
    "addon/link.ts",
    "addon/src",
    "addon/src/index.ts",
    "docs",
    "docs/notes.md",
  ]);
  assert.equal(readlinkSync(join(to, "addon/link.ts")), "src/index.ts");
});

test("a question that the twin refused twice is one gap, whatever else the request held", (t) => {
  const line = (more) =>
    JSON.stringify({
      operation: "tags.list",
      parameter: "query.sort",
      reason: "No recording.",
      ...more,
    });
  const dir = folder(t, {
    "gaps.jsonl": [
      line({ query: ["sort"] }),
      line({ query: ["page", "sort"] }),
      line({ parameter: null }),
      "",
    ].join("\n"),
  });
  assert.deepEqual(
    emulatorGaps(join(dir, "gaps.jsonl")).map(({ operation, parameter }) => [
      operation,
      parameter,
    ]),
    [
      ["tags.list", "query.sort"],
      ["tags.list", null],
    ],
  );
  assert.deepEqual(emulatorGaps(join(dir, "none.jsonl")), []);
});
