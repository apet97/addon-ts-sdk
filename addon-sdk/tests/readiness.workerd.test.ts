import { expect, it } from "vitest";
import {
  project,
  ready,
  readinessTimeoutMs,
  steadyWalk,
  writeHandlers,
} from "./readiness-projects";

it(
  "runs a Worker add-on on D1 in miniflare and starts its scheduled job",
  async () => {
    steadyWalk();
    // A copy of the spec is not `project`, so its handlers are written here.
    const worker = await ready({ ...project, runtime: "worker", store: "d1" }, writeHandlers);
    expect(worker.report.checks.filter((c) => c.status !== "pass").map((c) => c.id)).toEqual([
      "deployment",
      "listing",
      "tests.routes",
      // It reads no list with pages, and it sends no update.
      "lists.complete",
      // None of its requests writes to Clockify.
      "requests.limited",
      "webhooks.limited",
      // Its settings page is its own, so Clockify sends no event for it.
      "settings.limited",
      // Only admins can call its one action.
      "actions.access",
      "updates.kept",
      // The page shows only the workspace's own name.
      "names.escaped",
      "invariants",
      // No job sends a message.
      "jobs.messages",
    ]);
    expect(worker.found("deployment")?.message).toBe(
      "npm run deploy creates the D1 database and writes its ID to wrangler.toml. Keep the placeholder there until then.",
    );
    // The scheduled job stores rows of the workspace in D1, and removal deletes them, as on Node.
    expect(worker.found("lifecycle.cleanup")?.status).toBe("pass");
    expect(worker.found("jobs.schedules")?.status).toBe("pass");
    expect(worker.found("pages.people")?.status).toBe("pass");
    expect(worker.found("jobs.people")?.status).toBe("pass");
  },
  readinessTimeoutMs,
);
