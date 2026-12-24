import { expect, it, onTestFinished } from "vitest";
import { findChrome, startLocalHost, type HostPage } from "create-clockify-addon";
import { action, component, defineAddon, dropdown, text } from "../src/define";
import {
  form,
  html,
  list,
  pageScript,
  pageStyle,
  parseForm,
  rowPart,
  table,
} from "../src/ui/blocks";
import { defineComponent } from "../src/ui/component";

const scriptPath = "/assets/page.js";
const stylePath = "/assets/page.css";
/** A project name as people type it: no space in it, and longer than a narrow page. */
const LONG = "Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft";
const fields = [
  text({ id: "title", name: "Title", value: "", required: true, placeholder: "Week 51" }),
  dropdown({ id: "project", name: "Project", value: "Ana", allowedValues: ["Ana", LONG] }),
];
let release = () => {};
/** As long as the address of a feed or of an export on a host with a long name. */
const ADDRESS = `https://${LONG}.example/${LONG}?token=${"x".repeat(240)}`;

const addon = defineAddon({
  key: "look",
  name: "Look",
  store: "memory",
  assets: {
    [scriptPath]: { type: "module", body: pageScript() },
    [stylePath]: { type: "style", body: pageStyle },
  },
  components: {
    page: component.sidebar({
      async handler(ctx) {
        const part = rowPart(ctx.request.query, { limit: 2 });
        if (part.page === 2) await new Promise<void>((done) => (release = done));
        return defineComponent({
          title: LONG,
          scriptPath,
          stylePath,
          body: [
            LONG,
            html`<h2>${LONG}</h2>`,
            form({ id: "settings", action: "/actions/save", fields, submit: "Save", values: {} }),
            list({ label: "Names", items: [LONG], key: String, value: String, empty: "None" }),
            form({ id: "rotate", action: "/actions/rotate", fields: [], submit: "Rotate" }),
            table({
              caption: "Projects",
              rows: [LONG, "Ana"],
              key: String,
              empty: "None",
              columns: [
                { label: "Project", value: String, rowHeader: true },
                { label: "Hours", value: () => "7.25" },
                { label: "Status", value: () => "Waiting for the approval of the manager" },
                {
                  label: "Change",
                  value: (row) =>
                    form({
                      id: `ok-${row.length}`,
                      action: "/actions/save",
                      fields: [],
                      submit: "Approve",
                    }),
                },
              ],
            }),
            table({
              caption: "Entries",
              rows: [part.offset, part.offset + 1],
              total: 4,
              part,
              key: String,
              empty: "None",
              columns: [{ label: "Entry", value: (row) => row }],
            }),
          ],
        })(ctx);
      },
    }),
  },
  actions: {
    rotate: action({
      handler: () => ({ message: `New address: ${ADDRESS}` }),
    }),
    save: action({ handler: (ctx) => void parseForm(fields, ctx.body) }),
  },
});

const wide = "document.documentElement.scrollWidth - document.documentElement.clientWidth";
const tableHides = `(() => { const region = document.querySelector('[role=region]'); return region.scrollWidth - region.clientWidth; })()`;
/** The controls that the result bar covers completely when they get the focus at the lower edge of the frame. */
const behindTheBar = `[...document.querySelectorAll('button, input, select, [tabindex="0"]')].filter((control) => {
  document.activeElement.blur();
  scrollTo(0, scrollY + control.getBoundingClientRect().bottom - innerHeight);
  control.focus();
  const [box, bar] = [control, document.querySelector('[data-notice]')].map((element) => element.getBoundingClientRect());
  return box.top >= bar.top && box.bottom <= bar.bottom;
}).map((control) => control.outerHTML)`;
/** The WCAG contrast of the color of an element, or of a part of it, on the background of the page. */
const contrast = (selector: string, part = "") => `(() => {
  const light = (color) => {
    const [r, g, b] = color.match(/[\\d.]+/g).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const text = light(getComputedStyle(document.querySelector(${JSON.stringify(selector)}), ${JSON.stringify(part)}).color);
  const back = light(getComputedStyle(document.documentElement).backgroundColor);
  return (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05);
})()`;

it("keeps its text in a narrow page, marks a wrong field and says that it loads", async ({
  skip,
}) => {
  if (!findChrome()) return skip("Chrome or Chromium is not installed; set CHROME_PATH.");
  const host = await startLocalHost({ addon });
  onTestFinished(() => host.close());
  await host.install();
  const use = (width: number, theme: string, act: (page: HostPage) => Promise<void>) =>
    host.screenshot("/components/page", { width, theme, act });

  await use(320, "DEFAULT", async (page) => {
    expect.soft(await page.evaluate(wide)).toBe(0);
    expect
      .soft(
        await page.evaluate(
          "['h1', 'h2', 'p'].map((name) => parseFloat(getComputedStyle(document.querySelector(name)).fontSize))",
        ),
      )
      .toEqual([18, 16, 14]);
    // The button of a form and the text after it do not read as one group.
    expect
      .soft(
        await page.evaluate(
          "document.querySelector('ul').getBoundingClientRect().top - document.querySelector('#settings button').getBoundingClientRect().bottom",
        ),
      )
      .toBeGreaterThanOrEqual(16);
  });
  await use(280, "DEFAULT", async (page) => {
    await page.click("#rotate button");
    await page.waitFor(
      "document.querySelector('[data-notice]').textContent.startsWith('New address')",
    );
    await page.waitFor("parseFloat(document.documentElement.style.scrollPaddingBottom) > 0");
    expect.soft(await page.evaluate(behindTheBar)).toEqual([]);
  });
  await use(720, "DARK", async (page) => {
    // One long name does not push the button at the end of each row out of the table.
    expect.soft(await page.evaluate(tableHides)).toBe(0);
    expect
      .soft(await page.evaluate(contrast("#settings-title", "::placeholder")))
      .toBeGreaterThan(4.5);

    await page.click("#settings button");
    await page.waitFor("document.querySelector('#settings-title-error').textContent");
    expect
      .soft(
        await page.evaluate(
          "getComputedStyle(document.querySelector('#settings-title')).borderColor === getComputedStyle(document.querySelector('#settings-title-error')).color",
        ),
      )
      .toBe(true);

    await page.click("nav button:last-child");
    expect.soft(await page.text("[data-notice]")).toBe("Loading…");
    await expect
      .poll(() => {
        release();
        return page.text("#app");
      })
      .toContain("Page 2 of 2");
  });
}, 300_000);
