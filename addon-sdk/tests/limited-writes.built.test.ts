import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { checkAddonReadiness } from "../../create-clockify-addon/src/index.mjs";
import { generated, handlerFile, readinessTimeoutMs } from "./readiness-projects";

const uses = ["tags.list", "tags.create"];
const spec = {
  specVersion: 2,
  key: "extra-tags",
  name: "Extra tags",
  runtime: "node",
  store: "sqlite",
  settings: {
    kind: "managed",
    tabs: [
      {
        id: "general",
        name: "General",
        settings: [{ id: "extra", name: "Extra tag", type: "TXT" }],
      },
    ],
  },
};

/** A loop that looks right. The error of the SDK has the field `statusCode`, so this one never waits. */
const ownLoop = `for (let attempt = 0; ; attempt++)
    try {
      return void (await create());
    } catch (error) {
      if ((error as { status?: number }).status !== 429 || attempt > 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }`;
const once = `const { status } = await writeOnce(create);
  if (status !== "applied") throw new Error("The tag is missing: " + status);`;
/** Create the tag of the setting when it is not there. */
const work = (send: string) => `const name = ctx.settings.extra || "Standard";
  if ((await listAll(ctx.clockify.tags.list)).some((tag) => tag.name === name)) return;
  const create = () => ctx.clockify.tags.create({ body: { name } });
  ${send}`;
const imports =
  'import { listAll, writeOnce } from "@apet97/clockify-addon-sdk/define";\nvoid writeOnce;\n';

const start = `const { status } = await ctx.jobs.start("tags");
  if (status === "refused") throw new Error("The tags are being made already.");`;

/**
 * What \`npm test\` and \`--ready\` say about an add-on that makes the tag in the settings event or in a job. The one with
 * the event has no job at all, so its database has no table of job runs.
 */
async function judged(send: string, place: "event" | "job") {
  const { directory, at } = await generated({
    ...spec,
    lifecycle: { settingsUpdated: place === "event" ? { uses } : {} },
    ...(place === "job" && { jobs: { tags: { uses } } }),
  });
  if (place === "job")
    await writeFile(
      at("src/handlers/jobs.tags.ts"),
      handlerFile("Job", "jobs.tags", work(send), imports),
    );
  await writeFile(
    at("src/handlers/lifecycle.settingsUpdated.ts"),
    place === "event"
      ? handlerFile("Lifecycle", "lifecycle.settingsUpdated", work(send), imports)
      : handlerFile("Lifecycle", "lifecycle.settingsUpdated", start),
  );
  const test = spawnSync(
    process.execPath,
    ["--import", "tsx", "--test", "tests/addon.e2e.test.ts"],
    {
      cwd: directory,
      encoding: "utf8",
    },
  );
  const { checks, ready } = await checkAddonReadiness({ directory, audit: false, planted: false });
  return {
    passes: test.status === 0,
    output: test.stdout + test.stderr,
    ready,
    check: checks.find(({ id }) => id === "settings.limited"),
  };
}

const lost =
  /The handler of SETTINGS_UPDATED never sent POST \/tags again .*ctx\.jobs\.start, .*writeOnce/;

for (const place of ["event", "job"] as const) {
  it(
    `fails npm test and --ready when a write of the settings ${place} never comes again after a 429`,
    async () => {
      const wrong = await judged(ownLoop, place);
      expect(wrong.output).toMatch(lost);
      expect(wrong.passes).toBe(false);
      expect(wrong.check).toMatchObject({ status: "fail", message: expect.stringMatching(lost) });
      expect(wrong.ready).toBe(false);
    },
    readinessTimeoutMs,
  );

  it(
    `passes both when the settings ${place} sends the write with writeOnce`,
    async () => {
      const right = await judged(once, place);
      expect(right.passes, right.output).toBe(true);
      expect(right.check).toMatchObject({ status: "pass" });
    },
    readinessTimeoutMs,
  );
}
