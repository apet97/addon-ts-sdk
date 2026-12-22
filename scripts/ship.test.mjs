// scripts/ship.sh against a disposable remote and a stand-in for the GitHub CLI.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = join(dirname(fileURLToPath(import.meta.url)), "ship.sh");

// The stand-in applies the caller's --jq filter with the real jq, so the script's own filters are what is tested.
const fakeGh = `#!/bin/sh
kind="$1 $2"; jq=""; log=0
[ -f "$GH_FIXTURE/newer" ] && [ "$kind" = "run view" ] && git -C "$(cat "$GH_FIXTURE/newer")" push --quiet origin HEAD:main 2>/dev/null
while [ $# -gt 0 ]; do case "$1" in --jq) jq="$2"; shift;; --log-failed) log=1;; esac; shift; done
case "$kind" in
  "run list") jq -r "$jq" "$GH_FIXTURE/list.json";;
  "run view") if [ "$log" = 1 ]; then cat "$GH_FIXTURE/log.txt"; else jq -r "$jq" "$GH_FIXTURE/view.json"; fi;;
  *) exit 1;;
esac
`;

function world(t) {
  const root = mkdtempSync(join(tmpdir(), "ship-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd, ...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  const bin = join(root, "bin");
  const fixture = join(root, "fixture");
  for (const dir of [bin, fixture]) mkdirSync(dir);
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  git(root, "clone", "--quiet", remote, work);
  git(work, "config", "user.email", "ship@example.invalid");
  git(work, "config", "user.name", "ship test");
  const commit = (cwd, name) => {
    writeFileSync(join(cwd, name), name);
    git(cwd, "add", name);
    git(cwd, "commit", "--quiet", "-m", name);
    return git(cwd, "rev-parse", "HEAD");
  };
  commit(work, "first");
  git(work, "push", "--quiet", "origin", "HEAD:main");
  git(work, "checkout", "--quiet", "-b", "work-branch");
  writeFileSync(join(bin, "gh"), fakeGh);
  chmodSync(join(bin, "gh"), 0o755);
  const fixtures = (list, view = {}, log = "") => {
    writeFileSync(
      join(fixture, "list.json"),
      JSON.stringify(list.map((run) => ({ headBranch: "main", ...run }))),
    );
    writeFileSync(join(fixture, "view.json"), JSON.stringify(view));
    writeFileSync(join(fixture, "log.txt"), log);
  };
  const ship = () =>
    spawnSync("sh", [script], {
      cwd: work,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GH_FIXTURE: fixture,
        SHIP_POLL_SECONDS: "0",
      },
    });
  return { git, remote, work, root, commit, fixtures, ship };
}

const green = [
  {
    databaseId: 1,
    status: "completed",
    conclusion: "success",
    workflowName: "CI",
  },
];

test("a green commit lands on main and on the branch", (t) => {
  const w = world(t);
  const sha = w.commit(w.work, "second");
  w.fixtures(green);
  const run = w.ship();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /every run of .* is green/);
  assert.equal(w.git(w.remote, "rev-parse", "main"), sha);
  assert.equal(w.git(w.remote, "rev-parse", "work-branch"), sha);
});

test("a green run of the same commit on another branch does not count", (t) => {
  const w = world(t);
  const sha = w.commit(w.work, "second");
  w.fixtures([{ ...green[0], headBranch: "integration" }]);
  const run = w.ship();
  assert.equal(run.status, 1);
  assert.doesNotMatch(run.stdout, /green/);
  assert.match(run.stderr, /GitHub lists no run for it/);
  assert.equal(w.git(w.remote, "rev-parse", "main"), sha);
});

test("a commit that does not contain origin/main is not pushed", (t) => {
  const w = world(t);
  const other = join(w.root, "other");
  w.git(w.root, "clone", "--quiet", w.remote, other);
  w.git(other, "config", "user.email", "ship@example.invalid");
  w.git(other, "config", "user.name", "ship test");
  const theirs = w.commit(other, "theirs");
  w.git(other, "push", "--quiet", "origin", "HEAD:main");
  w.commit(w.work, "mine");
  w.fixtures(green);
  const run = w.ship();
  assert.equal(run.status, 2);
  assert.match(run.stderr, /origin\/main is not an ancestor of HEAD/);
  assert.equal(w.git(w.remote, "rev-parse", "main"), theirs);
});

test("uncommitted changes stop the push", (t) => {
  const w = world(t);
  const before = w.git(w.remote, "rev-parse", "main");
  w.commit(w.work, "second");
  writeFileSync(join(w.work, "first"), "changed");
  w.fixtures(green);
  const run = w.ship();
  assert.equal(run.status, 2);
  assert.match(run.stderr, /commit or revert/);
  assert.equal(w.git(w.remote, "rev-parse", "main"), before);
});

test("a job that got no runner is reported with the rerun command", (t) => {
  const w = world(t);
  w.commit(w.work, "second");
  w.fixtures(
    [
      ...green,
      {
        databaseId: 7,
        status: "completed",
        conclusion: "cancelled",
        workflowName: "CI",
      },
    ],
    {
      workflowName: "CI",
      conclusion: "cancelled",
      jobs: [
        {
          name: "linux",
          conclusion: "success",
          steps: [{ name: "Test", conclusion: "success" }],
        },
        { name: "macos", conclusion: "cancelled", steps: [] },
      ],
    },
  );
  const run = w.ship();
  assert.equal(run.status, 1);
  assert.match(run.stdout, /CI run 7 is cancelled/);
  assert.match(run.stdout, /job macos: cancelled/);
  assert.match(run.stdout, /got no runner\. Rerun: gh run rerun 7 --failed/);
  assert.doesNotMatch(run.stdout, /Pages|ETARGET/);
});

test("a failed Pages deploy and a half-published dependency each get their own hint", (t) => {
  const w = world(t);
  w.commit(w.work, "second");
  w.fixtures(
    [
      {
        databaseId: 9,
        status: "completed",
        conclusion: "failure",
        workflowName: "Docs",
      },
    ],
    {
      workflowName: "Docs",
      conclusion: "failure",
      jobs: [
        {
          name: "deploy",
          conclusion: "failure",
          steps: [{ name: "Deploy to GitHub Pages", conclusion: "failure" }],
        },
      ],
    },
    "npm error code ETARGET\n",
  );
  const run = w.ship();
  assert.equal(run.status, 1);
  assert.match(run.stdout, /failed steps: Deploy to GitHub Pages/);
  assert.match(run.stdout, /gh workflow run docs\.yml --ref main/);
  assert.match(run.stdout, /ETARGET.*gh run rerun 9 --failed/);
  assert.doesNotMatch(run.stdout, /got no runner/);
});

test("a run that a newer push replaced says which commit to follow", (t) => {
  const w = world(t);
  w.commit(w.work, "second");
  w.fixtures(
    [
      ...green,
      {
        databaseId: 5,
        status: "completed",
        conclusion: "cancelled",
        workflowName: "Docs",
      },
    ],
    {
      workflowName: "Docs",
      conclusion: "cancelled",
      jobs: [
        {
          name: "deploy",
          conclusion: "cancelled",
          steps: [{ name: "Install", conclusion: "cancelled" }],
        },
      ],
    },
  );
  const other = join(w.root, "other");
  w.git(w.root, "clone", "--quiet", w.work, other);
  w.git(other, "remote", "set-url", "origin", w.remote);
  w.git(other, "config", "user.email", "ship@example.invalid");
  w.git(other, "config", "user.name", "ship test");
  const newer = w.commit(other, "third");
  writeFileSync(join(w.root, "fixture", "newer"), other);
  const run = w.ship();
  assert.equal(run.status, 1);
  assert.match(
    run.stdout,
    new RegExp(
      `a newer push to main replaced this run\\. Follow that commit: ${newer}`,
    ),
  );
});

test("an ordinary failure gets no hint", (t) => {
  const w = world(t);
  w.commit(w.work, "second");
  w.fixtures(
    [
      {
        databaseId: 3,
        status: "completed",
        conclusion: "failure",
        workflowName: "CI",
      },
    ],
    {
      workflowName: "CI",
      conclusion: "failure",
      jobs: [
        {
          name: "test",
          conclusion: "failure",
          steps: [{ name: "Test", conclusion: "failure" }],
        },
      ],
    },
    "AssertionError\n",
  );
  const run = w.ship();
  assert.equal(run.status, 1);
  assert.match(run.stdout, /job test: failure; failed steps: Test/);
  assert.doesNotMatch(run.stdout, /hint:/);
});
