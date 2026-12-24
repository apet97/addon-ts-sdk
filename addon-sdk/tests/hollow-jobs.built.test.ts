import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { generated, handlerFile, ready, readinessTimeoutMs } from "./readiness-projects";
import { noWorker } from "./node-needs";

type At = (name: string) => string;
const base = {
  specVersion: 2,
  key: "hollow-jobs",
  name: "Hollow jobs",
  runtime: "node",
  store: "sqlite",
} as const;
const uses = ["users.list"];
const daily = { concurrency: "one-per-workspace", every: "day", uses };
const readUsers = 'await ctx.clockify.users.list({ "page-size": 1 });';
const job = (name: string, body: string) => [
  `src/handlers/jobs.${name}.ts`,
  handlerFile("Job", `jobs.${name}`, body),
];
const installed = (body: string) => [
  "src/handlers/lifecycle.installed.ts",
  handlerFile("Lifecycle", "lifecycle.installed", body),
];
const write =
  (...files: string[][]) =>
  async (at: At) => {
    for (const [name, text] of files) await writeFile(at(name!), text!);
  };

it(
  "names each job that failed, did nothing or never started, and only those",
  async () => {
    const { found } = await ready(
      {
        ...base,
        webhooks: { projects: { events: "NEW_PROJECT" } },
        lifecycle: { installed: {} },
        jobs: {
          setup: { concurrency: "parallel", uses },
          sync: { concurrency: "parallel", uses },
          alpha: { concurrency: "parallel", every: "day", uses },
          beta: { concurrency: "parallel", every: "day", uses },
          never: { concurrency: "parallel", uses },
        },
      },
      write(
        installed('await ctx.jobs.start("setup");'),
        [
          "src/handlers/webhooks.projects.ts",
          handlerFile("Webhook", "webhooks.projects", 'await ctx.jobs.start("sync");'),
        ],
        job("setup", readUsers),
        job("sync", `${readUsers} throw new Error("The sync never works.");`),
        job("alpha", readUsers),
        // Nothing saved a rule, so this one returns at once, while the other job makes the same call.
        job("beta", `if (await ctx.storage.get("rules", "main")) ${readUsers}`),
        job("never", readUsers),
      ),
    );
    const { status, message } = found("jobs.work")!;
    expect(status).toBe("warn");
    expect(message.replace(/^.*needs: /, "")).toBe(
      "sync (it failed after webhook NEW_PROJECT), beta (it called none of users.list), never (nothing started it).",
    );
  },
  readinessTimeoutMs,
);

it(
  "fails a job that breaks after the action that starts it",
  async () => {
    const { report, found } = await ready(
      {
        ...base,
        actions: { start: { start: "sync", calledBy: "A script of the team calls it." } },
        jobs: { sync: { concurrency: "parallel", uses } },
      },
      write(job("sync", `${readUsers} throw new Error("The sync never works.");`)),
    );
    expect(report.ready).toBe(false);
    expect(found("jobs.work")).toMatchObject({
      status: "fail",
      message: "These jobs did not succeed: sync after POST /actions/start.",
    });
  },
  readinessTimeoutMs,
);

it(
  "holds more people and entries than one page, so the hourly job of a projection shows that it reads them all",
  async () => {
    const { report, found } = await ready({
      ...base,
      projections: { entries: { source: "timeEntries", running: true } },
    });
    expect(found("jobs.work")?.status).toBe("pass");
    expect(found("lists.complete")).toMatchObject({
      status: "pass",
      message: "The add-on read every list that it opened to the end.",
    });
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);
  },
  readinessTimeoutMs,
);

it(
  "accepts a scheduled job that only the installation started",
  async () => {
    const { report, found } = await ready(
      { ...base, lifecycle: { installed: {} }, jobs: { nightly: daily } },
      write(
        installed('await ctx.jobs.start("nightly", { subjectId: "nightly" });'),
        job("nightly", readUsers),
      ),
    );
    expect([found("jobs.schedules")?.status, found("jobs.work")?.status]).toEqual(["pass", "pass"]);
    expect(report.ready).toBe(true);
  },
  readinessTimeoutMs,
);

it.for(["node", "worker"] as const)(
  "lets scheduled jobs with one open run per workspace take turns on %s",
  { timeout: readinessTimeoutMs },
  async (runtime, { skip }) => {
    if (runtime === "worker" && noWorker) return skip(noWorker);
    const spec = {
      ...base,
      runtime,
      store: runtime === "node" ? "sqlite" : "d1",
      jobs: { alpha: daily, beta: daily },
    };
    // A run that takes some time still holds the place when the schedule comes to the next job.
    const slow = `await ctx.sleep(300); ${readUsers}`;
    const files = write(job("alpha", slow), job("beta", slow));
    const { directory, at } = await generated(spec);
    await files(at);
    const e2e = spawnSync(
      process.execPath,
      ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
      { cwd: directory, encoding: "utf8" },
    );
    expect(e2e.stdout + e2e.stderr).toContain("pass 1");
    const { found } = await ready(spec, files);
    expect(found("jobs.schedules")).toMatchObject({ status: "pass" });
    expect(found("jobs.work")).toMatchObject({ status: "pass" });
  },
);

it(
  "ends npm test for a scheduled job that goes on by design, and says what to do",
  async () => {
    const { directory, at } = await generated({
      ...base,
      jobs: { watch: { every: "5 minutes", uses } },
    });
    await writeFile(
      at("src/handlers/jobs.watch.ts"),
      handlerFile(
        "Job",
        "jobs.watch",
        `for (;;) {\n    ${readUsers}\n    await ctx.sleep(200);\n  }`,
      ),
    );
    const test = await readFile(at("tests/addon.e2e.test.ts"), "utf8");
    expect(test).toContain("jobLimitMs = 30_000");
    await writeFile(at("tests/addon.e2e.test.ts"), test.replace("30_000", "1_000"));
    const { status, stdout } = spawnSync(
      process.execPath,
      ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
      { cwd: directory, encoding: "utf8", timeout: 60_000 },
    );
    expect(status).toBe(1);
    expect(stdout).toContain(
      "The job watch did not end in time. Let each run end and store how far it came. The next run goes on, with every: minute at the soonest.",
    );
  },
  readinessTimeoutMs,
);
