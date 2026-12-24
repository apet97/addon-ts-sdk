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
/** The same loop with the right field. It waits up to 63 s in all, inside the request. */
const patientLoop = ownLoop.replaceAll("status", "statusCode");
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
    limited: checks.find(({ id }) => id === "requests.limited"),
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
      // A job may wait as long as Clockify asks.
      expect(right.limited).toMatchObject({ status: place === "event" ? "pass" : "skip" });
    },
    readinessTimeoutMs,
  );
}

/** What `--ready` says about an add-on that makes the tag of the request with `send`, in a webhook or an action. */
async function readyWith(send: string, place: "webhook" | "action") {
  const [type, id] =
    place === "webhook" ? ["Webhook", "webhooks.project"] : ["Action", "actions.tag"];
  const { directory, at } = await generated({
    specVersion: 2,
    key: "extra-tags",
    name: "Extra tags",
    runtime: "node",
    store: "sqlite",
    ...(place === "webhook"
      ? { webhooks: { project: { events: ["NEW_PROJECT"], uses } } }
      : { actions: { tag: { uses } } }),
  });
  const body = `const create = () => ctx.clockify.tags.create({ body: { name: "Tag " + crypto.randomUUID() } });
  ${send}${place === "action" ? "\n  return { made: true };" : ""}`;
  await writeFile(at(`src/handlers/${id}.ts`), handlerFile(type!, id!, body, imports));
  const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
  return checks.find((check) => check.id === "requests.limited");
}

it(
  "fails --ready when the settings event waits in a loop of its own until Clockify takes the write",
  async () => {
    const wrong = await judged(patientLoop, "event");
    // The write comes again after one refusal, so the check for a lost write has nothing to say.
    expect(wrong.check).toMatchObject({ status: "pass" });
    expect(wrong.limited).toMatchObject({
      status: "fail",
      message: expect.stringMatching(/SETTINGS_UPDATED \(\d+ s for POST \/tags, and it has 7 s\)/),
    });
    expect(wrong.ready).toBe(false);
  },
  readinessTimeoutMs,
);

it.for([
  ["webhook", /NEW_PROJECT \(\d+ s for POST \/tags, and it has 7 s\)/],
  ["action", /POST \/actions\/tag \(\d+ s for POST \/tags, and it has 25 s\)/],
] as const)(
  "fails --ready when a %s waits in a loop of its own, and passes writeOnce",
  { timeout: readinessTimeoutMs },
  async ([place, said]) => {
    const loop = patientLoop.replace(
      "return void (await create());",
      "await create();\n      break;",
    );
    expect(await readyWith(loop, place)).toMatchObject({
      status: "fail",
      message: expect.stringMatching(said),
    });
    expect(await readyWith(once, place)).toMatchObject({ status: "pass" });
  },
);

/** What `--ready` says about a webhook that marks each new project once, and sends the update with `send`. */
async function marking(send: string, repairs = false) {
  const calls = ["projects.get", "projects.update"];
  const { directory, at } = await generated({
    specVersion: 2,
    key: "marked-projects",
    name: "Marked projects",
    runtime: "node",
    store: "sqlite",
    webhooks: { project: { events: ["NEW_PROJECT"], uses: calls } },
    ...(repairs && {
      jobs: { repair: { every: "hour", uses: ["projects.list", ...calls] } },
    }),
  });
  const lib = `import { projectUpdate } from "@apet97/clockify115-sdk/updates";
import type { WebhookHandler } from "./generated/handlers.js";
type Client = Parameters<WebhookHandler<"webhooks.project">>[0]["clockify"];
/** Mark the project, unless it has its mark. */
export async function mark(clockify: Client, projectId: string) {
  const current = await clockify.projects.get({ projectId });
  if (current.name.endsWith(" *")) return;
  await clockify.projects.update({ projectId, body: projectUpdate.body(current, { name: current.name + " *" }) });
}
`;
  const uses = `${imports}import { mark } from "../mark.js";\n`;
  await writeFile(at("src/mark.ts"), lib);
  await writeFile(
    at("src/handlers/webhooks.project.ts"),
    handlerFile(
      "Webhook",
      "webhooks.project",
      `const { id } = ctx.payload;\n  if (id) ${send}`,
      uses,
    ),
  );
  if (repairs)
    await writeFile(
      at("src/handlers/jobs.repair.ts"),
      handlerFile(
        "Job",
        "jobs.repair",
        "for (const { id } of await listAll(ctx.clockify.projects.list))\n    if (id) await mark(ctx.clockify, id);",
        uses,
      ),
    );
  const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
  const of = (id: string) => checks.find((check) => check.id === id);
  return { answered: of("requests.limited"), lost: of("webhooks.limited") };
}

it.for([
  ["throws, so that Clockify delivers the event again", "await mark(ctx.clockify, id);", false],
  [
    "hides the refusal, while a scheduled job repairs it",
    "await mark(ctx.clockify, id).catch(() => undefined);",
    true,
  ],
] as const)(
  "sees the write of a webhook that works once for each record, and passes one that %s",
  { timeout: readinessTimeoutMs },
  async ([, send, repairs]) => {
    const { answered, lost } = await marking(send, repairs);
    expect(answered).toMatchObject({ status: "pass" });
    expect(lost).toMatchObject({ status: "pass" });
  },
);

it.for([
  ["hides the refusal", "await mark(ctx.clockify, id).catch(() => undefined);"],
  [
    "remembers the event before its write",
    `{
    if (await ctx.storage.get("done", id)) return;
    await ctx.storage.put("done", id, true);
    await mark(ctx.clockify, id);
  }`,
  ],
] as const)(
  "fails --ready when a webhook %s, so the write never comes",
  { timeout: readinessTimeoutMs },
  async ([, send]) => {
    expect((await marking(send)).lost).toMatchObject({
      status: "fail",
      message: expect.stringMatching(/writeOnce.*NEW_PROJECT \(PUT \/projects\/[0-9a-f]{24}\)/),
    });
  },
);
