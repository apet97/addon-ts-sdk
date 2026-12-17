import { readFile, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { project, ready, readinessTimeoutMs } from "./readiness-projects";

it(
  "runs a Node add-on on the built SDK in the emulator and passes every runtime check",
  async () => {
    const node = await ready(project);
    expect(node.status).toEqual({
      spec: "pass",
      "source.hosts": "pass",
      "source.secrets": "pass",
      "source.logging": "pass",
      "source.ids": "pass",
      plan: "pass",
      storage: "pass",
      deployment: "pass",
      listing: "warn",
      manifest: "pass",
      hsts: "pass",
      "auth.unsigned": "pass",
      "lifecycle.installed": "pass",
      "auth.foreign": "pass",
      "components.render": "pass",
      "components.headers": "pass",
      "components.access": "pass",
      webhooks: "pass",
      "jobs.schedules": "pass",
      "lifecycle.deleted": "pass",
      "logs.redacted": "pass",
      errors: "pass",
    });
    expect(node.report.ready).toBe(true);
  },
  readinessTimeoutMs,
);

it(
  "says how the add-on process stopped and shows its first error lines without Node warnings",
  async () => {
    const stop = async (code: string) => {
      const { report, found } = await ready(project, async (at) => {
        const handler = at("src/handlers/components.audit.ts");
        await writeFile(handler, code + (await readFile(handler, "utf8")));
      });
      expect(report.ready).toBe(false);
      return found("runtime");
    };
    const intro =
      "before the runtime checks finished. Run npm install, then npm run verify. Its stderr:";
    expect(await stop('throw new Error("Startup failed.");\n')).toEqual({
      id: "runtime",
      status: "fail",
      message: `The add-on process exited with code 1 ${intro} Error: Startup failed. at <anonymous> (./src/handlers/components.audit.ts:1:7)`,
    });
    expect(
      await stop(
        'console.error("(node:1) ExperimentalWarning: SQLite is an experimental feature");\nconsole.error("Missing ADDON_KEY.");\nprocess.exit(3);\n',
      ),
    ).toEqual({
      id: "runtime",
      status: "fail",
      message: `The add-on process exited with code 3 ${intro} Missing ADDON_KEY.`,
    });
  },
  readinessTimeoutMs,
);
