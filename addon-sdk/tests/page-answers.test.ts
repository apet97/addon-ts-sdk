import { expect, it, onTestFinished } from "vitest";
import { findChrome, startLocalHost, type HostPage } from "create-clockify-addon";
import {
  action,
  checkbox,
  component,
  csv,
  defineAddon,
  HttpError,
  httpResponse,
  linkPage,
  number,
  text,
} from "../src/define";
import {
  date,
  file,
  form,
  hidden,
  html,
  MAX_TEXT_LENGTH,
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
const timeout = 300_000;
const choice = (id: string) => [
  text({ id, name: id, value: "" }),
  checkbox({ id: `${id}-all`, name: "All", value: false }),
];
const upload = [
  text({ id: "title", name: "Title", value: "" }),
  file({ id: "csv", name: "File", accept: ".csv", required: true }),
];
const month = [text({ id: "month", name: "Month", value: "2026-11" })];
const range = [
  date({ id: "from", name: "First day" }),
  number({ id: "most", name: "At most", value: 5 }),
];
const flag = [checkbox({ id: "on", name: "On", value: true })];

/** A call that waits until the test opens its door, so the test decides which answer comes first. */
function doors() {
  const waiting = new Map<string, () => void>();
  return {
    wait: (name: string) => new Promise<void>((done) => waiting.set(name, done)),
    async open(name: string) {
      await expect.poll(() => waiting.has(name)).toBe(true);
      waiting.get(name)!();
      waiting.delete(name);
    },
  };
}

function build(door: ReturnType<typeof doors>, calls: unknown[]) {
  let decided = false;
  return defineAddon({
    key: "answers",
    name: "Answers",
    store: "memory",
    assets: {
      [scriptPath]: { type: "module", body: pageScript() },
      [stylePath]: { type: "style", body: pageStyle },
    },
    components: {
      page: component.sidebar({
        async handler(ctx) {
          const q = parseQuery(choice("q"), ctx.request.query);
          const z = parseQuery(choice("z"), ctx.request.query);
          const part = rowPart(ctx.request.query, { limit: 10 });
          if (part.page === 3) await door.wait("page 3");
          return defineComponent({
            title: "Answers",
            scriptPath,
            stylePath,
            body: [
              form({ id: "q", fields: choice("q"), submit: "Q", values: q }),
              form({ id: "z", fields: choice("z"), submit: "Z", values: z }),
              html`<p id="shown">q=${q.q} z=${z.z} page=${part.page}</p>`,
              table({
                caption: "Long",
                rows: Array.from({ length: 10 }, (_, index) => part.offset + index),
                total: 40,
                part,
                key: String,
                empty: "None",
                columns: [{ label: "Row", value: (row) => row }],
              }),
              table({
                caption: "Rows",
                rows: Array.from({ length: 60 }, (_, index) => `r${index}`),
                key: String,
                empty: "None",
                columns: [
                  { label: "Row", value: (row) => row, rowHeader: true },
                  {
                    label: "Change",
                    value: (row) =>
                      form({
                        id: `ok-${row}`,
                        action: row === "r0" ? "/actions/slow" : "/actions/quick",
                        fields: [hidden({ id: "id", value: row })],
                        submit: "OK",
                      }),
                  },
                ],
              }),
              form({
                id: "upload",
                action: "/actions/upload",
                fields: upload,
                submit: "Send",
                values: {},
              }),
              form({
                id: "export",
                action: "/actions/export",
                fields: month,
                submit: "Export",
                values: {},
              }),
              form({
                id: "range",
                action: "/actions/range",
                fields: range,
                submit: "Explain",
                values: {},
              }),
              form({
                id: "flag",
                action: "/actions/flag",
                fields: flag,
                submit: "Send",
                values: {},
              }),
            ],
          })(ctx);
        },
      }),
      own: component.widget({
        width: 300,
        height: 300,
        handler: () =>
          httpResponse({
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
            body:
              `<!doctype html><html><head><script type="module" src="${scriptPath}"></script></head>` +
              `<body><h1>Own page</h1><p>Calls: ${calls.length}</p>` +
              form({ id: "own", action: "/actions/quick", fields: [], submit: "Go" }).value +
              "</body></html>",
          }),
      }),
    },
    actions: {
      slow: action({
        async handler() {
          calls.push("slow");
          await door.wait("slow");
          throw new HttpError(409, "The slow action refused.");
        },
      }),
      quick: action({
        handler() {
          calls.push("quick");
          return { message: "Quick done." };
        },
      }),
      upload: action({
        handler(ctx) {
          const { title, csv } = parseForm(upload, ctx.body);
          calls.push(csv.length > 100 ? csv.length : csv);
          return { message: `Read ${title}.` };
        },
      }),
      export: action({
        handler(ctx) {
          const name = parseForm(month, ctx.body).month;
          calls.push(name);
          const filename = name === "2026-10" ? "Plaća 1.csv" : name;
          return csv(["Name"], [["Šime"]], { filename });
        },
      }),
      range: action({
        handler(ctx) {
          calls.push(parseForm(range, ctx.body));
          return { message: "Explained." };
        },
      }),
      flag: action({
        body: { on: "boolean" },
        handler(ctx) {
          calls.push(ctx.body.on);
          return { message: `The flag is ${ctx.body.on}.` };
        },
      }),
      invite: action({
        handler: async (ctx) => ({ url: await ctx.links.url("once", { subject: "week" }) }),
      }),
    },
    links: {
      once: linkPage({
        title: "Decision",
        scriptPath,
        stylePath,
        handler: () =>
          decided
            ? httpResponse({ status: 401 })
            : html`<p>The week of Ann.</p>
                ${form({ id: "decide", action: "/links/once", fields: [], submit: "Approve" })}`,
        submit() {
          decided = true;
          return { message: "You approved it." };
        },
      }),
    },
  });
}

type Host = Awaited<ReturnType<typeof startLocalHost>>;

/** Open a page of the add-on in Chrome, or skip the test without Chrome. */
async function visit(
  skip: (why: string) => void,
  path: string,
  act: (
    page: HostPage,
    more: { door: ReturnType<typeof doors>; calls: unknown[]; host: Host },
  ) => Promise<void>,
) {
  if (!findChrome()) return skip("Chrome or Chromium is not installed; set CHROME_PATH.");
  const door = doors();
  const calls: unknown[] = [];
  const host = await startLocalHost({ addon: build(door, calls) });
  onTestFinished(() => host.close());
  await host.install();
  await host.screenshot(path, {
    waitFor: "document.querySelector('[data-notice]')",
    act: (page) => act(page, { door, calls, host }),
  });
}

const notice = "document.querySelector('[data-notice]').textContent";
const button = (id: string) => `document.querySelector('#${id} button[type=submit]')`;
const press = (page: HostPage, id: string) =>
  page.evaluate(`(() => { ${button(id)}.focus(); ${button(id)}.click(); })()`);

it("shows each answer when several actions of a page run at the same time", { timeout }, (test) =>
  visit(test.skip, "/components/page", async (page, { door, calls }) => {
    await page.evaluate("document.querySelector('#ok-r0').before('mark')");
    await press(page, "ok-r0");
    await press(page, "ok-r1");
    await page.waitFor(`${notice} === 'Quick done.'`);
    // The page is a new one, and the form of the first row still waits.
    expect(await page.evaluate("document.body.textContent.includes('mark')")).toBe(false);
    expect(await page.text("#ok-r0 output")).toBe("Working…");
    // The field with the ID id does not hide the form, so its button keeps the focus.
    expect(await page.evaluate(`document.activeElement === ${button("ok-r1")}`)).toBe(true);
    await press(page, "ok-r0");
    await door.open("slow");
    await page.waitFor("document.querySelector('#ok-r0 output').dataset.outcome === 'failed'");
    expect(await page.text("#ok-r0 output")).toBe("The slow action refused.");
    expect(calls).toEqual(["slow", "quick"]);
  }),
);

it(
  "keeps the choice of each form, and only the latest request changes the page",
  { timeout },
  (test) =>
    visit(test.skip, "/components/page", async (page, { door }) => {
      const shown = (words: string) =>
        page.waitFor(`document.querySelector('#shown').textContent === '${words}'`);
      await page.evaluate(
        "document.querySelector('nav[aria-label=\"Pages of Rows\"] button:last-child').click()",
      );
      const rows = () => page.text("nav[aria-label='Pages of Rows'] output");
      const next = "nav[data-part] button:last-child";
      await page.click(next);
      await shown("q= z= page=2");
      // An unsent text, the page of a table and the scroll position stay.
      expect(await rows()).toBe("Page 2 of 3");
      await page.fill("#q-q", "aa");
      await press(page, "q");
      // A new choice starts each list at its first page, and an empty box is sent as empty.
      await shown("q=aa z= page=1");
      expect(await rows()).toBe("Page 1 of 3");
      await page.waitFor(`${notice} === 'The page is up to date.'`);
      expect(await page.evaluate("location.search")).toBe("?q=aa&q-all=");
      await page.fill("#z-z", "bb");
      await press(page, "z");
      await shown("q=aa z=bb page=1");
      await page.click(next);
      await shown("q=aa z=bb page=2");
      // The third page answers after a newer choice: it changes neither the page nor the address.
      await page.click(next);
      await page.fill("#q-q", "cc");
      await press(page, "q");
      await shown("q=cc z=bb page=1");
      await door.open("page 3");
      await page.evaluate("new Promise((done) => setTimeout(done, 300))");
      expect(await page.text("#shown")).toBe("q=cc z=bb page=1");
      expect(await page.evaluate("location.search")).toBe("?z=bb&z-all=&q=cc&q-all=");
      await page.evaluate("scrollTo(0, 200)");
      await page.evaluate(`${button("ok-r1")}.click()`);
      await page.waitFor(`${notice} === 'Quick done.'`);
      expect(await page.text("#shown")).toBe("q=cc z=bb page=1");
      expect(await page.evaluate("scrollY")).toBe(200);
    }),
);

it("draws a page again that has no element with the ID app", { timeout }, (test) =>
  visit(test.skip, "/components/own", async (page) => {
    for (const calls of [1, 2]) {
      await press(page, "own");
      await page.waitFor(`document.body.textContent.includes('Calls: ${calls}')`);
      await page.waitFor(`${notice} === 'Quick done.'`);
    }
    expect(await page.text()).toContain("Own page");
  }),
);

it("ends a link page whose link worked once", { timeout }, (test) =>
  visit(test.skip, "/components/page", async (page) => {
    const { url } = JSON.parse(
      String(
        await page.evaluate(
          "(async () => { const url = performance.getEntriesByType('navigation')[0].name; return (await fetch('/actions/invite', { method: 'POST', headers: { 'x-addon-token': new URL(url).searchParams.get('auth_token') } })).text(); })()",
        ),
      ),
    ) as { url: string };
    await page.goto(url);
    await page.waitFor("document.querySelector('#decide')");
    await press(page, "decide");
    await page.waitFor(`${notice} !== ''`);
    expect(await page.evaluate(notice)).toBe("You approved it.");
    expect(await page.text()).toContain("The week of Ann.");
    expect(await page.evaluate("document.forms.length")).toBe(0);
  }),
);

it(
  "saves the file that an action answers with, and keeps the choices of its form",
  { timeout },
  (test) =>
    visit(test.skip, "/components/page", async (page, { calls }) => {
      // Take the file from the page, so that the test writes nothing to the downloads folder.
      await page.evaluate(`(() => {
      window.saved = [];
      const files = new Map();
      URL.createObjectURL = (file) => (files.set("blob:test", file), "blob:test");
      HTMLAnchorElement.prototype.click = async function () {
        window.saved.push([this.download, await files.get(this.href).text()]);
      };
    })()`);
      await page.fill("#export-month", "2026-10");
      await press(page, "export");
      await page.waitFor(`${notice} === 'The download of Plaća 1.csv started.'`);
      expect(await page.evaluate("JSON.stringify(window.saved)")).toBe(
        JSON.stringify([["Plaća 1.csv", "Name\nŠime\n"]]),
      );
      expect(calls).toEqual(["2026-10"]);
      expect(await page.evaluate("document.querySelector('#export-month').value")).toBe("2026-10");
      for (const name of [
        "Smith; Jones 2026-11.csv",
        "Šime; Jones.csv",
        "Acme filename*=UTF-8''payroll.html ; x.csv",
        "Discount 100% filename*=UTF-8''50%.csv",
      ]) {
        await page.fill("#export-month", name);
        await press(page, "export");
        await page.waitFor(`${notice} === ${JSON.stringify(`The download of ${name} started.`)}`);
        expect(await page.evaluate("window.saved.at(-1)[0]")).toBe(name);
      }
    }),
);

it(
  "marks a date or a number that the browser cannot read, and does not send it as an empty field",
  { timeout },
  (test) =>
    visit(test.skip, "/components/page", async (page, { calls }) => {
      const error = (id: string) => page.text(`#range-${id}-error`);
      const explain = "document.querySelector('#range output').textContent";
      // As with a day and a month without a year, the field shows a text and its value is empty.
      await page.evaluate(
        "(() => { document.querySelector('#range-most').select(); document.execCommand('insertText', false, '1e'); })()",
      );
      expect(
        await page.evaluate(
          "(({ value, validity }) => [value, validity.badInput])(document.querySelector('#range-most'))",
        ),
      ).toEqual(["", true]);
      await press(page, "range");
      await page.waitFor(`${explain} === 'Correct the marked fields and try again.'`);
      expect([await error("from"), await error("most")]).toEqual(["", "Error: Enter a number."]);
      await page.fill("#range-most", "7");
      // No script can type a part of a date, so the field says here what it says then.
      await page.evaluate(
        "Object.defineProperty(document.querySelector('#range-from'), 'validity', { value: { badInput: true }, configurable: true })",
      );
      await press(page, "range");
      await page.waitFor("document.querySelector('#range-from-error').textContent");
      expect([await error("from"), await error("most")]).toEqual([
        "Error: Enter a full date that exists.",
        "",
      ]);
      expect(calls).toEqual([]);
      await page.evaluate("delete document.querySelector('#range-from').validity");
      await press(page, "range");
      await page.waitFor(`${notice} === 'Explained.'`);
      expect(calls).toHaveLength(1);
    }),
);

it("sends the text of a file, and false for an empty box", { timeout }, (test) =>
  visit(test.skip, "/components/page", async (page, { calls }) => {
    const choose = (parts: string) =>
      page.evaluate(
        `(() => { const files = new DataTransfer(); files.items.add(new File([${parts}], 'a.csv')); document.querySelector('#upload-csv').files = files.files; })()`,
      );
    const failed = (words: string) =>
      page.waitFor(
        `document.querySelector('#upload').innerText.includes(${JSON.stringify(words)})`,
      );
    await page.fill("#upload-title", "week");
    await press(page, "upload");
    await failed("Choose a file that has text.");
    await choose("new Uint8Array([0xff, 0xfe, 0x61, 0x00])");
    await press(page, "upload");
    await failed("The page could not read the file. Save it as UTF-8 text and choose it again.");
    await choose(`'x'.repeat(${2 * MAX_TEXT_LENGTH})`);
    await press(page, "upload");
    await failed("The form is larger than the add-on accepts.");
    await choose("'user,start\\r\\nä,1'");
    // Another action draws the page again: the chosen file stays.
    await press(page, "ok-r1");
    await page.waitFor(`${notice} === 'Quick done.'`);
    await press(page, "upload");
    await page.waitFor(`${notice} === 'Read week.'`);
    expect(calls).toEqual(["quick", "user,start\nä,1"]);
    expect(await page.evaluate("document.querySelector('#upload-csv').files.length")).toBe(0);
    await choose("'x'.repeat(1000000)");
    await press(page, "upload");
    await expect.poll(() => calls.at(-1)).toBe(1_000_000);
    await page.evaluate("document.querySelector('#flag-on').click()");
    await press(page, "flag");
    await page.waitFor(`${notice} === 'The flag is false.'`);
  }),
);
