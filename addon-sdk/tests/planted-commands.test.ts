import { rm } from "node:fs/promises";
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
const missed = "dayIn reads the period one day early";

it(
  "a bug that no test notices makes --ready and the workflow's verify fail, while npm run verify only warns",
  { timeout: 600_000 },
  async () => {
    const directory = await lazyProject({ "views.lastWeek": handler }, smallSpec);
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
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
