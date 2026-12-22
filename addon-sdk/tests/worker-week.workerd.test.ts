import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { generated, handlerFile, readinessTimeoutMs } from "./readiness-projects";

const DAY = 86_400_000;
const spec = {
  specVersion: 2,
  key: "worker-week",
  name: "Worker week",
  runtime: "worker",
  store: "d1",
  outside: { chat: { address: { url: "https://chat.example" }, sends: ["one word"] } },
  jobs: { remind: { concurrency: "one-per-workspace", every: "hour" } },
} as const;

/** Runs the generated test of the built Worker, whose job has this code. */
async function signedTest(body: string) {
  const { directory, at } = await generated(spec);
  await writeFile(at("src/handlers/jobs.remind.ts"), handlerFile("Job", "jobs.remind", body));
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
    { cwd: directory, encoding: "utf8" },
  );
  return { status, output: stdout + stderr };
}
const early = `if (ctx.now() < ${Date.now() + DAY}) return { sent: 0 };`;

it(
  "runs a scheduled job of a built Worker at each time of a week, not only now",
  async () => {
    const broken = await signedTest(`${early} throw new Error("Tomorrow never works.");`);
    expect(broken.status, broken.output).not.toBe(0);
    expect(broken.output).toMatch(/remind on \w+day [\d-]+ [\d:]+ UTC: failed, The job failed\./);
    // The table of the runs never has the text of an error, but the log line of the Worker does.
    expect(broken.output).toContain("Tomorrow never works.");

    const idle = await signedTest("return { sent: 0 };");
    expect(idle.status, idle.output).toBe(0);
    expect(idle.output).toMatch(/A week of remind: 56 × \{"sent":0\}, first on \w+day/);
    expect(idle.output).toContain("In this week no run sent anything to an outside service.");

    const busy = await signedTest(
      `${early} await ctx.outside.chat.fetch("/messages", { method: "POST" }); return { sent: 1 };`,
    );
    expect(busy.status, busy.output).toBe(0);
    expect(busy.output).toMatch(/× \{"sent":0\}, first on .*× \{"sent":1\}, first on/);
    expect(busy.output).not.toContain("no run sent anything");
  },
  readinessTimeoutMs,
);
