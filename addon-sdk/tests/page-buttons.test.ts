import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  checkAddonScopes,
  checkGeneratedAddon,
  generateFromSpec,
  type AddonSpec,
} from "create-clockify-addon";
import { handlerFile } from "./readiness-projects";

const modules = resolve(import.meta.dirname, "../../node_modules");
const blocks = "@apet97/clockify-addon-sdk/ui/blocks";
const spec = (rename: object = { name: "string", note: "string?" }) =>
  ({
    specVersion: 2,
    key: "hook-panel",
    name: "Hook panel",
    runtime: "node",
    store: "sqlite",
    components: {
      panel: {
        type: "sidebar",
        accessLevel: "ADMINS",
        actions: { connect: {}, refresh: {}, rename: { body: rename } },
      },
    },
  }) as AddonSpec;

/** A page with a form for each of these actions. */
const page = (...actions: string[]) =>
  handlerFile(
    "Component",
    "components.panel",
    `return defineComponent({
    ...page("components.panel"),
    body: [${actions.map((name) => `form({ id: "${name}", action: "/actions/${name}", fields: [], submit: "Go" })`).join(", ")}],
  })(ctx);`,
    `import { form } from "${blocks}";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { page } from "../generated/pages.js";
`,
  );
/** An action that reads these fields of its form. */
const reads = (name: string, ...fields: string[]) =>
  handlerFile(
    "Action",
    `components.panel.actions.${name}`,
    `const fields = [${fields.join(", ")}];
  return { message: Object.keys(parseForm(fields, ctx.body)).join() };`,
    `import { text } from "@apet97/clockify-addon-sdk/define";
import { parseForm, secret } from "${blocks}";
`,
  );
const field = (id: string) => `text({ id: "${id}", name: "Name", value: "" })`;
const hook = 'secret({ id: "hook", name: "Address", set: false })';

async function project() {
  const directory = await mkdtemp(join(tmpdir(), "page-buttons-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({ directory, spec: spec() });
  await symlink(modules, join(directory, "node_modules"), "dir");
  return {
    directory,
    write: (name: string, code: string) =>
      writeFile(join(directory, `src/handlers/${name}.ts`), code),
    buttons: async () => {
      const pages = await readFile(join(directory, "src/generated/pages.ts"), "utf8");
      return [...pages.matchAll(/\["\w+", "(\/actions\/\w+)"\]/g)].map(([, path]) => path);
    },
  };
}

it("adds no button for an action for which the page draws a form of its own", async () => {
  const { directory, write, buttons } = await project();
  expect(await buttons()).toEqual(["/actions/connect", "/actions/refresh"]);
  await write("components.panel", page("connect", "rename"));
  await expect(checkGeneratedAddon({ directory })).rejects.toThrow("src/generated/pages.ts");
  await generateFromSpec({ directory });
  expect(await buttons()).toEqual(["/actions/refresh"]);
  await checkGeneratedAddon({ directory });
});

it("names each field of a form that never reaches its action", async () => {
  const { directory, write } = await project();
  const found = async () =>
    (await checkAddonScopes({ directory })).findings
      .filter(({ code }) => code === "E_BODY_UNDECLARED")
      .map(({ message }) => message);
  await write("components.panel", page("connect", "rename"));
  await write("components.panel.actions.connect", reads("connect", hook));
  await write("components.panel.actions.refresh", reads("refresh").replace("ctx.body", "{}"));
  await write("components.panel.actions.rename", reads("rename", field("name"), field("note")));
  expect(await found()).toEqual([]);

  await write(
    "components.panel.actions.rename",
    reads("rename", field("name"), field("color"), field("size")),
  );
  await write("components.panel.actions.refresh", reads("refresh", field("day")));
  expect(await found()).toEqual([
    'components.panel.actions.refresh reads ctx.body (src/handlers/components.panel.actions.refresh.ts:7), but the spec declares no body for it and no code names its path, so its page gets a button that sends no fields. Declare the fields under body of the action, and draw a form with action: "/actions/refresh".',
    "components.panel.actions.rename reads color and size from its form (src/handlers/components.panel.actions.rename.ts:7), but its body in the spec does not declare them. The kit drops such a field, so the handler never gets its value. Declare each field of the form under body.",
  ]);

  await write("components.panel.actions.refresh", reads("refresh").replace("ctx.body", "{}"));
  await write("components.panel.actions.rename", reads("rename", field("name"), hook));
  expect(await found()).toEqual([
    "components.panel.actions.rename reads a secret from its form (src/handlers/components.panel.actions.rename.ts:7), and its body in the spec drops the box that clears the secret, so a person cannot remove it. Remove body from the action: parseForm checks each field of the form.",
  ]);
});

it("takes no other value named body for the body of the request", async () => {
  const { directory, write } = await project();
  const action = (code: string) =>
    write(
      "components.panel.actions.refresh",
      handlerFile("Action", "components.panel.actions.refresh", `${code}\n  return { message };`),
    );
  const found = async () =>
    (await checkAddonScopes({ directory })).findings
      .filter(({ code }) => code === "E_BODY_UNDECLARED")
      .map(({ item }) => item);
  await write("components.panel", page("connect", "rename"));
  await write("components.panel.actions.connect", reads("connect", hook));
  await write("components.panel.actions.rename", reads("rename", field("name")));
  for (const right of [
    `const mail = () => ({ subject: "Hours", body: "Send them." });
  const { subject, body } = mail();
  const message = subject + body;`,
    `const show = ({ subject, body }: { subject: string; body: string }) => subject + body;
  const message = show({ subject: "Hours", body: "Send them." });`,
  ]) {
    await action(right);
    expect(await found(), right).toEqual([]);
  }
  for (const wrong of [
    "const { body } = ctx;\n  const message = String(body);",
    "const { body: sent } = ctx.request;\n  const message = String(sent);",
  ]) {
    await action(wrong);
    expect(await found(), wrong).toEqual(["components.panel.actions.refresh"]);
  }
});

it("says how an action reads the box that clears a secret", async () => {
  await expect(
    generateFromSpec({
      directory: join(tmpdir(), "page-buttons-none"),
      spec: spec({ hook: "string?", "hook:clear": "boolean?" }),
    }),
  ).rejects.toThrow(
    "Leave body out of this action: parseForm with the secret field then reads the new secret and the box.",
  );
});
