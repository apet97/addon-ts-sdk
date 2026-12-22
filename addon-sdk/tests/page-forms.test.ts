import { findChrome, startLocalHost } from "create-clockify-addon";
import { expect, it, onTestFinished } from "vitest";
import {
  answersOf,
  asks,
  formsOf,
  requestOf,
} from "../../create-clockify-addon/src/page-forms.mjs";
import { pageUse } from "../../create-clockify-addon/src/page-use.mjs";
import { watchSecrets } from "../../create-clockify-addon/src/typed-secrets.mjs";
import { workSeen } from "../../create-clockify-addon/src/work-seen.mjs";
import {
  action,
  checkbox,
  component,
  defineAddon,
  dropdown,
  dropdownMultiple,
  link,
  number,
  text,
} from "../src/define";
import { date, file, form, hidden, pageScript, pageStyle, secret } from "../src/ui/blocks";
import { defineComponent } from "../src/ui/component";

const people = ["ann", "bob", "cid", "dan", "eve", "fay", "gus", "hal"];
/** One field of each kind, filled in and empty. */
const fields = [
  hidden({ id: "rule", value: 'new "one" & <more>' }),
  text({ id: "note", name: "Note", value: "one\ntwo <b>" }),
  text({ id: "month", name: "Month", value: "", description: "Write it as YYYY-MM." }),
  text({ id: "startDay", name: "Start day", value: "", placeholder: "YYYY-MM-DD" }),
  text({ id: "zone", name: "Zone", value: "", description: "A zone, such as Europe/Berlin." }),
  text({ id: "projectId", name: "Project", value: "" }),
  text({ id: "shown", name: "Link", value: "https://addon.example", readOnly: true }),
  number({ id: "hours", name: "Hours", value: 0, fractions: true }),
  checkbox({ id: "monthly", name: "Every month", value: false }),
  checkbox({ id: "paused", name: "Pause the mails", value: false }),
  checkbox({ id: "copy", name: "Copy", value: true }),
  link({ id: "address", name: "Address", value: "" }),
  date({ id: "until", name: "Until" }),
  dropdown({ id: "period", name: "Period", value: "week", allowedValues: ["month", "week"] }),
  dropdown({ id: "kind", name: "Kind", value: "", allowedValues: ["a", "b"] }),
  {
    ...dropdown({ id: "person", name: "Person", value: "", allowedValues: people }),
    labels: { ann: "Ann <Lee>" },
  },
  dropdownMultiple({ id: "days", name: "Days", value: ["2"], allowedValues: ["1", "2", "3"] }),
  dropdownMultiple({ id: "extra", name: "Extra", value: [], allowedValues: ["x", "y"] }),
  secret({ id: "hook", name: "Hook", set: true }),
  file({ id: "rows", name: "Rows", description: "Use the columns: email, project, start, end." }),
];
/** Each field shows its own value. */
const values = {} as never;
const markup = form({
  id: "all",
  action: "/actions/save",
  fields,
  submit: "Save <all>",
  values,
}).value;
const world = {
  now: Date.parse("2026-12-22T09:00:00Z"),
  email: "owner@example.invalid",
  address: "https://receiver.invalid/",
  secret: "typed",
  used: (id: string) => id === "cid",
  recordId: (words: string) => (/project/i.test(words) ? "p1" : undefined),
  recordName: (words: string) =>
    /project/i.test(words) ? "Website" : /tag/i.test(words) ? "Urgent" : undefined,
};
interface Field {
  readonly name: string;
  readonly kind: string;
  readonly values: string[];
  readonly label: string;
  readonly hint: string;
  readonly locked: boolean;
  readonly options: { readonly value: string; readonly label: string }[];
}
const read = (html: string) => formsOf(html)[0]!;
const fieldsOf = (html: string) => read(html).fields as unknown as Field[];
const field = (name: string, html = markup) => fieldsOf(html).find((one) => one.name === name)!;
const first = (name: string, said?: string) => answersOf(field(name), world, said)[0];

it("reads each field of a form with what the page says about it", () => {
  const page = `<main><p>Before<br>${markup}<p>After</main>`;
  const all = read(page);
  expect(all).toMatchObject({ id: "all", action: "/actions/save", button: "Save <all>" });
  expect(fieldsOf(page).map(({ name }) => name)).toEqual(fields.map(({ id }) => id));
  expect(field("rule")).toMatchObject({ kind: "hidden", values: ['new "one" & <more>'] });
  // The browser takes the line break out of a field with one line.
  expect(field("note")).toMatchObject({ kind: "text", values: ["onetwo <b>"] });
  expect(field("month")).toMatchObject({ label: "Month", hint: "Write it as YYYY-MM." });
  expect(field("person")).toMatchObject({ kind: "choice", label: "Person", values: [""] });
  expect(field("person").options[1]).toMatchObject({ value: "ann", label: "Ann <Lee>" });
  expect(field("period")).toMatchObject({ kind: "choice", label: "Period", values: ["week"] });
  expect(field("days")).toMatchObject({ kind: "choices", label: "Days", values: ["2"] });
  expect(field("shown").locked).toBe(true);
  expect(asks(all)).toBe(true);
  expect(asks(read(form({ id: "go", action: "/a", fields: [], submit: "Go" }).value))).toBe(false);
});

it("enters what a person would, and corrects it by what the add-on says", () => {
  const entered = Object.fromEntries(fieldsOf(markup).map(({ name }) => [name, first(name)]));
  expect(entered).toMatchObject({
    note: ["onetwo <b>"],
    month: ["2026-12"],
    startDay: ["2026-12-15"],
    zone: ["Europe/Berlin"],
    projectId: ["p1"],
    hours: ["1"],
    monthly: ["true"],
    paused: [],
    copy: ["true"],
    address: ["https://receiver.invalid/"],
    until: ["2026-12-22"],
    period: ["week"],
    kind: ["a"],
    person: ["cid"],
    days: ["2"],
    extra: ["x"],
    hook: ["typed"],
    rows: [
      "email,project,start,end\nowner@example.invalid,Website,2026-12-21T09:00:00,2026-12-21T10:00:00\n",
    ],
  });
  expect(first("note", "Enter a month as YYYY-MM.")).toEqual(["2026-12"]);
  expect(first("note", "Enter one mail address.")).toEqual(["owner@example.invalid"]);
  expect(first("note", "No tag has that name.")).toEqual(["Urgent"]);
  // A plain word after "such as" is no example of a value.
  expect(first("note", "Enter a period, such as the last month.")).toEqual(["2026-12"]);
  expect(first("note", "Such as Europe/Berlin.")).toEqual(["Europe/Berlin"]);
  expect(first("hours", "Enter at least 5 hours.")).toEqual(["5"]);
  expect(answersOf(field("hook"), world)[1]).toEqual(["https://receiver.invalid/typed"]);
  const own = "<form action=/a><input type=number name=n min=5 max=22 step=5 value=''></form>";
  expect(answersOf(field("n", own), world).slice(0, 2)).toEqual([["5"], ["10"]]);
});

it(
  "sends what the page sends when a person presses the button",
  { timeout: 60_000 },
  async (test) => {
    if (!findChrome()) return test.skip("Chrome or Chromium is not installed; set CHROME_PATH.");
    const bodies: unknown[] = [];
    const [scriptPath, stylePath] = ["/assets/page.js", "/assets/page.css"];
    const host = await startLocalHost({
      addon: defineAddon({
        key: "forms",
        name: "Forms",
        store: "memory",
        assets: {
          [scriptPath]: { type: "module", body: pageScript() },
          [stylePath]: { type: "style", body: pageStyle },
        },
        components: {
          page: component.sidebar({
            handler: (ctx) =>
              defineComponent({
                title: "Forms",
                scriptPath,
                stylePath,
                body: form({
                  id: "all",
                  action: "/actions/save",
                  fields,
                  submit: "Save",
                  values,
                }),
              })(ctx),
          }),
        },
        actions: {
          save: action({
            handler(ctx) {
              bodies.push(ctx.body);
              return { message: "Saved." };
            },
          }),
        },
      }),
    });
    onTestFinished(() => host.close());
    await host.install();
    await host.screenshot("/components/page", {
      waitFor: "document.querySelector('#all')",
      async act(page) {
        await page.click("#all button[type=submit]");
        await page.waitFor(
          "document.querySelector('[data-notice]').textContent.includes('Saved.')",
        );
      },
    });
    expect(requestOf(read(markup))).toEqual({ path: "/actions/save", body: bodies[0] });
  },
);

it("corrects a form, looks at the page again and presses the buttons that are there then", async () => {
  const rows: string[] = [];
  const log: string[] = [];
  const page = (query: URLSearchParams) =>
    [
      form({
        id: "view",
        fields: [
          dropdown({ id: "in", name: "In", value: "week", allowedValues: ["week", "year"] }),
        ],
        submit: "Show",
        values: { in: query.get("in") ?? "week" },
      }),
      form({
        id: "add",
        action: "/actions/add",
        fields: [text({ id: "month", name: "Period", value: "" })],
        submit: "Add",
        values: {},
      }),
      ...(rows.length
        ? [
            form({
              id: "remove",
              action: "/actions/remove",
              fields: [dropdown({ id: "row", name: "Row", value: "", allowedValues: rows })],
              submit: "Remove",
              values: {},
            }),
          ]
        : []),
      ...rows.map((id) =>
        form({
          id: `send-${id}`,
          action: "/actions/send",
          fields: [hidden({ id: "row", value: id })],
          submit: "Send",
        }),
      ),
    ]
      .map(({ value }) => value)
      .join("");
  const use = pageUse({
    pages: [{ path: "/components/panel" }],
    world,
    visit: (path: string) => {
      const { search, searchParams } = new URL(path, "https://addon.example");
      if (search) log.push(search);
      return Promise.resolve({ html: page(searchParams) });
    },
    send: (_form: unknown, request: { path: string; body: Record<string, string[]> }) => {
      const { path, body } = request;
      log.push(`${path} ${Object.values(body).join()}`);
      if (path === "/actions/add" && !/^\d{4}-\d{2}$/.test(body.month![0]!))
        return Promise.resolve({ ok: false, errors: { month: "Write it as YYYY-MM." } });
      if (path === "/actions/add") rows.push(`r${rows.length}`);
      if (path === "/actions/remove") rows.splice(rows.indexOf(body.row![0]!), 1);
      return Promise.resolve({ ok: true });
    },
  });
  // The first answer is a guess and the second one is what the refusal asks for. Nothing takes the row away yet.
  expect(await use.walk()).toBe(1);
  expect(log).toEqual(["/actions/add example", "/actions/add 2026-12", "?in=week"]);
  log.length = 0;
  // The button of the new row comes before the form that removes the row.
  expect(await use.walk({ all: true })).toBe(2);
  expect(log).toEqual(["/actions/send r0", "/actions/remove r0", "?in=week"]);
  expect(await use.walk({ all: true })).toBe(0);
  use.again();
  expect(await use.walk()).toBe(1);
});

it("types the secret into both of two forms that share an action and a field, and says which one took it", async () => {
  const draw = (service: string) =>
    form({
      id: service,
      action: "/actions/save",
      fields: [
        text({ id: "service", name: "Service", value: service }),
        secret({ id: "token", name: "Token", set: false }),
      ],
      submit: "Save",
      values,
    }).value;
  const tables = { run: () => Promise.resolve([]) };
  const secrets = watchSecrets(tables, "typed");
  const posted: unknown[] = [];
  const use = pageUse({
    pages: [{ path: "/settings" }],
    world,
    visit: () => Promise.resolve({ html: draw("slack") + draw("teams") }),
    async send(sent: never, { body }: { body: Record<string, string[]> }) {
      posted.push(body);
      const ok = body.service![0] === "slack";
      await secrets.sent(sent, ok);
      return { ok };
    },
  });
  expect(secrets.check()).toBeUndefined();
  await use.walk();
  expect(posted).toEqual([
    { service: ["slack"], token: ["typed"] },
    { service: ["teams"], token: ["typed"] },
  ]);
  expect(secrets.check()).toMatchObject({
    status: "warn",
    message: expect.stringContaining("did not accept an example secret in token of /actions/save."),
  });
});

it("says when a run saw no write and no job at work", () => {
  const all = { declared: ["tags.create"], written: [], jobs: ["sync"], worked: [] };
  expect(workSeen(all)).toMatchObject({
    status: "warn",
    message: expect.stringContaining(
      "no write to Clockify (tags.create) and no work of a job (sync).",
    ),
  });
  expect(workSeen({ ...all, worked: ["sync"] })).toMatchObject({
    status: "pass",
    message: expect.stringContaining("It did not see tags.create:"),
  });
  expect(workSeen({ ...all, written: ["tags.create"], worked: ["sync"] })).toMatchObject({
    status: "pass",
    message: "This run saw writes to Clockify (tags.create) and work of jobs (sync).",
  });
  expect(workSeen({ declared: [], written: [], jobs: [], worked: [] }).status).toBe("skip");
});
