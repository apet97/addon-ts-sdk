import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { auditHandler, auditPage, project, ready, readinessTimeoutMs } from "./readiness-projects";

it(
  "runs a Worker add-on on D1 in miniflare and starts its scheduled job",
  async () => {
    // A copy of the spec is not `project`, so the audit page that calls workspaces.get is written here.
    const worker = await ready({ ...project, runtime: "worker", store: "d1" }, (at) =>
      writeFile(at(auditPage), auditHandler()),
    );
    expect(worker.report.checks.filter((c) => c.status !== "pass").map((c) => c.id)).toEqual([
      "deployment",
      "listing",
      "lifecycle.cleanup",
    ]);
    expect(worker.found("deployment")?.message).toBe(
      "Before deployment, replace the D1 database ID in wrangler.toml.",
    );
    // The spec has no add-on tables, as on Node.
    expect(worker.found("lifecycle.cleanup")?.status).toBe("skip");
    expect(worker.found("jobs.schedules")?.status).toBe("pass");
  },
  readinessTimeoutMs,
);
