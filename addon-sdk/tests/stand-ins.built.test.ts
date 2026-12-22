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
  "names in --ready a write that the project's own transport answers in place of the emulator",
  async () => {
    const { directory, at } = await generated({
      ...project,
      jobs: { backfill: { ...project.jobs.backfill, uses: ["clients.create"] } },
    });
    await writeHandlers(at);
    await writeFile(
      at("src/handlers/jobs.backfill.ts"),
      handlerFile(
        "Job",
        "jobs.backfill",
        "await ctx.clockify.clients.create({ name: `Client ${ctx.now()}` });",
      ),
    );
    await writeFile(
      at("tests/invariants.test.ts"),
      `import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInvariants, formatInvariantReport } from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";

test("the rules hold", async () => {
  const report = await checkInvariants({
    addon,
    env: { codec: tokenCodec(Buffer.alloc(32, 1).toString("base64")) },
    invariants: [{ name: "nothing breaks", check: (world) => world.compared(1, "a workspace") }],
    steps: [{ name: "the job runs", run: (world) => world.runSchedules() }],
    transport: async (request, next) =>
      request.method === "POST" ? Response.json({ id: "made" }, { status: 201 }) : next(request),
    runs: 1,
    faultRate: 0,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
`,
    );
    const { checks, ready } = await checkAddonReadiness({
      directory,
      audit: false,
      planted: false,
    });
    const found = (id: string) => checks.find((check) => check.id === id);
    expect(found("invariants")).toMatchObject({ status: "pass" });
    expect(found("twin.refusals")).toMatchObject({
      status: "warn",
      message: expect.stringMatching(
        /^The project's tests answer some writes of the add-on in place of the emulator, .* Send each on with next\(request\), or compare it with a real workspace\. E_TWIN_STAND_IN clients\.create \(POST \S+\/clients\): /,
      ),
    });
    expect(ready).toBe(true);
  },
  readinessTimeoutMs,
);
