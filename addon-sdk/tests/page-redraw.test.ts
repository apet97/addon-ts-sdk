import { expect, it, onTestFinished } from "vitest";
import { findChrome, startLocalHost } from "create-clockify-addon";
import { action, component, defineAddon, dropdown, text } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import {
  date,
  form,
  FormError,
  hidden,
  html,
  pageScript,
  pageStyle,
  parseForm,
  parseQuery,
  rowPart,
  table,
} from "../src/ui/blocks";
import { defineComponent } from "../src/ui/component";

const scriptPath = "/assets/page.js";
const stylePath = "/assets/page.css";
const clients = Array.from({ length: 200 }, (_, index) => `c${index}`);
const period = [
  date({ id: "from", name: "From", value: "2026-12-01", required: true }),
  date({ id: "to", name: "To", value: "2026-12-31", required: true }),
];
const rule = [
  text({ id: "name", name: "Name", value: "", required: true }),
  {
    ...dropdown({ id: "client", name: "Client", value: "", allowedValues: clients }),
    labels: Object.fromEntries(clients.map((id, index) => [id, `Client <${index}>`])),
  },
];
const note = text({ id: "note", name: "Note", value: "" });
const target = [hidden({ id: "rule", value: "" })];

const addon = defineAddon({
  key: "redraw",
  name: "Redraw",
  store: "sqlite",
  assets: {
    [scriptPath]: {
      type: "module",
      body: pageScript({ "/components/rules": [["Reset", "/actions/reset"]] }),
    },
    [stylePath]: { type: "style", body: pageStyle },
  },
  components: {
    rules: component.sidebar({
      async handler(ctx) {
        const shown = parseQuery(period, ctx.request.query);
        if (shown.to < shown.from) throw new FormError({ to: "Choose a day after From." });
        const rules = (await ctx.storage.list<{ name: string; client: string }>("rules")).items;
        const part = rowPart(ctx.request.query, { limit: 10 });
        return defineComponent({
          title: "Rules",
          scriptPath,
          stylePath,
          body: [
            form({ id: "period", fields: period, submit: "Show", values: shown }),
            html`<p id="shown">${shown.from} to ${shown.to}</p>`,
            form({
              id: "note",
              action: "/actions/note",
              fields: [note],
              submit: "Send",
              values: {},
            }),
            form({ id: "add", action: "/actions/add", fields: rule, submit: "Add", values: {} }),
            table({
              caption: "Rules",
              rows: rules,
              key: ({ key }) => key,
              empty: "No rules.",
              pageSize: 2,
              columns: [
                { label: "Name", value: ({ value }) => value.name, rowHeader: true },
                { label: "Client", value: ({ value }) => value.client },
                {
                  label: "Change",
                  value: ({ key }) =>
                    form({
                      id: `remove-${key}`,
                      action: "/actions/remove",
                      fields: [hidden({ id: "rule", value: key })],
                      submit: "Remove",
                    }),
                },
              ],
            }),
            table({
              caption: "Entries",
              rows: Array.from(
                { length: Math.min(10, 34 - part.offset) },
                (_, i) => part.offset + i,
              ),
              total: 34,
              part,
              key: String,
              empty: "No entries.",
              columns: [{ label: "Entry", value: (row) => `Entry ${row}` }],
            }),
          ],
        })(ctx);
      },
    }),
  },
  actions: {
    note: action({ handler: () => ({ message: "Noted." }) }),
    reset: action({
      async handler(ctx) {
        for (const { key } of (await ctx.storage.list("rules")).items)
          await ctx.storage.delete("rules", key);
        return { message: "All rules are gone." };
      },
    }),
    add: action({
      async handler(ctx) {
        const input = parseForm(rule, ctx.body);
        if (input.name === "taken") throw new FormError({ name: "This name is taken." });
        await ctx.storage.put("rules", input.name, input);
        return { message: `Added ${input.name}.` };
      },
    }),
    remove: action({
      async handler(ctx) {
        const { rule: key } = parseForm(target, ctx.body);
        await ctx.storage.delete("rules", key);
        return { message: `Removed ${key}.` };
      },
    }),
  },
});

const notice = "document.querySelector('[data-notice]')";
const said = (words: string) => `${notice}.textContent.includes(${JSON.stringify(words)})`;

it(
  "draws the page again after an action, a new period, a row button and a next page",
  { timeout: 300_000 },
  async (test) => {
    if (!findChrome()) return test.skip("Chrome or Chromium is not installed; set CHROME_PATH.");
    const db = createSqliteDatabase(":memory:");
    const host = await startLocalHost({ addon, db });
    onTestFinished(async () => {
      await host.close();
      await db.close();
    });
    await host.install();
    const shot = await host.screenshot("/components/rules", {
      waitFor: notice,
      async act(page) {
        const table = (caption: string) =>
          `document.querySelector('[role=region][aria-label=${caption}]')`;
        const press = async (selector: string, words: string) => {
          await page.evaluate(
            `(() => { const b = document.querySelector(${JSON.stringify(selector)}); b.focus(); b.click(); })()`,
          );
          await page.waitFor(said(words));
        };
        const focus = () =>
          page.evaluate(
            "(document.activeElement.form?.id ?? document.activeElement.getAttribute('aria-label') ?? document.activeElement.tagName)",
          );
        // Save a rule and see the new list. What a person typed in another form stays.
        await page.fill("#note-note", "half a sentence");
        for (const name of ["b", "a", "d", "c"]) {
          await page.fill("#add-name", name);
          await page.fill("#add-client", "c7");
          await press("#add button", `Added ${name}.`);
          expect(await page.evaluate("document.querySelector('#add-name').value")).toBe("");
        }
        expect(await page.text("#add-client option:nth-child(9)")).toBe("Client <7>");
        expect(await page.evaluate("document.querySelector('#note-note').value")).toBe(
          "half a sentence",
        );
        expect(await focus()).toBe("add");
        expect(await page.evaluate(`${table("Rules")}.querySelectorAll('tbody tr').length`)).toBe(
          4,
        );
        // A refusal keeps the text and marks the field.
        await page.fill("#add-name", "taken");
        await page.click("#add button");
        await page.waitFor("document.querySelector('#add-name-error').textContent");
        expect(await page.evaluate("document.querySelector('#add-name').value")).toBe("taken");
        expect(await page.evaluate("document.activeElement.id")).toBe("add-name");
        await page.fill("#add-name", "");
        // A button in a row on the second page: the table stays on that page and gets the focus.
        await page.click("nav[aria-label='Pages of Rules'] button:last-child");
        await press("#remove-c button", "Removed c.");
        expect(await page.evaluate(`${table("Rules")}.innerText.includes('d')`)).toBe(true);
        expect(await page.text("nav[aria-label='Pages of Rules'] output")).toBe("Page 2 of 2");
        expect(await focus()).toBe("Rules");
        // Choose a period.
        await page.fill("#period-from", "2026-11-01");
        await page.fill("#period-to", "2026-11-30");
        await press("#period button", "up to date");
        expect(await page.text("#shown")).toBe("2026-11-01 to 2026-11-30");
        // The next page of a long list keeps the period.
        await press("nav[data-part] button:last-child", "Page 2 of 4, 34 rows");
        expect(await page.text("#shown")).toBe("2026-11-01 to 2026-11-30");
        expect(await page.evaluate(`${table("Entries")}.innerText.includes('Entry 10')`)).toBe(
          true,
        );
        expect(await page.evaluate("document.activeElement.textContent")).toBe("Next page");
        expect(await page.evaluate("location.search")).toBe(
          "?from=2026-11-01&to=2026-11-30&page=2",
        );
        // An invalid period marks the field and changes nothing.
        await page.fill("#period-to", "2026-10-01");
        await page.click("#period button");
        await page.waitFor("document.querySelector('#period-to-error').textContent");
        expect(await page.text("#shown")).toBe("2026-11-01 to 2026-11-30");
        // A page action draws the page too, and its button stays.
        await page.click("main > button");
        await page.waitFor(said("All rules are gone."));
        await page.waitFor("document.body.innerText.includes('No rules.')");
        expect(await page.evaluate("document.querySelectorAll('main > button').length")).toBe(1);
        expect(await page.evaluate("document.documentElement.outerHTML.includes('eyJ')")).toBe(
          false,
        );
        return page.evaluate("location.href");
      },
    });
    expect(shot.acted).not.toContain("auth_token");
    expect(shot.outside).toEqual([]);
    const reads = shot.requests.filter(({ url }) => url.includes("/components/rules"));
    expect(reads.length).toBeGreaterThan(8);
    expect(reads.slice(1).filter(({ url }) => url.includes("auth_token"))).toEqual([]);
  },
);
