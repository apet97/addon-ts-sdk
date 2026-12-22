import { readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  checkAddonScopes,
  findChrome,
  generateFromSpec,
  startLocalHost,
  type LocalHostOptions,
} from "create-clockify-addon";
import { createSqliteDatabase } from "../src/stores/sqlite";

const spec = {
  specVersion: 2,
  key: "forms",
  name: "Forms",
  description: "Has a form for each action.",
  runtime: "node",
  store: "sqlite",
  components: {
    open: {
      type: "sidebar",
      actions: {
        add: {
          body: {
            name: "string",
            note: "string?",
            from: "date?",
            tags: "string[]?",
            limit: "integer?",
          },
        },
        flags: { body: { on: "boolean" } },
        log: { body: { hours: "number" } },
        report: { query: { day: "date" } },
        save: { path: "/actions/open-save", body: { n: "string" } },
      },
    },
    staff: { type: "widget", accessLevel: "ADMINS", width: 300, height: 300 },
  },
  actions: {
    save: { body: { n: "string" } },
    close: { accessLevel: "ADMINS", body: { why: "string" } },
  },
};

it(
  "gives each action that a form can call a generated form that works",
  {
    timeout: 300_000,
  },
  async (test) => {
    const directory = resolve(import.meta.dirname, `../.forms-${crypto.randomUUID()}`);
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await generateFromSpec({ directory, spec: spec as never });
    const handlers = join(directory, "src/handlers");
    const page = (id: string) => readFile(join(handlers, `components.${id}.ts`), "utf8");
    // An admin's action is on the page that only admins open.
    expect(await page("open")).not.toContain("/actions/close");
    expect(await page("staff")).toContain("/actions/close");
    // A form sends no query, so the action keeps its finding.
    expect(await page("open")).not.toContain("/actions/report");
    const { findings: all } = await checkAddonScopes({ directory });
    // Nobody wrote a handler here, so each one has its finding too.
    const findings = all.filter(({ code }) => code !== "E_HANDLER_STUB");
    expect(findings.map(({ code, item }) => [code, item])).toEqual([
      ["E_ACTION_UNREACHABLE", "components.open.actions.report"],
    ]);
    expect(findings[0]?.message).toContain("declare day under body and not under query");
    if (!findChrome()) return test.skip("Chrome or Chromium is not installed; set CHROME_PATH.");
    for (const id of [
      "components.open.actions.add",
      "components.open.actions.flags",
      "components.open.actions.log",
      "components.open.actions.save",
      "actions.save",
    ])
      await writeFile(
        join(handlers, `${id}.ts`),
        `import type { ActionHandler } from "../generated/handlers.js";
const handler: ActionHandler<"${id}"> = (ctx) => ({ message: "${id} " + JSON.stringify(ctx.body) });
export default handler;
`,
      );
    const { addon } = (await import(join(directory, "src/generated/addon.ts"))) as {
      addon: LocalHostOptions["addon"];
    };
    const db = createSqliteDatabase(":memory:");
    const host = await startLocalHost({ addon, db });
    onTestFinished(async () => {
      await host.close();
      await db.close();
    });
    await host.install();
    const notice = "document.querySelector('[data-notice]')";
    const { acted } = await host.screenshot("/components/open", {
      waitFor: notice,
      async act(browser) {
        const send = async (form: string) => {
          await browser.click(`#${form} button[type=submit]`);
          await browser.waitFor(
            `${notice}.textContent.startsWith('components') || ${notice}.textContent.startsWith('actions')`,
          );
          return browser.evaluate(`${notice}.textContent`);
        };
        await browser.fill("#add-name", "x");
        const added = await send("add");
        const flagged = await send("flags");
        await browser.fill("#log-hours", "7.5");
        // The browser marks a value that the field does not take, and a screen reader says so.
        const fits = await browser.evaluate("document.querySelector('#log-hours').validity.valid");
        const logged = await send("log");
        await browser.fill("#save-n", "one");
        const saved = await send("save");
        await browser.fill("#save_2-n", "two");
        const again = await send("save_2");
        const doubled = await browser.evaluate(
          "[...document.querySelectorAll('[id]')].map(({ id }) => id).filter((id, i, all) => all.indexOf(id) !== i)",
        );
        return { added, flagged, fits, logged, saved, again, doubled };
      },
    });
    expect(acted).toEqual({
      added: 'components.open.actions.add {"name":"x"}',
      flagged: 'components.open.actions.flags {"on":false}',
      fits: true,
      logged: 'components.open.actions.log {"hours":7.5}',
      saved: 'actions.save {"n":"one"}',
      again: 'components.open.actions.save {"n":"two"}',
      doubled: [],
    });
  },
);
