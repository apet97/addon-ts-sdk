import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkAddonScopes, generateFromSpec } from "create-clockify-addon";
import { expect, it, onTestFinished } from "vitest";

const repository = resolve(import.meta.dirname, "../..");

/** The forms of a page with an action for each entry, whose body and field are those of the entry. */
async function findings(
  cases: Record<string, readonly [type: string | undefined, field: string, values?: string]>,
  wanted = "E_FIELD_EMPTY",
) {
  const directory = await mkdtemp(join(tmpdir(), "form-fields-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const actions = Object.fromEntries(
    Object.entries(cases).map(([id, [type]]) => [id, type ? { body: { value: type } } : {}]),
  );
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "form-fields",
      name: "Form fields",
      description: "Saves what a person types.",
      runtime: "node",
      store: "sqlite",
      components: { panel: { type: "sidebar", actions } },
    } as never,
  });
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
  const forms = Object.entries(cases).map(
    ([id, [, field, values = "{}"]]) =>
      `form({ id: "${id}", action: "/actions/${id}", fields: [${field}], submit: "Save", values: ${values} } as never)`,
  );
  await writeFile(
    join(directory, "src/handlers/components.panel.ts"),
    `import { checkbox, dropdown, number, text } from "@apet97/clockify-addon-sdk/define";
import { date, form, hidden, secret } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
const limit = text({ id: "value", name: "Limit" });
const kept: Record<string, string> = { value: "" };
const needed = (required: boolean) => text({ id: "value", name: "Limit", required });
const handler: ComponentHandler<"components.panel"> = defineComponent({
  ...page("components.panel"),
  body: [${forms.join(",\n")}],
});
export default handler;
`,
  );
  const report = await checkAddonScopes({ directory });
  return report.findings.filter(({ code }) => code === wanted);
}

const choice = (value: string, options: string) =>
  `dropdown({ id: "value", name: "Unit", value: ${value}, allowedValues: ${options} })`;

it("refuses a field that a person may leave empty when its action needs a value", async () => {
  const refused = {
    text: ["string", 'text({ id: "value", name: "Limit" })'],
    said: ["string", 'text({ id: "value", name: "Limit", required: false })'],
    named: ["string", "limit"],
    lines: ["string", '{ ...text({ id: "value", name: "Limit" }), multiline: true }'],
    day: ["date", 'date({ id: "value", name: "Until" })'],
    hours: ["number", 'number({ id: "value", name: "Hours", value: 8 })'],
    choice: ["string", 'dropdown({ id: "value", name: "Who", value: "", allowedValues: ["a"] })'],
    gone: ["string", choice('"weeks"', '["hours", "days"]')],
    clear: ["string", choice('"hours"', '["", "hours"]')],
    long: ["string", choice('"1"', '["1", "2", "3", "4", "5", "6", "7", "8"]')],
    saved: ["string", choice('"hours"', '["hours", "days"]'), '{ value: "weeks" }'],
    spread: ["string", choice('"hours"', '["hours", "days"]'), "{ ...kept }"],
    // The page does not send a field that is read-only.
    fixed: ["string", 'text({ id: "value", name: "Limit", value: "8", readOnly: true })'],
    both: ["string", 'text({ id: "value", name: "Limit", required: true, readOnly: true })'],
  } as const;
  const accepted = {
    optional: ["string?", 'text({ id: "value", name: "Limit" })'],
    required: ["string", 'text({ id: "value", name: "Limit", required: true })'],
    linesRequired: [
      "string",
      '{ ...text({ id: "value", name: "Limit" }), multiline: true, required: true }',
    ],
    // These always send a value.
    box: ["boolean", 'checkbox({ id: "value", name: "Weekends", value: false })'],
    record: ["string", 'hidden({ id: "value", value: "42" })'],
    fixedOptional: ["string?", 'text({ id: "value", name: "Limit", value: "8", readOnly: true })'],
    // One of these radio buttons is always selected.
    unit: ["string", choice('"hours"', '["hours", "days"]')],
    // An empty secret keeps the saved one, which the action must know anyway.
    token: ["string", 'secret({ id: "value", name: "Token", set: false })'],
    // The code does not show whether a person must fill it in.
    unknown: ["string", "needed(true)"],
    // The action reads its own body.
    undeclared: [undefined, 'text({ id: "value", name: "Limit" })'],
  } as const;
  const found = await findings({ ...refused, ...accepted });
  expect(found.map(({ item }) => item)).toEqual(
    Object.keys(refused).map((id) => `components.panel.actions.${id}`),
  );
  const locked = found.filter(({ message }) => message.includes("because it is readOnly"));
  expect(locked.map(({ item }) => item)).toEqual(
    ["fixed", "both"].map((id) => `components.panel.actions.${id}`),
  );
  expect(locked[0]!.message).toContain("hidden({ id, value })");
  const { message } = found[0]!;
  expect(message).toContain("src/handlers/components.panel.ts:");
  expect(message).toContain('Write "value": "string?" in addon.spec.json');
  expect(message).toContain("required: true");
}, 300_000);

it("refuses a text field that asks a person to type a day in one format", async () => {
  const refused = {
    hint: [
      "string",
      'text({ id: "value", name: "From", required: true, placeholder: "YYYY-MM-DD" })',
    ],
    more: [
      "string",
      'text({ id: "value", name: "From", required: true, description: `YYYY-MM-DD, at most ${3} days` })',
    ],
  } as const;
  const accepted = {
    day: ["string", 'date({ id: "value", name: "From (YYYY-MM-DD)", required: true })'],
    // HTML has a field for a day. The kit has none for a day with a time.
    time: [
      "string",
      'text({ id: "value", name: "From", required: true, placeholder: "YYYY-MM-DD HH:MM" })',
    ],
    other: ["string", 'text({ id: "value", name: "Day of the week", required: true })'],
  } as const;
  const found = await findings({ ...refused, ...accepted }, "E_DATE_TYPED");
  expect(found).toHaveLength(2);
  expect(found[0]!.message).toContain("Use date({ id, name })");
}, 300_000);
