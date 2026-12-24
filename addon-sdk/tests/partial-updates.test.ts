import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jobAddon, jobFile, jobFindings } from "./job-findings";

/** Gives the findings about updates of a job with this code, which holds the records that it read. */
const addon = () =>
  jobFindings(
    "E_PARTIAL_UPDATE",
    [
      "expenses.update",
      "projects.get",
      "projects.update",
      "projects.updateEstimate",
      "projects.updateMemberships",
      "tags.get",
      "tags.update",
      "tasks.get",
      "tasks.update",
      "timeEntries.listForUser",
      "timeEntries.startTimer",
      "timeEntries.update",
    ],
    'import { projectEstimateBody, projectMembershipsBody, projectUpdate, tagUpdate, taskUpdate, timeEntryUpdate } from "@apet97/clockify115-sdk/updates";',
    `  const [projectId, tagId, userId] = ["5eed00000000000000000001", "5eed00000000000000000002", "5eed00000000000000000003"];
  const project = await ctx.clockify.projects.get({ projectId });
  const tag = await ctx.clockify.tags.get({ tagId });
  const entries = await ctx.clockify.timeEntries.listForUser({ userId });
  const changes = { hourlyRate: { amount: 8000 } };`,
  );

const project = (body: string) =>
  `await ctx.clockify.projects.update({ projectId, body: ${body} });`;
const members = (list: string) =>
  `await ctx.clockify.projects.updateMemberships({ projectId, body: { memberships: ${list} } });`;
const rates = "the hourlyRate and costRate of the memberships that the record has";
const estimate = (body: string) =>
  `await ctx.clockify.projects.updateEstimate({ projectId, body: ${body} });`;
const bulk = (body: string) =>
  `await ctx.clockify.timeEntries.startTimer({ userId, body: ${body} });`;
const entry = (body: string) =>
  `for (const entry of entries)
    await ctx.clockify.timeEntries.update({ timeEntryId: entry.id, body: ${body} });`;
const task = (body: string) =>
  `const task = await ctx.clockify.tasks.get({ projectId, taskId: "5eed00000000000000000004" });
  await ctx.clockify.tasks.update({ projectId, taskId: task.id, body: ${body} });`;

describe("the check of an update that replaces a record", { timeout: 300_000 }, () => {
  it("rejects a body that leaves out what Clockify resets, and says how to build it", async () => {
    const report = await addon();
    const { findings } = await report(project("{ name: project.name, ...changes }"));
    expect(findings).toEqual([
      {
        code: "E_PARTIAL_UPDATE",
        item: "jobs.sync",
        operation: "projects.update",
        at: "src/handlers/jobs.sync.ts:11",
        message:
          "jobs.sync sends projects.update at src/handlers/jobs.sync.ts:11 with a body that leaves out archived, " +
          "billable, and isPublic. Clockify can reset what this update leaves out, and its answer does not say so. " +
          "Read the record first (current), and send projectUpdate.body(current, { ...changes }) from " +
          '"@apet97/clockify115-sdk/updates". To reset a field on purpose, name it in the body. If the check is wrong ' +
          "about this body, write a // partial-update: <reason> comment above the line.",
      },
    ]);
    for (const [wrong, says, lib] of [
      // The record that Clockify returns has `public` and no `isPublic`, so its spread does not carry this field.
      [project('{ ...project, name: "Site" }'), "leaves out isPublic."],
      ['await ctx.clockify.tags.update({ tagId, name: "New" });', "leaves out archived."],
      // Without `end`, which the record has in `timeInterval`, Clockify makes a running timer of a finished entry.
      [
        entry('{ ...entry, start: entry.timeInterval.start, description: "New" }'),
        "leaves out customFields and end.",
      ],
      // Without both lists, Clockify removes the assignees of the task.
      [task('{ name: "New" }'), "leaves out assigneeIds, budgetEstimate, and userGroupIds."],
      // The same mistake through a name, a branch, and a function of the project.
      [
        `const body = { name: project.name, ...changes };\n  ${project("body")}`,
        "leaves out archived,",
      ],
      [
        project("project.archived ? projectUpdate.body(project, changes) : { name: project.name }"),
        "leaves out archived,",
      ],
      [
        project("bodyOf(project.name)"),
        "leaves out archived,",
        "const bodyOf = (name: string) => ({ name });",
      ],
      [
        "await save(ctx.clockify, { name: project.name });",
        "leaves out archived,",
        `const save = (clockify: Clockify, body: { name: string }) =>
  clockify.projects.update({ projectId: "5eed00000000000000000001", body });`,
      ],
      // PATCHes that replace a list or a group of fields.
      [
        members("[{ userId }]"),
        "leaves out the memberships that the record has. Clockify can reset",
      ],
      [members("entries.map(({ userId }) => ({ userId }))"), "leaves out the memberships that"],
      // Each member stays, and Clockify clears both rates of each one.
      ...[
        "[...project.memberships.map(({ userId }) => ({ userId })), { userId }]",
        "[...new Set([...project.memberships.map((member) => member.userId), userId])].map((userId) => ({ userId }))",
        "Array.from(project.memberships, ({ userId }) => ({ userId }))",
      ].map((list) => [members(list), `leaves out ${rates}. Clockify can reset`] as const),
      [
        members("project.memberships.map(alone)"),
        `leaves out ${rates}.`,
        "const alone = ({ userId }: { userId: string }) => ({ userId });",
      ],
      [
        members("alone(project.memberships)"),
        `leaves out ${rates}.`,
        "const alone = (all: readonly { userId: string }[]) => all.map(({ userId }) => ({ userId }));",
      ],
      [
        members("project.memberships.map(({ userId, hourlyRate }) => ({ userId, hourlyRate }))"),
        "leaves out the costRate of the memberships that the record has.",
      ],
      [
        estimate('{ timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true } }'),
        "leaves out timeEstimate.resetOption and budgetEstimate.",
      ],
      [
        bulk(
          'entries.map(({ id, timeInterval: { start } }) => ({ id, start, description: "New" }))',
        ),
        "leaves out customFields, end, tagIds, taskId, and type.",
      ],
      // The same list, filled in a loop.
      [
        `const list: { id: string; start: string; description: string }[] = [];
  for (const { id, timeInterval: { start } } of entries) list.push({ id, start, description: "New" });
  ${bulk("list")}`,
        "leaves out customFields, end, tagIds, taskId, and type.",
      ],
      // Nothing shows where this body comes from.
      [
        project('JSON.parse("{}")'),
        "with a body that the check cannot follow to the record. Clockify can reset",
      ],
    ] as const) {
      const [finding, ...more] = (await report(wrong, lib)).findings;
      expect(more, wrong).toEqual([]);
      expect(finding!.message, wrong).toContain(says);
    }
  });

  it("accepts a body from a helper, from the record that was read, and one that names each field", async () => {
    const report = await addon();
    for (const [right, lib] of [
      [project("projectUpdate.body(project, changes)")],
      ["await projectUpdate.apply(ctx.clockify, { projectId }, changes);"],
      [`const body = projectUpdate.body(project, changes);\n  ${project("body")}`],
      [
        `const body = projectUpdate.body(project, changes);\n  await ctx.clockify.projects.update({ projectId, body });`,
      ],
      [project("{ ...projectUpdate.body(project), archived: true }")],
      [
        project(
          "project.archived ? projectUpdate.body(project) : projectUpdate.body(project, changes)",
        ),
      ],
      [
        "await save(ctx.clockify, projectUpdate.body(project, changes));",
        `const save = (clockify: Clockify, body: ReturnType<typeof projectUpdate.body>) =>
  clockify.projects.update({ projectId: "5eed00000000000000000001", body });`,
      ],
      ["await ctx.clockify.tags.update({ tagId, name: tag.name, archived: true });"],
      ['await ctx.clockify.tags.update({ ...tag, tagId, name: "New" });'],
      ['await ctx.clockify.tags.update({ tagId, body: tagUpdate.body(tag, { name: "New" }) });'],
      [entry('timeEntryUpdate.body(entry, { description: "New" })')],
      [task('taskUpdate.body(task, { name: "New" })')],
      [
        `await ctx.clockify.projects.updateMemberships({ projectId, body: projectMembershipsBody(project, { memberships: [{ userId }] }) });`,
      ],
      [members("[...project.memberships, { userId }]")],
      [
        members(
          "[...(project.memberships ?? []).filter((member) => member.userId !== userId), { userId }]",
        ),
      ],
      [`const { memberships } = project;\n  ${members("memberships")}`],
      ...[
        "[...project.memberships.map((member) => ({ ...member })), { userId }]",
        "project.memberships.map((member) => member.userId === userId ? { ...member, hourlyRate: { amount: 1 } } : member)",
        "project.memberships.map(({ userId, hourlyRate, costRate }) => ({ userId, hourlyRate, costRate }))",
        "project.memberships.flatMap((member) => (member.userId === userId ? [] : [member]))",
        "[...new Map(project.memberships.map((member) => [member.userId, member])).values()]",
        "[...project.memberships].slice(0, 5)",
      ].map((list) => [members(list)] as const),
      [
        `const list: ({ id: string } & ReturnType<typeof timeEntryUpdate.body>)[] = [];
  for (const entry of entries) list.push({ id: entry.id, ...timeEntryUpdate.body(entry, { description: "New" }) });
  ${bulk("list")}`,
      ],
      [estimate('projectEstimateBody(project, { timeEstimate: { estimate: "PT10H" } })')],
      [
        estimate(
          '{ timeEstimate: { ...project.timeEstimate, estimate: "PT10H" }, budgetEstimate: project.budgetEstimate }',
        ),
      ],
      [
        bulk(
          'entries.map((entry) => ({ id: entry.id, ...timeEntryUpdate.body(entry, { description: "New" }) }))',
        ),
      ],
      // An update of an expense takes only what it lists.
      [
        `await ctx.clockify.expenses.update({ expenseId: tagId, amount: 5, categoryId: tagId, date: "2026-12-15T00:00:00Z", projectId, userId, changeFields: ["AMOUNT"] });`,
      ],
    ] as const)
      expect((await report(right, lib)).findings, right).toEqual([]);
  });

  it("accepts a reset under a comment with a reason, and lists it", async () => {
    const report = await addon();
    const wrong = (comment: string) => `${comment}\n  ${members("[{ userId }]")}`;
    const accepted = await report(
      wrong("// partial-update: the lead stays alone on a closed project"),
    );
    expect(accepted.findings).toEqual([]);
    expect(accepted.escapes).toEqual([
      expect.objectContaining({
        operation: "projects.updateMemberships",
        reason: "the lead stays alone on a closed project",
      }),
    ]);
    const { findings } = await report(wrong("// partial-update:"));
    expect(findings[0]?.message).toContain("The partial-update comment above gives no reason.");
  });
});

describe("an update that replaces a list or a group of fields", { timeout: 300_000 }, () => {
  it("has its body from the record in the handler stub, as the update of a whole record has", async () => {
    const directory = await jobAddon([
      "projects.update",
      "projects.updateMemberships",
      "projects.updateEstimate",
      "timeEntries.startTimer",
    ]);
    const stub = await readFile(join(directory, jobFile), "utf8");
    const words = stub.replace(/\s*\n\s*(?:\/\/|\*)\s*/g, " ");
    for (const shown of [
      "ctx.clockify.projects.update({ projectId, body: projectUpdate.body(current, { ...changes }) }) A PUT replaces the whole record: read it directly before,",
      "ctx.clockify.projects.updateMemberships({ projectId, body: projectMembershipsBody(current, { ...changes }) }) This PATCH replaces memberships: read the record directly before,",
      "sends only what you list, and Clockify removes the others.",
      "ctx.clockify.projects.updateEstimate({ projectId, body: projectEstimateBody(current, { ...changes }) }) This PATCH replaces timeEstimate and budgetEstimate: read the record directly before,",
      "ctx.clockify.timeEntries.startTimer({ userId, hydrated?, timeViewMode?, body: current.map((entry) => ({ id: entry.id, ...timeEntryUpdate.body(entry, { ...changes }) })) })",
      'as shown, with the function from "@apet97/clockify115-sdk/updates"',
    ])
      expect(words).toContain(shown);
  });

  it("is not sent again with the list from before a wait", async () => {
    const report = await jobFindings(
      "E_STALE_RESEND",
      ["projects.get", "projects.updateMemberships", "tags.list"],
      `import { writeOnce } from "@apet97/clockify-addon-sdk/define";
import { projectMembershipsBody } from "@apet97/clockify115-sdk/updates";`,
      `  const [projectId, userId] = ["5eed00000000000000000001", "5eed00000000000000000003"];
  const get = () => ctx.clockify.projects.get({ projectId });`,
    );
    const send = (body: string) =>
      `ctx.clockify.projects.updateMemberships({ projectId, body: ${body} })`;
    const kept = send("{ memberships: [...(project.memberships ?? []), { userId }] }");
    const { findings } = await report(
      `const project = await get();\n  await writeOnce(() => ${kept});`,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]!.message).toContain(
      "sends projects.updateMemberships through writeOnce at src/handlers/jobs.sync.ts:10 with a body from before the call.",
    );
    for (const right of [
      `await writeOnce(async () => {\n    const project = await get();\n    return ${kept};\n  });`,
      `await writeOnce((project) => ${kept}, { read: get });`,
    ])
      expect((await report(right)).findings, right).toEqual([]);
  });
});
