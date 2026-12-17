import { expect, it } from "vitest";
import { project, ready, readinessTimeoutMs } from "./readiness-projects";

it(
  "runs a Worker add-on on D1 in miniflare and starts its scheduled job",
  async () => {
    const worker = await ready({ ...project, runtime: "worker", store: "d1" });
    expect(worker.report.checks.filter((c) => c.status !== "pass").map((c) => c.id)).toEqual([
      "deployment",
      "listing",
    ]);
    expect(worker.found("deployment")?.message).toBe(
      "Before deployment, replace the D1 database ID in wrangler.toml.",
    );
    expect(worker.found("jobs.schedules")?.status).toBe("pass");
  },
  readinessTimeoutMs,
);
