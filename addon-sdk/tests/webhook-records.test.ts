import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { generateFromSpec, proposeAddon, startAddonRequest } from "create-clockify-addon";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";

const timeoutMs = 300_000;
const base = {
  specVersion: 2,
  key: "records",
  name: "Records",
  runtime: "node",
  store: "sqlite",
} as const;
const compile = (fields: object) => compileSpec({ ...base, ...fields }, { directory: "." });
const refusal = (fields: object) => {
  try {
    compile(fields);
  } catch (error) {
    return error as { code: string; item: string; reason: string };
  }
  throw new Error("The spec was accepted.");
};
const hook = (events: string[], uses: string[]) => ({ webhooks: { entries: { events, uses } } });
const job = (every?: string) => ({
  jobs: { again: { ...(every && { every }), uses: ["users.list", "timeEntries.listForUser"] } },
});

async function directoryWithModules() {
  const directory = await mkdtemp(join(tmpdir(), "webhook-records-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await symlink(
    resolve(import.meta.dirname, "../../node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
  return directory;
}

describe("an add-on that follows splits", () => {
  it("is refused without the event that names the second part, whatever the webhook uses", () => {
    for (const uses of [[], ["timeEntries.get"], ["timeEntries.get", "timeEntries.listForUser"]])
      expect(
        refusal({ ...hook(["TIMER_STOPPED", "TIME_ENTRY_SPLIT"], uses), ...job("hour") }),
      ).toMatchObject({
        code: "E_SPLIT_WITHOUT_NEW_ENTRY",
        item: "webhooks.entries.events",
        reason: expect.stringContaining("Add NEW_TIME_ENTRY to events"),
      });
  });

  it("is accepted with NEW_TIME_ENTRY in any webhook, and needs no entry list", () => {
    compile(hook(["NEW_TIME_ENTRY", "TIME_ENTRY_SPLIT"], ["timeEntries.get"]));
    const { entries } = hook(["TIME_ENTRY_SPLIT"], ["timeEntries.get"]).webhooks;
    compile({
      webhooks: { entries, created: { events: ["NEW_TIME_ENTRY"], uses: ["timeEntries.get"] } },
    });
    compile(hook(["TIMER_STOPPED"], ["timeEntries.get"]));
  });
});

describe("the generated webhook stub", () => {
  it(
    "reads the record again, handles one that is gone, passes the type check and lint, and is not finished",
    async () => {
      const directory = await directoryWithModules();
      await generateFromSpec({
        directory,
        spec: {
          ...base,
          webhooks: {
            entries: {
              events: ["NEW_TIME_ENTRY", "TIME_ENTRY_SPLIT", "TIME_ENTRY_UPDATED"],
              uses: ["timeEntries.get"],
            },
            removed: {
              events: ["TIME_ENTRY_DELETED"],
              path: "/webhooks/removed",
              uses: ["timeEntries.get"],
            },
            projects: {
              events: ["NEW_PROJECT", "PROJECT_UPDATED", "PROJECT_DELETED"],
              uses: ["projects.get"],
            },
            tags: { events: ["TAG_UPDATED"], uses: ["tags.get"] },
            expenses: { events: ["EXPENSE_CREATED", "EXPENSE_RESTORED"], uses: ["expenses.get"] },
            refunds: { events: ["EXPENSE_DELETED"], uses: ["expenses.get"] },
            clients: { events: ["CLIENT_DELETED"], uses: ["clients.get"] },
            mixed: { events: ["NEW_TASK", "NEW_TAG"], uses: ["tags.get"] },
          },
        } as never,
      });
      const handler = (id: string) =>
        readFile(join(directory, `src/handlers/webhooks.${id}.ts`), "utf8");
      const entries = await handler("entries");
      // A person can undo the deletion of an entry before its delivery arrives, so that webhook reads too.
      for (const text of [entries, await handler("removed")])
        expect(text).toContain("await deliveredEntry(ctx.clockify, ctx)");
      expect(entries).toContain("A bulk edit can send no event");
      expect(entries).toContain("it has no tagIds and no taskId");
      for (const [id, call] of [
        ["projects", "projects.get({ projectId: id })"],
        ["tags", "tags.get({ tagId: id })"],
        ["expenses", "expenses.get({ expenseId: id })"],
        // A person can restore an expense too. Nobody can restore a client, so the stub of its deletion has no read.
        ["refunds", "expenses.get({ expenseId: id })"],
      ] as const) {
        const text = await handler(id);
        expect(text).toContain("await currentRecord(ctx, () =>");
        expect(text).toContain(`ctx.clockify.${call}`);
      }
      for (const id of ["clients", "mixed"]) expect(await handler(id)).toContain("() => undefined");
      const run = (...args: string[]) => {
        const { status, stdout, stderr } = spawnSync("npm", ["run", "--silent", ...args], {
          cwd: directory,
          encoding: "utf8",
        });
        return { status, output: stdout + stderr };
      };
      for (const script of ["typecheck", "lint", "format:check"]) {
        const { status, output } = run(script);
        expect(status, script + output).toBe(0);
      }
      const strict = run("spec:check", "--", "--strict");
      expect(strict.status).not.toBe(0);
      // These two stubs call their read, and still do nothing with the record.
      for (const [id, operation] of [
        ["entries", "timeEntries.get"],
        ["projects", "projects.get"],
      ])
        expect(strict.output).toContain(
          `webhooks.${id} lists ${operation} in uses, but its handler is still the generated stub.`,
        );
    },
    timeoutMs,
  );
});

describe("the proposal of an add-on that follows time entries", () => {
  it(
    "names the bulk edit until a scheduled job reads the entries again",
    async () => {
      const directory = await directoryWithModules();
      await startAddonRequest({
        directory,
        request: "Keep a copy of each time entry.",
        key: "records",
        name: "Records",
      } as never);
      await writeFile(
        join(directory, "workflow/invariants.ts"),
        `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "each entry has one copy", check: () => undefined }],
  steps: [{ name: "wait", run: () => undefined }],
});
`,
      );
      const propose = async (fields: object) => {
        const file = join(directory, "addon.spec.json");
        const events = ["NEW_TIME_ENTRY", "TIMER_STOPPED", "TIME_ENTRY_UPDATED"];
        const decisions = Object.fromEntries(
          Object.entries({ "people.covered": "everyone", "people.inactiveUsers": "included" }).map(
            ([id, choice]) => [id, { choice, by: "defaulted", reason: "Each entry is copied." }],
          ),
        );
        const spec = { ...base, ...hook(events, ["timeEntries.get"]), ...fields };
        await writeFile(file, JSON.stringify(spec));
        await proposeAddon({ directory }).catch(async () => {
          await writeFile(file, JSON.stringify({ ...spec, decisions }));
          await proposeAddon({ directory });
        });
        return readFile(join(directory, "workflow/PROPOSAL.md"), "utf8");
      };
      const point =
        "`webhooks.entries` follows time entries, and no scheduled job reads them again";
      expect(await propose({})).toContain(point);
      expect(await propose(hook(["TIME_ENTRY_UPDATED"], []))).toContain(point);
      expect(await propose(job())).toContain(point);
      expect(await propose(job("hour"))).not.toContain(point);
    },
    timeoutMs,
  );
});

describe("a dropdown of people that starts empty", () => {
  const people = (setting: object) => ({
    settings: {
      kind: "managed",
      tabs: [
        { id: "a", name: "A", settings: [{ id: "x", name: "X", type: "NUMBER", value: 1 }] },
        { id: "b", name: "B", settings: [{ id: "who", name: "Who", ...setting }] },
      ],
    },
  });

  it("says what Clockify does and names the hosted settings page", () => {
    for (const setting of [
      { type: "USER_DROPDOWN_MULTIPLE", value: [] },
      { type: "USER_DROPDOWN_MULTIPLE", value: [""] },
      { type: "USER_DROPDOWN_MULTIPLE" },
      { type: "USER_DROPDOWN_SINGLE", value: "" },
      { type: "USER_DROPDOWN_SINGLE" },
    ]) {
      const error = refusal(people(setting));
      expect(error).toMatchObject({ code: "E_SPEC_SCHEMA" });
      expect(error.item).toContain("$.settings.tabs[1].settings[0].value");
      expect(error.reason).toContain("the person who installs the add-on");
      expect(error.reason).toContain('"kind": "hosted"');
      const value = setting.type === "USER_DROPDOWN_MULTIPLE" ? ["installer"] : "installer";
      expect(error.reason).toContain(`"value": ${JSON.stringify(value)}`);
      compile(people({ ...setting, value }));
    }
    expect(refusal(people({ type: "DROPDOWN_MULTIPLE", value: [] })).reason).toBe(
      "Supply a nonempty list.",
    );
  });

  it("keeps the reason of the schema for a value of the wrong type", () => {
    for (const [type, value, reason] of [
      ["USER_DROPDOWN_MULTIPLE", "installer", "Expected array."],
      ["USER_DROPDOWN_SINGLE", ["installer"], "Expected string."],
    ])
      expect(refusal(people({ type, value }))).toMatchObject({ code: "E_SPEC_SCHEMA", reason });
  });
});
