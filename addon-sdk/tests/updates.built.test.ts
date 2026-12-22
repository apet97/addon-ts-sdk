import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { checkAddonReadiness } from "../../create-clockify-addon/src/index.mjs";
import {
  generated,
  handlerFile,
  project,
  readinessTimeoutMs,
  writeHandlers,
} from "./readiness-projects";

it(
  "fails --ready and the generated test when an update resets what its body leaves out",
  async () => {
    const { backfill } = project.jobs;
    const { directory, at } = await generated({
      ...project,
      minimalSubscriptionPlan: "PRO",
      jobs: { backfill: { ...backfill, uses: ["projects.list", "projects.update"] } },
    });
    await writeHandlers(at);
    const run = async (body: string) => {
      await writeFile(
        at("src/handlers/jobs.backfill.ts"),
        handlerFile(
          "Job",
          "jobs.backfill",
          `const [project] = await ctx.clockify.projects.list();
  // partial-update: this test looks at what the run shows
  await ctx.clockify.projects.update({ projectId: project!.id, body: ${body} });`,
          'import { projectUpdate } from "@apet97/clockify115-sdk/updates";\nvoid projectUpdate;\n',
        ),
      );
      const { checks, ready } = await checkAddonReadiness({
        directory,
        audit: false,
        planted: false,
      });
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
        { cwd: directory, encoding: "utf8" },
      );
      return {
        ready,
        kept: checks.find(({ id }) => id === "updates.kept"),
        test: { status, output: stdout + stderr },
      };
    };
    const right = await run('projectUpdate.body(project!, { name: "New name" })');
    expect(right.kept).toMatchObject({ status: "pass" });
    expect(right.test.status, right.test.output).toBe(0);
    const wrong = await run('{ name: "New name" }');
    const lost = /E_PARTIAL_UPDATE projects\.update changed billable from true to false/;
    expect(wrong.kept).toMatchObject({ status: "fail", message: expect.stringMatching(lost) });
    expect(wrong.ready).toBe(false);
    expect(wrong.test.status).not.toBe(0);
    expect(wrong.test.output).toMatch(lost);
  },
  readinessTimeoutMs,
);
