import { spawnSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { checkAddonReadiness, verifyAddon } from "create-clockify-addon";
import { lazyProject } from "./lazy-addon";

/**
 * It has one place for a bug, and no test notices that bug. Each such bug costs several runs of the tests, and both
 * commands try every bug, so a second one would only cost time. planted-audit.test.ts tries many.
 */
const handler = `import { json } from "@apet97/clockify-addon-sdk/define";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"views.lastWeek"> = (ctx) =>
  Promise.resolve(json({ users: [], day: dayIn(ctx.now(), "UTC") }));
export default handler;
`;
/** The same view, without the operations and the choices that only the large handler of lazy-addon.ts needs. */
const smallSpec = {
  views: { lastWeek: { path: "/api/last-week", accessLevel: "ADMINS" } },
  decisions: {
    "period.timeZone": { choice: "fixed", by: "answered" },
    "period.weekStart": { choice: "monday", by: "answered" },
    "people.viewers": { choice: "admins", by: "answered" },
  },
};
const creator = resolve(
  import.meta.dirname,
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
);
const missed = "dayIn reads the period one day early";

it(
  "a bug that no test notices makes --ready, the workflow's verify and npm run verify fail",
  { timeout: 600_000 },
  async () => {
    const directory = await lazyProject({ "views.lastWeek": handler }, smallSpec);
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    // The last step of npm run verify, with more than its 60 s, which a busy machine needs before it tries the first bug.
    // In the workflow it ends with 0, and the check `planted` there gives the verdict.
    const step = [creator, directory, "--planted", "--within", "240"];
    const { status, stdout } = spawnSync(process.execPath, step, { encoding: "utf8" });
    expect(status, stdout).toBe(1);
    expect(stdout).toMatch(new RegExp(`^error E_PLANTED_BUG .*${missed}`, "m"));
    // The generated tests can notice it. They had no answers to compare, so the command records them and shows them.
    const snapshot = resolve(directory, "tests/answers.test.ts.snapshot");
    const answers = await readFile(snapshot, "utf8");
    expect(stdout).toContain(answers.trim());
    expect(stdout).toMatch(/^note Read the answers above, .* Then run npm run verify again\.$/m);
    const again = spawnSync(process.execPath, step, { encoding: "utf8" });
    expect(again.status, again.stdout).toBe(0);
    expect(again.stdout).not.toContain("Read the answers");
    await rm(snapshot);
    const [ready, verified] = await Promise.all([
      checkAddonReadiness({ directory, audit: false }),
      verifyAddon({ directory, offline: false }),
    ]);
    const check = ready.checks.find(({ id }) => id === "planted");
    expect(check?.status).toBe("fail");
    expect(check?.message).toContain(missed);
    expect(ready.ready).toBe(false);
    const scripts = verified.checks.find(({ id }) => id === "verify");
    expect(scripts?.ok, scripts?.message).toBe(true);
    expect(verified.checks.find(({ id }) => id === "planted")).toMatchObject({
      ok: false,
      message: expect.stringContaining(missed) as string,
    });
    expect(verified.ok).toBe(false);
  },
);
