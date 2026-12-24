import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkAddonScopes } from "create-clockify-addon";
import { describe, expect, it } from "vitest";
import { jobAddon, jobFile, jobFindings } from "./job-findings";

const uses = [
  "balances.update",
  "expenses.create",
  "expenses.delete",
  "invoiceItems.delete",
  "tags.create",
  "workspaces.updateUserHourlyRate",
];
const [policyId, person] = ["5eed00000000000000000001", "5eed00000000000000000002"];

/** Gives the findings about writes of a job with this code. */
const addon = () =>
  jobFindings(
    "E_BARE_WRITE",
    uses,
    `import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import { resendRefusedWrite, runWrite } from "@apet97/clockify115-sdk/write-outcome";
void [writeOnce, resendRefusedWrite, runWrite];`,
    `  const people = ["${person}"];
  const give = (userId = "${person}") =>
    ctx.clockify.balances.update({ policyId: "${policyId}", userIds: [userId], value: 5 });`,
  );

/** The same write as `give`, on a client that the function gets. */
const give = `const giveBack = (clockify: Clockify) =>
  clockify.balances.update({ policyId: "${policyId}", userIds: ["${person}"], value: 5 });`;

/** Two projects of a benchmark skipped a write because another entry of the person had the same times. */
const sameValues =
  "Another record with the same values, such as an entry with the same times, does not show that yours was sent.";
/** What the check advises for a write that makes a record, here an expense. */
const newRecord =
  "Send a new record with ctx.processRow({ rowKey, marker, send, readBack }), which stores the key before the send and " +
  "sends once for each key. Its send makes the create with runWrite(() => ctx.clockify.expenses.create(…)) from " +
  '"@apet97/clockify115-sdk/write-outcome".';

describe("the check of a write that is not safe to repeat", { timeout: 300_000 }, () => {
  it("rejects one in a job without writeOnce, and no write that is safe to repeat", async () => {
    const report = await addon();
    const { findings } = await report(`for (const userId of people) {
    await ctx.clockify.expenses.delete({ expenseId: userId });
    await ctx.clockify.balances.update({ policyId: "${policyId}", userIds: [userId], value: 5 });
    await ctx.clockify.workspaces.updateUserHourlyRate({ userId, amount: 1 });
  }`);
    const at = `${jobFile}:13`;
    expect(findings).toEqual([
      {
        code: "E_BARE_WRITE",
        item: "jobs.sync",
        operation: "balances.update",
        at,
        message:
          `jobs.sync sends balances.update at ${at} without writeOnce, and Clockify applies this write again each time ` +
          "that it comes. A job runs again after an error, so a lost answer or a later error makes the change twice. Send " +
          'it with writeOnce(() => ctx.clockify.balances.update(…), { readBack }) from "@apet97/clockify-addon-sdk/define", ' +
          "in the function where the write is or in one that you give it by name. Store which writes were sent, so that " +
          "the next run leaves them out. If a repeat does no harm here, write a // bare-write: <reason> comment above " +
          `the line. ${sameValues}`,
      },
    ]);
  });

  it("asks for a read where the write does not name its record, because writeOnce repeats it only with one", async () => {
    const report = await addon();
    const { findings } = await report(
      `await ctx.clockify.invoiceItems.delete({ invoiceId: "${policyId}", order: 1 });`,
    );
    expect(findings).toEqual([
      expect.objectContaining({
        operation: "invoiceItems.delete",
        message: expect.stringMatching(
          /writeOnce\(\(current\) => ctx\.clockify\.invoiceItems\.delete\(…\), \{ read, readBack \}\).* Take what the request points at, .* from current and from nowhere else\. Without read, writeOnce does not send it again after a 429/,
        ),
      }),
    ]);
  });

  it("follows the write through the functions of the project, and says when it cannot", async () => {
    const report = await addon();
    for (const [wrong, lib, says = "without writeOnce"] of [
      ["await give();"],
      ["await Promise.all(people.map((userId) => give(userId)));"],
      ["await giveBack(ctx.clockify);", give],
      // A wrapper that adds no protection, also for a write that another path sends the right way.
      [
        "await writeOnce(give);\n  await logged(() => give());",
        "const logged = async (send: () => Promise<unknown>) => { await send(); };",
      ],
      // A method that only an interface describes.
      [
        `const step: Step = { send: () => giveBack(ctx.clockify) };\n  await step.send();`,
        `interface Step { send(): Promise<unknown> }\n${give}`,
        "in a function that the check cannot follow to writeOnce",
      ],
    ] as const) {
      const [finding, ...more] = (await report(wrong, lib)).findings;
      expect(more, wrong).toEqual([]);
      expect(finding!.message, wrong).toContain(` ${says}, and Clockify applies this write again`);
    }
    for (const [right, lib] of [
      ["await writeOnce(() => give());"],
      ["await writeOnce(give);"],
      ["await runWrite(async () => { await giveBack(ctx.clockify); });", give],
      ["for (const userId of people) await resendRefusedWrite(() => give(userId));"],
      // The write reaches the helper through a function, a parameter and a method of the project.
      [
        "await safely(give);\n  await safely(() => giveBack(ctx.clockify));",
        `const safely = (send: () => Promise<unknown>) => writeOnce(() => send());\n${give}`,
      ],
      ["const step = { send: () => give() };\n  await writeOnce(() => step.send());"],
      ['await ctx.clockify.tags.create({ name: "Checked" });'],
    ] as const)
      expect((await report(right, lib)).findings, right).toEqual([]);
  });

  it("accepts one under a comment with a reason, and lists it", async () => {
    const report = await addon();
    const { findings, escapes } = await report(`for (const userId of people)
    // bare-write: the project sets the balance to a fixed number right after this
    await ctx.clockify.balances.update({ policyId: "${policyId}", userIds: [userId], value: 5 });`);
    expect(findings).toEqual([]);
    expect(escapes).toEqual([
      expect.objectContaining({
        operation: "balances.update",
        reason: "the project sets the balance to a fixed number right after this",
      }),
    ]);
  });

  it("names an update that a resend helper gets behind a method or a parameter", async () => {
    const report = await jobFindings(
      "E_STALE_RESEND",
      ["projects.get", "projects.update"],
      `import { runWrite } from "@apet97/clockify115-sdk/write-outcome";
import { projectUpdate } from "@apet97/clockify115-sdk/updates";`,
      `  const project = await ctx.clockify.projects.get({ projectId: "${policyId}" });
  const save = () =>
    ctx.clockify.projects.update({ projectId: project.id, body: projectUpdate.body(project, { name: "New" }) });`,
    );
    const method = "const step: Step = { send: save };\n  ";
    const step = "interface Step { send(): Promise<unknown> }";
    const { findings } = await report(`${method}await runWrite(() => step.send());`, step);
    expect(findings.map(({ message }) => message)).toEqual([
      `jobs.sync gives runWrite a write at ${jobFile}:11 that the check cannot follow, so an update could be sent again ` +
        "with an old body. Write the function where runWrite is called, or give it by the name of a function of the " +
        "project. If it sends no update, write a // stale-resend: <reason> comment above the line.",
    ]);
    const passed = await report(
      "await safely(save);",
      "const safely = (send: () => Promise<unknown>) => runWrite(() => send());",
    );
    expect(passed.findings[0]!.message).toContain("sends projects.update through runWrite at");
    const accepted = await report(
      `${method}// stale-resend: this step only sends a mail\n  await runWrite(() => step.send());`,
      step,
    );
    expect(accepted).toMatchObject({
      findings: [],
      escapes: [{ code: "E_STALE_RESEND", reason: "this step only sends a mail" }],
    });
  });

  it("sends a new record of a job to processRow, and accepts it there", async () => {
    const report = await addon();
    const create = `ctx.clockify.expenses.create({ userId: "${person}", date: "2026-12-16T00:00:00Z", categoryId: "${policyId}", amount: 5 })`;
    const [finding, ...more] = (await report(`await ${create};`)).findings;
    expect(more).toEqual([]);
    expect(finding!.message).toContain(
      `a lost answer or a later error makes the change twice. ${newRecord} If a repeat does no harm here`,
    );
    const { findings } = await report(`await ctx.processRow({
    rowKey: "expense",
    marker: "expense",
    send: () => runWrite(() => ${create}),
    readBack: async () => ({ status: "absent" }),
  });`);
    expect(findings).toEqual([]);
  });

  it("rejects one in a webhook, which Clockify sends again after a failure", async () => {
    const id = "webhooks.projects";
    const file = `src/handlers/${id}.ts`;
    const directory = await jobAddon(uses, {
      webhooks: {
        projects: {
          events: ["NEW_PROJECT"],
          uses: ["expenses.create", "tags.create", "tasks.create"],
        },
      },
    });
    const found = async (body: string) => {
      await writeFile(
        join(directory, file),
        `import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";
void writeOnce;
const handler: WebhookHandler<"${id}"> = async (ctx) => {
  const { id: projectId } = ctx.payload;
  const book = () =>
    ctx.clockify.expenses.create({ userId: "${person}", date: "2026-12-16T00:00:00Z", categoryId: "${policyId}", projectId, amount: 5 });
  ${body}
};
export default handler;
`,
      );
      const { findings } = await checkAddonScopes({ directory });
      return findings.filter(({ code }) => code === "E_BARE_WRITE");
    };
    const at = `${file}:7`;
    expect(await found("await book();")).toEqual([
      {
        code: "E_BARE_WRITE",
        item: id,
        operation: "expenses.create",
        at,
        message:
          `${id} sends expenses.create at ${at} without writeOnce, and Clockify applies this write again each time that ` +
          "it comes. Clockify sends a failed delivery again, so a lost answer or a later error makes the change twice. " +
          "Insert a row with a unique key made of the ID of the record (ON CONFLICT DO NOTHING) and start a job: then a delivery that comes again, or a " +
          `second one at the same time, adds no second write. In the job: ${newRecord} This check also accepts writeOnce ` +
          "in the handler, but that helps only when an answer is lost. If a repeat does no harm here, write a " +
          `// bare-write: <reason> comment above the line. ${sameValues}`,
      },
    ]);
    // Clockify refuses a second tag or task of the same name, so a repeat of these changes nothing.
    const named = `await ctx.clockify.tags.create({ body: { name: "Checked" } });
  await ctx.clockify.tasks.create({ projectId, body: { name: "Checked" } });`;
    for (const right of ["await writeOnce(book);", named])
      expect(await found(right), right).toEqual([]);
  });

  it("rejects one in the handler of a projection that gets each delivery", async () => {
    const id = "projections.entries.changed";
    const directory = await jobAddon(uses, {
      projections: {
        entries: {
          source: "timeEntries",
          fields: ["billable"],
          running: false,
          changed: { uses: ["expenses.create"] },
        },
      },
    });
    const found = async (body: string) => {
      await writeFile(
        join(directory, `src/handlers/${id}.ts`),
        `import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import type { ProjectionChangedHandler } from "../generated/handlers.js";
void writeOnce;
const handler: ProjectionChangedHandler<"${id}"> = async (ctx) => {
  const book = () =>
    ctx.clockify.expenses.create({ userId: "${person}", date: "2026-12-16T00:00:00Z", categoryId: "${policyId}", projectId: "${policyId}", amount: 5 });
  ${body}
};
export default handler;
`,
      );
      const { findings } = await checkAddonScopes({ directory });
      return findings.filter(({ code }) => code === "E_BARE_WRITE");
    };
    expect(await found("await book();")).toEqual([
      expect.objectContaining({
        item: id,
        operation: "expenses.create",
        message: expect.stringContaining("Clockify sends a failed delivery again"),
      }),
    ]);
    expect(await found("await writeOnce(book);")).toEqual([]);
  });

  it("rejects one in the submit of a feed, which another system sends again, and accepts it in a form", async () => {
    const link = { submit: true, uses: ["expenses.create"] };
    const directory = await jobAddon(uses, {
      links: { deals: { ...link, feed: true }, client: { ...link, title: "Your expenses" } },
    });
    const found = async (id: string, body: string) => {
      await writeFile(
        join(directory, `src/handlers/${id}.ts`),
        `import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import type { LinkSubmitHandler } from "../generated/handlers.js";
void writeOnce;
const handler: LinkSubmitHandler<"${id}"> = async (ctx) => {
  const book = () =>
    ctx.clockify.expenses.create({ userId: "${person}", date: "2026-12-16T00:00:00Z", categoryId: "${policyId}", projectId: "${policyId}", amount: 5 });
  ${body}
  return { ok: true };
};
export default handler;
`,
      );
      const { findings } = await checkAddonScopes({ directory });
      return findings.filter(({ code }) => code === "E_BARE_WRITE");
    };
    // A person sends the form of a page, and nobody repeats it.
    expect(await found("links.client.submit", "await book();")).toEqual([]);
    const at = "src/handlers/links.deals.submit.ts:6";
    expect(await found("links.deals.submit", "await book();")).toEqual([
      {
        code: "E_BARE_WRITE",
        item: "links.deals",
        operation: "expenses.create",
        at,
        message:
          `links.deals sends expenses.create at ${at} without writeOnce, and Clockify applies this write again each time that ` +
          "it comes. The sender calls again when it gets no 2xx, and can send the same call twice, so a lost answer or a later " +
          "error makes the change twice. Insert a row with a unique key (ON CONFLICT DO NOTHING) and start a job: then a call " +
          `that comes again, or a second one at the same time, adds no second write. In the job: ${newRecord} This check also ` +
          "accepts writeOnce in the handler, but that helps only when an answer is lost. If a repeat does no harm here, write " +
          `a // bare-write: <reason> comment above the line. ${sameValues}`,
      },
    ]);
    expect(await found("links.deals.submit", "await writeOnce(book);")).toEqual([]);
  });

  it("judges a shared function by what the job does with it, and leaves an action alone", async () => {
    const directory = await jobAddon(uses, {
      actions: { give: { calledBy: "A script of the team.", accessLevel: "ADMINS", uses } },
    });
    const write = (file: string, text: string) => writeFile(join(directory, file), text);
    await mkdir(join(directory, "src/lib"));
    await write(
      "src/lib/give.ts",
      `import type { JobHandler } from "../generated/handlers.js";
export const giveBack = (clockify: Parameters<JobHandler<"jobs.sync">>[0]["clockify"]) =>
  clockify.balances.update({ policyId: "${policyId}", userIds: ["${person}"], value: 5 });
`,
    );
    const handler = (type: string, id: string, body: string) =>
      write(
        `src/handlers/${id}.ts`,
        `import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import type { ${type} } from "../generated/handlers.js";
import { giveBack } from "../lib/give.js";
void writeOnce;
const handler: ${type}<"${id}"> = async (ctx) => {
  ${body}
};
export default handler;
`,
      );
    await handler("ActionHandler", "actions.give", "await giveBack(ctx.clockify);\n  return {};");
    const found = async () =>
      (await checkAddonScopes({ directory })).findings
        .filter(({ code }) => code === "E_BARE_WRITE")
        .map(({ item, at }) => [item, at]);
    await handler("JobHandler", "jobs.sync", "await writeOnce(() => giveBack(ctx.clockify));");
    expect(await found()).toEqual([]);
    await handler("JobHandler", "jobs.sync", "await giveBack(ctx.clockify);");
    expect(await found()).toEqual([["jobs.sync", "src/lib/give.ts:3"]]);
  });
});
