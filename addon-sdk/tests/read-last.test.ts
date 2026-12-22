import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";
import { expect, it, onTestFinished } from "vitest";

const repository = resolve(import.meta.dirname, "../..");
const uses = [
  "projects.get",
  "tags.create",
  "tags.list",
  "timeEntries.get",
  "timeEntries.listForUser",
  "timeEntries.update",
];

/** What the check says about an add-on with a job for each entry, whose handler has that code. */
async function checked(jobs: Record<string, string>) {
  const directory = await mkdtemp(join(tmpdir(), "read-last-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "read-last",
      name: "Read last",
      description: "Marks entries with a tag.",
      runtime: "node",
      store: "sqlite",
      minimalSubscriptionPlan: "BASIC",
      jobs: Object.fromEntries(Object.keys(jobs).map((id) => [id, { every: "hour", uses }])),
    } as never,
  });
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
  await mkdir(join(directory, "src/lib"), { recursive: true });
  await writeFile(
    join(directory, "src/lib/entries.ts"),
    `import type { AddonJobContext } from "@apet97/clockify-addon-sdk/define";
type Uses = ${uses.map((name) => JSON.stringify(name)).join(" | ")};
export type Context = AddonJobContext<Uses>;
export const timeEntryId = "5eed00000000000000000001";
export const entryNow = (ctx: Context) => ctx.clockify.timeEntries.get({ timeEntryId });
export async function tagId(ctx: Context) {
  const [found] = await ctx.clockify.tags.list({ name: "late" });
  return (found ?? (await ctx.clockify.tags.create({ name: "late" }))).id!;
}
/** The entry with its project. */
export async function look(ctx: Context) {
  const entry = await entryNow(ctx);
  if (!entry.projectId) return;
  const project = await ctx.clockify.projects.get({ projectId: entry.projectId });
  return project.archived ? undefined : entry;
}
`,
  );
  for (const [id, code] of Object.entries(jobs))
    await writeFile(
      join(directory, `src/handlers/jobs.${id}.ts`),
      `import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { JobHandler } from "../generated/handlers.js";
import { entryNow, look, tagId, timeEntryId } from "../lib/entries.js";
const handler: JobHandler<"jobs.${id}"> = async (ctx) => {
  type Entry = Awaited<ReturnType<typeof entryNow>>;
  let tag = "";
  const save = (entry: Entry, tagIds = [tag]) =>
    ctx.clockify.timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(entry, { tagIds }) });
${code}
};
export default handler;
`,
    );
  const { findings } = await checkAddonScopes({ directory });
  return findings.filter(({ code }) => code === "E_STALE_RESEND");
}

it("refuses another Clockify call between the read of a record and its save", async () => {
  const refused = {
    tagAfter: `await writeOnce((entry) => save(entry), {
    read: async () => {
      const entry = await entryNow(ctx);
      tag = await tagId(ctx);
      return entry.tagIds?.includes(tag) ? undefined : entry;
    },
  });`,
    onlyWhenMissing: `await writeOnce(save, {
    async read() {
      const entry = await entryNow(ctx);
      if (!tag) tag = await tagId(ctx);
      return entry;
    },
  });`,
    inHelper: "await writeOnce(save, { read: () => look(ctx) });",
    inWrite: `await writeOnce(async (entry) => save(entry, [await tagId(ctx)]), { read: () => entryNow(ctx) });`,
    // This write function reads the record itself, before each send.
    ownRead: `await writeOnce(async () => {
    const entry = await entryNow(ctx);
    const tags = await ctx.clockify.tags.list({});
    return save(entry, tags.map(({ id }) => id!));
  });`,
    inLoop: `await writeOnce(save, {
    read: async () => {
      const entry = await entryNow(ctx);
      for (const name of ["late", "long"]) {
        const [found] = await ctx.clockify.tags.list({ name });
        if (found) break;
      }
      return entry;
    },
  });`,
  };
  const accepted = {
    readLast: `await writeOnce(save, {
    read: async () => {
      tag ||= await tagId(ctx);
      const entry = await entryNow(ctx);
      return entry.tagIds?.includes(tag) ? undefined : entry;
    },
  });`,
    // The tag is needed only for some entries, so the first read decides and the second one is saved.
    readAgain: `await writeOnce(save, {
    read: async () => {
      let entry = await entryNow(ctx);
      if (entry.billable) return;
      if (!tag) {
        tag = await tagId(ctx);
        entry = await entryNow(ctx);
      }
      return entry;
    },
  });`,
    // No save follows a read that returns nothing.
    nothingToSave: `await writeOnce(save, {
    read: async () => {
      const entry = await entryNow(ctx);
      if (!entry.billable) return entry;
      await ctx.clockify.tags.list({});
      return undefined;
    },
  });`,
    together: `await writeOnce(save, {
    read: async () => {
      const [entry, tags] = await Promise.all([entryNow(ctx), ctx.clockify.tags.list({})]);
      return tags.length ? entry : undefined;
    },
  });`,
    before: `tag = await tagId(ctx);
  await writeOnce(save, { read: () => entryNow(ctx) });`,
    ownStore: `await writeOnce(save, {
    read: async () => {
      const entry = await entryNow(ctx);
      return (await ctx.storage.get("done", entry.id!)) ? undefined : entry;
    },
  });`,
    afterwards: `await writeOnce(
    async (entry: Entry) => {
      const saved = await save(entry);
      await ctx.clockify.tags.list({});
      return saved;
    },
    { read: () => entryNow(ctx) },
  );`,
  };
  const findings = await checked({ ...refused, ...accepted });
  expect(findings.map(({ item }) => item)).toEqual(Object.keys(refused).map((id) => `jobs.${id}`));
  expect(
    findings.map(({ message }) => /calls (\S+) at (\S+) after/.exec(message)?.slice(1)),
  ).toEqual([
    ["tags.list", "src/lib/entries.ts:7"],
    ["tags.list", "src/lib/entries.ts:7"],
    ["projects.get", "src/lib/entries.ts:14"],
    ["tags.list", "src/lib/entries.ts:7"],
    ["tags.list", "src/handlers/jobs.ownRead.ts:12"],
    ["tags.list", "src/handlers/jobs.inLoop.ts:14"],
  ]);
  expect(findings[0]!.message).toContain("Read the record last");
}, 300_000);
