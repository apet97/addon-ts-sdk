// What the runner keeps and measures of a run, shown on one real run with a planted agent. It needs no model, no sandbox
// and no built kit: the raw condition gets only packages from npm.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { runCommand } from "./processes.mjs";

const benchmark = join(import.meta.dirname, "..");
const TASK = "t12-my-day-local";

/** A wrong add-on: it has no view, asks the twin what no recording shows, and writes into its own folder when it starts. */
const WRONG_ADDON = `
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
writeFileSync("started.txt", "The grading has started this add-on.");
const manifest = {
  schemaVersion: "1.3", key: "planted", name: "Planted", baseUrl: process.env.ADDON_BASE_URL,
  minimalSubscriptionPlan: "ALL", scopes: ["TIME_ENTRY_READ"], webhooks: [],
  components: [{ type: "sidebar", accessLevel: "ADMINS", path: "/", label: "Planted" }],
  lifecycle: [{ type: "INSTALLED", path: "/installed" }],
};
createServer(async (req, res) => {
  if (req.url === "/manifest") return res.end(JSON.stringify(manifest));
  if (req.url !== "/installed") return res.writeHead(404).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  const { apiUrl, workspaceId, asUser, authToken } = JSON.parse(body);
  const list = apiUrl + "/v1/workspaces/" + workspaceId + "/user/" + asUser + "/time-entries?hydrated=maybe";
  for (let time = 1; time <= 2; time++) {
    const { status } = await fetch(list, { headers: { "x-addon-token": authToken } });
    console.log("planted: Clockify answered " + status);
  }
  res.end();
}).listen(process.env.PORT, "127.0.0.1");
`;

/** Repeat 1 builds the wrong add-on. Repeats 2 and 3 hand in the reference solution, the second one with a verify that fails. */
const AGENT = `
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const repeat = process.cwd().at(-1);
const project = JSON.parse(readFileSync("package.json", "utf8"));
if (repeat === "1") {
  writeFileSync("server.mjs", ${JSON.stringify(WRONG_ADDON)});
  // It passes only in the state that the agent left.
  writeFileSync("check.mjs", 'import { existsSync } from "node:fs"; process.exit(existsSync("started.txt") ? 1 : 0);');
  mkdirSync("dist");
  writeFileSync("dist/built.js", "");
  project.scripts = { start: "node server.mjs", verify: "node check.mjs" };
} else {
  cpSync(${JSON.stringify(join(benchmark, "solutions", TASK, "raw"))}, ".", { recursive: true });
  if (repeat === "2")
    Object.assign(project.scripts, { verify: "npm run types && npm run lint", types: "node -e 0", lint: "node -e 'process.exit(3)'" });
}
writeFileSync("package.json", JSON.stringify(project));
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0 }));
`;

let dir;
let out;
const run = (repeat) => join(out, "runs", `${TASK}__raw__r${repeat}`);
const result = (repeat) =>
  JSON.parse(readFileSync(join(run(repeat), "result.json"), "utf8"));
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "bench-run-"));
  out = join(dir, "out");
  writeFileSync(join(dir, "agent.mjs"), AGENT);
  const quoted = (text) => JSON.stringify(text);
  const ended = await runCommand(
    [
      process.execPath,
      join(benchmark, "run.mjs"),
      "--sandbox",
      "off",
      "--tasks",
      TASK,
      "--conditions",
      "raw",
      "--repeat",
      "3",
      "--jobs",
      "3",
      "--out",
      out,
      "--agent",
      `${process.execPath} ${join(dir, "agent.mjs")}`,
    ]
      .map(quoted)
      .join(" "),
    {
      cwd: dir,
      // With this variable of the present test run, the grader would skip its own tests.
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      timeoutMs: 300_000,
    },
  );
  assert.equal(ended.code, 0, ended.stderr);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("a failed run keeps the source that was graded and what its server printed", () => {
  assert.equal(result(1).status, "failed");
  // Without the packages, the built files and the documentation that the runner put there, and without what the graded add-on wrote.
  assert.deepEqual(readdirSync(join(run(1), "source")).sort(), [
    "README.md",
    "TASK.md",
    "check.mjs",
    "docs",
    "package.json",
    "server.mjs",
    "src",
    "tsconfig.json",
  ]);
  assert.deepEqual(readdirSync(join(run(1), "source/docs")), []);
  assert.equal(
    readFileSync(join(run(1), "source/server.mjs"), "utf8"),
    WRONG_ADDON,
  );
  assert.match(
    readFileSync(join(run(1), "server.log"), "utf8"),
    /planted: Clockify answered 501/,
  );
});

test("a refusal of the twin is named in the result, once, and marked in the table", () => {
  const [gap, ...more] = result(1).emulatorGaps;
  assert.deepEqual(more, []);
  assert.equal(gap.operation, "timeEntries.listForUser");
  assert.equal(gap.parameter, "query.hydrated");
  assert.match(gap.reason, /^No recording shows this list/);
  assert.deepEqual(result(3).emulatorGaps, []);
  const table = readFileSync(join(out, "results.md"), "utf8");
  assert.match(
    table,
    /^\| t12-my-day-local \| raw \| 1 \| failed, met an emulator gap \|/m,
  );
  assert.match(
    table,
    /^- t12-my-day-local \[raw #1\]: timeEntries\.listForUser \(query\.hydrated\): No recording shows/m,
  );
});

test("each project's own verify runs in the state that was graded, and the table counts the right projects that pass it", () => {
  const measured = (repeat) =>
    result(repeat).verify.map(({ ms, ...rest }) => {
      assert.equal(typeof ms, "number");
      return rest;
    });
  const common = { project: ".", timedOut: false };
  assert.deepEqual(measured(1), [
    {
      ...common,
      exitCode: 0,
      lastScript: "verify",
      lastStep: "node check.mjs",
    },
  ]);
  assert.equal(result(2).status, "passed");
  assert.deepEqual(measured(2), [
    {
      ...common,
      exitCode: 3,
      lastScript: "lint",
      lastStep: "node -e 'process.exit(3)'",
    },
  ]);
  assert.match(
    readFileSync(join(run(2), "verify.log"), "utf8"),
    /^> node -e 'process\.exit\(3\)'$/m,
  );
  assert.equal(result(3).status, "passed");
  assert.deepEqual(measured(3), []);
  assert.equal(existsSync(join(run(3), "verify.log")), false);
  const table = readFileSync(join(out, "results.md"), "utf8");
  for (const [repeat, cell] of [
    [1, "passed"],
    [2, "failed at `lint`"],
    [3, "none"],
  ])
    assert.match(
      table,
      new RegExp(
        `^\\| ${TASK} \\| raw \\| ${repeat} \\|.*\\| ${cell} \\|`,
        "m",
      ),
    );
  assert.match(
    table,
    /^- raw: 0 of 2 right projects pass their own `verify`; 1 has none\.$/m,
  );
});
