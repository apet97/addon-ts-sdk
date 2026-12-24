import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import {
  handlerFile,
  project,
  readinessTimeoutMs,
  ready,
  writeHandlers,
} from "./readiness-projects";

const memberships = `// first-page: one project is enough.
  const [first] = await ctx.clockify.projects.list({});
  // first-page: one person is enough.
  const [person] = await ctx.clockify.users.list({});
  await ctx.clockify.projects.setMembers({ projectId: first!.id!, userIds: [person!.id!] });`;

it(
  "names in --ready the answers and the webhook bodies that no recording shows, and stays ready",
  async () => {
    const { report, found } = await ready(
      {
        ...project,
        minimalSubscriptionPlan: "ENTERPRISE",
        webhooks: {
          ...project.webhooks,
          absences: { events: ["TIME_OFF_REQUEST_UPDATED", "NEW_TAG"] },
        },
        jobs: {
          backfill: {
            ...project.jobs.backfill,
            uses: ["projects.list", "projects.setMembers", "users.list"],
          },
        },
      },
      async (at) => {
        await writeHandlers(at);
        await writeFile(
          at("src/handlers/jobs.backfill.ts"),
          handlerFile("Job", "jobs.backfill", memberships),
        );
        await writeFile(
          at("src/handlers/webhooks.absences.ts"),
          handlerFile(
            "Webhook",
            "webhooks.absences",
            'await ctx.storage.put("seen", ctx.payload.id!, true);',
          ),
        );
      },
    );
    expect(found("twin.refusals")).toMatchObject({
      status: "pass",
      message:
        "The Clockify emulator refused no request of the add-on. In the runtime checks, the emulator answered these " +
        "operations from its behaviour model or by inference, not from a recording: projects.setMembers. Try them in a " +
        "real workspace.",
    });
    expect(found("webhooks.bodies")).toMatchObject({
      status: "warn",
      message: expect.stringMatching(
        /^No recording holds a body that Clockify sent for TIME_OFF_REQUEST_UPDATED, so /,
      ),
    });
    expect(report.checks.filter(({ status }) => status === "fail")).toEqual([]);
  },
  readinessTimeoutMs,
);
