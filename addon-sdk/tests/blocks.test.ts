import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { createContext, runInContext } from "node:vm";
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from "vitest";
import { createClockifyAesGcmTokenCodec } from "../src/clockify/clockify-installation-store";
import {
  action,
  checkbox,
  component,
  defineAddon,
  dropdown,
  dropdownMultiple,
  link,
  linkPage,
  number,
  text,
  userDropdown,
} from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import {
  DEFAULT_PAGE_SIZE,
  FormError,
  MAX_PAGE_SIZE,
  MAX_ROWS,
  MAX_TEXT_LENGTH,
  date,
  file,
  form,
  hidden,
  html,
  list,
  pageScript,
  pageStyle,
  parseForm,
  parseQuery,
  rowPart,
  secret,
  table,
  unsafeHtml,
  type SecretChange,
  type SecretField,
} from "../src/ui/blocks";
import { defineComponent, renderComponentDocument } from "../src/ui/component";

const base = "https://blocks.example";
const parentOrigin = "https://app.clockify.me";
const scriptPath = "/assets/page.js";
const stylePath = "/assets/page.css";

const fields = [
  text({
    id: "note",
    name: "Note",
    value: "",
    required: true,
    description: "Tell the manager why.",
  }),
  number({ id: "hours", name: "Hours", value: 8, fractions: true }),
  dropdown({
    id: "decision",
    name: "Decision",
    value: "Approve",
    allowedValues: ["Approve", "Reject"],
  }),
  dropdownMultiple({
    id: "days",
    name: "Days",
    value: [],
    allowedValues: ["Mon", "Tue"],
    required: true,
  }),
  checkbox({ id: "final", name: "Final", value: false }),
  link({ id: "share", name: "Share link", value: "", readOnly: true, copyable: true }),
];

type Row = { readonly id: string; readonly user: string; readonly hours: number };
const hours = {
  caption: "Hours & users",
  rows: [
    { id: "b", user: "Bo <3", hours: 2 },
    { id: "a", user: "Al", hours: 2 },
    { id: "c", user: "Cy", hours: 1 },
  ] as readonly Row[],
  key: (row: Row) => row.id,
  order: (a: Row, b: Row) => a.hours - b.hours,
  empty: "No hours.",
  columns: [
    { label: "User", value: (row: Row) => row.user, rowHeader: true },
    { label: "Hours", value: (row: Row) => row.hours },
  ],
};

type Listener = (event: object) => unknown;
const signing = secret({
  id: "signing",
  name: "Signing secret",
  set: true,
  description: "The receiver checks it.",
});
const saved = 'whsec_<"saved">&1';
const setState =
  "Status: set. The page does not show the saved secret. Leave the field empty to keep it.";

/** The present values for the review form. */
const present = { note: "", hours: 8, decision: "Approve", days: [], final: false };

const voidTags = new Set(["INPUT", "META", "LINK"]);
const decode = (value: string) =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

function matcher(selector: string) {
  const [, tag, names] = /^\s*([a-z0-9]*)((?:\[[a-z-]+(?:=[a-z]+)?\])*)\s*$/.exec(selector)!;
  const attributes = [...names!.matchAll(/\[([a-z-]+)(?:=([a-z]+))?\]/g)];
  return (node: FakeElement) =>
    (!tag || node.tagName === tag.toUpperCase()) &&
    attributes.every(([, name, value]) =>
      (value as string | undefined) === undefined
        ? node.hasAttribute(name!)
        : node.getAttribute(name!) === value,
    );
}

class FakeText {
  parent: FakeElement | undefined;
  constructor(readonly textContent: string) {}
  contains() {
    return false;
  }
  remove() {
    detach(this);
  }
}

function detach(node: FakeElement | FakeText) {
  node.parent?.nodes.splice(node.parent.nodes.indexOf(node), 1);
  node.parent = undefined;
}

class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly nodes: (FakeElement | FakeText)[] = [];
  readonly listeners = new Map<string, Listener[]>();
  readonly dataset: Record<string, string | undefined>;
  parent: FakeElement | undefined;
  value = "";
  checked = false;
  readonly validity = { badInput: false };
  constructor(
    readonly tagName: string,
    readonly page: FakePage,
  ) {
    const name = (key: string | symbol) =>
      "data-" + String(key).replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
    this.dataset = new Proxy(
      {},
      {
        get: (_, key) => this.attributes.get(name(key)),
        set: (_, key, value) => Boolean(this.attributes.set(name(key), String(value))),
      },
    );
  }
  get children() {
    return this.nodes.filter((node) => node instanceof FakeElement);
  }
  get childNodes() {
    return [...this.nodes];
  }
  get defaultValue() {
    return this.attributes.get("value") ?? "";
  }
  get defaultChecked() {
    return this.attributes.has("checked");
  }
  contains(node: FakeElement): boolean {
    return node === this || this.descendants().includes(node);
  }
  closest(selector: string): FakeElement | null {
    return matcher(selector)(this) ? this : (this.parent?.closest(selector) ?? null);
  }
  get firstElementChild() {
    return this.children[0];
  }
  get lastElementChild() {
    return this.children.at(-1);
  }
  get id() {
    return this.attributes.get("id");
  }
  get name() {
    return this.attributes.get("name") ?? "";
  }
  get type() {
    return this.attributes.get("type") ?? "";
  }
  set type(value: string) {
    this.attributes.set("type", value);
  }
  get hidden() {
    return this.attributes.has("hidden");
  }
  set hidden(value: boolean) {
    this.toggle("hidden", value);
  }
  get disabled() {
    return this.attributes.has("disabled");
  }
  set disabled(value: boolean) {
    this.toggle("disabled", value);
  }
  get form(): FakeElement | undefined {
    return this.parent?.tagName === "FORM" ? this.parent : this.parent?.form;
  }
  get textContent(): string {
    return this.nodes.map((node) => node.textContent).join("");
  }
  set textContent(value: string) {
    this.nodes.splice(0, this.nodes.length, new FakeText(value));
  }
  set innerHTML(markup: string) {
    this.nodes.length = 0;
    parse(markup, this);
  }
  toggle(name: string, on: boolean) {
    if (on) this.attributes.set(name, "");
    else this.attributes.delete(name);
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.remove();
      node.parent = this;
      this.nodes.push(node);
    }
  }
  before(...nodes: (FakeElement | FakeText | string)[]) {
    const parent = this.parent!;
    for (const item of nodes) {
      const node = typeof item === "string" ? new FakeText(item) : item;
      node.remove();
      node.parent = parent;
      parent.nodes.splice(parent.nodes.indexOf(this), 0, node);
    }
  }
  remove() {
    detach(this);
  }
  descendants(): FakeElement[] {
    return this.children.flatMap((child) => [child, ...child.descendants()]);
  }
  querySelectorAll(selector: string) {
    const tests = selector.split(",").map(matcher);
    return this.descendants().filter((node) => tests.some((test) => test(node)));
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector).at(0) ?? null;
  }
  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  async dispatch(type: string) {
    const event = { preventDefault() {} };
    await Promise.all((this.listeners.get(type) ?? []).map((listener) => listener(event)));
  }
  focus() {
    this.page.focused = this;
  }
  select() {
    this.page.selected = this;
  }
}

function parse(markup: string, root: FakeElement) {
  let parent = root;
  for (const match of markup.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/g)) {
    const [, closing, tag, attributes, text] = match as unknown as [
      string,
      string?,
      string?,
      string?,
      string?,
    ];
    if (text !== undefined) {
      const node = new FakeText(decode(text));
      node.parent = parent;
      parent.nodes.push(node);
    } else if (closing) {
      if (parent.tagName === "TEXTAREA") parent.value = parent.textContent.replace(/^\n/, "");
      parent = parent.parent ?? root;
    } else {
      const element = new FakeElement(tag!.toUpperCase(), root.page);
      for (const [, name, value = ""] of attributes!.matchAll(/([a-z-]+)(?:="([^"]*)")?/g))
        element.attributes.set(name!, decode(value));
      element.value = element.attributes.get("value") ?? "";
      element.checked = element.attributes.has("checked");
      parent.append(element);
      if (!voidTags.has(element.tagName)) parent = element;
    }
  }
}

class FakePage {
  focused: FakeElement | undefined;
  selected: FakeElement | undefined;
  copies = true;
  readonly root: FakeElement = new FakeElement("#ROOT", this);
  constructor(markup: string) {
    parse(markup, this.root);
  }
  get activeElement() {
    return this.focused;
  }
  get documentElement() {
    return this.root.querySelector("html")!;
  }
  get body() {
    return this.root.querySelector("body")!;
  }
  getElementById(id: string) {
    return this.root.descendants().find((node) => node.id === id) ?? null;
  }
  createElement(tag: string) {
    return new FakeElement(tag.toUpperCase(), this);
  }
  execCommand() {
    return this.copies;
  }
}

class FakeFormData {
  entries: [string, string][];
  constructor(form: FakeElement) {
    this.entries = form
      .querySelectorAll("input, select, textarea")
      .filter(
        (node) =>
          node.hasAttribute("name") &&
          !node.disabled &&
          (!["checkbox", "radio"].includes(node.type) || node.checked),
      )
      .map((node) => [
        node.getAttribute("name")!,
        node.tagName === "TEXTAREA" ? node.value.replace(/\r\n|\r|\n/g, "\r\n") : node.value,
      ]);
  }
  delete(name: string) {
    this.entries = this.entries.filter(([key]) => key !== name);
  }
  [Symbol.iterator]() {
    return this.entries[Symbol.iterator]();
  }
}

type Send = (path: string, init: RequestInit) => Promise<Response>;

function browse(markup: string, href: string, send: Send, writeText = async (_: string) => {}) {
  const page = new FakePage(markup);
  const sent: [string, RequestInit][] = [];
  const replaced: string[] = [];
  runInContext(
    pageScript(),
    createContext({
      URL,
      URLSearchParams,
      location: new URL(href),
      history: {
        state: null,
        replaceState: (_: unknown, __: string, url: string) => replaced.push(url),
      },
      document: page,
      DOMParser: class {
        parseFromString = (text: string) => new FakePage(text);
      },
      scrollX: 0,
      scrollY: 0,
      scrollTo: () => undefined,
      FormData: FakeFormData,
      navigator: { clipboard: { writeText } },
      ResizeObserver: class {
        observe() {}
      },
      fetch: (path: string, init: RequestInit) => {
        sent.push([path, init]);
        return send(path, init);
      },
    }),
  );
  const field = (id: string) => page.getElementById(id)!;
  return { page, sent, replaced, field };
}

async function installed() {
  const saved: unknown[] = [];
  const decisions: unknown[] = [];
  const requested: Request[] = [];
  const decision = dropdown({
    id: "decision",
    name: "Decision",
    value: "",
    allowedValues: ["Approve", "Reject"],
    required: true,
  });
  const remark = { ...text({ id: "remark", name: "Remark", value: "" }), multiline: true };
  const addon = defineAddon({
    key: "blocks-demo",
    name: "Blocks demo",
    baseUrl: base,
    store: "sqlite",
    assets: {
      [scriptPath]: { type: "module", body: pageScript() },
      [stylePath]: { type: "style", body: pageStyle },
    },
    components: {
      review: component.sidebar({
        handler: defineComponent({
          title: "Review",
          scriptPath,
          stylePath,
          body: [
            form({
              id: "review",
              action: "/actions/save",
              fields,
              submit: "Save",
              values: { ...present, share: base + "/share" },
            }),
            table({ ...hours, pageSize: 2 }),
          ],
        }),
      }),
    },
    actions: {
      save: action({
        parseBody: (input: unknown) => parseForm(fields, input),
        handler(ctx) {
          saved.push(ctx.body);
          return { message: `Saved ${ctx.body.decision}.` };
        },
      }),
      preview: action({ handler: () => html`<p>${"<b>"}</p>` }),
      check: action({
        handler: (ctx) => ({ message: `Checked ${parseForm([fields[0]], ctx.body).note}.` }),
      }),
      rotate: action({
        parseBody: (input: unknown) => parseForm([signing], input),
        handler: (ctx) => ({ message: `Secret: ${ctx.body.signing.kind}.` }),
      }),
      crash: action({
        handler: () => {
          throw new Error("Unexpected failure.");
        },
      }),
    },
    links: {
      decide: linkPage({
        title: "Decide",
        scriptPath,
        stylePath,
        handler: (ctx) =>
          html`<p>Week ${ctx.subject}</p>
            ${form({
              id: "decide",
              action: "/links/decide",
              fields: [decision, remark],
              submit: "Send",
              values: {},
            })}`,
        parseBody: (input: unknown) => parseForm([decision, remark], input),
        submit(ctx) {
          decisions.push(ctx.body);
          return { message: "Decision saved." };
        },
      }),
      quick: linkPage({
        handler: () => "Quick",
        submit: (ctx) => ({ message: parseForm([remark], ctx.body).remark }),
      }),
    },
  });
  const { manifest } = await addon.compile();
  const emulator = emulateAddon({
    manifest,
    handler(request) {
      requested.push(request);
      return app.fetchHandler(request);
    },
  });
  const db = createSqliteDatabase(":memory:");
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const app = await addon.ready({
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    fetch: emulator.fetch,
    db,
    codec: createClockifyAesGcmTokenCodec(key),
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
    await db.close();
  });
  expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
  const ids = { workspaceId: emulator.workspaceId, addonId: emulator.addonId };
  const fromPage: Send = (path, init) =>
    app.fetchHandler(
      new Request(base + path, {
        method: init.method,
        body: init.body,
        headers: {
          ...(init.headers as Record<string, string>),
          "sec-fetch-site": "same-origin",
          ...(init.method === "POST" && { origin: base }),
        },
      }),
    );
  return { app, emulator, ids, saved, decisions, fromPage, requested };
}

describe("UI blocks", () => {
  it("escapes every value and inserts raw markup only through unsafeHtml", () => {
    const name = `<img src=x onerror="alert('x')">&`;
    const escaped = "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;";
    const nested = html`<b>${"<i>"}</b>`;
    expect(
      html`<p title="${name}">${name}${7}${false}${null}${undefined}${["a", nested]}</p>`.value,
    ).toBe(`<p title="${escaped}">${escaped}7a<b>&lt;i&gt;</b></p>`);
    expect(html`${{ value: "<script>" } as never}`.value).toBe("[object Object]");
    expect(html`${unsafeHtml("<hr>")}`.value).toBe("<hr>");
    const page = renderComponentDocument({ title: "T", parentOrigin, body: ["<b>", nested] }).body;
    expect(page).toContain("<p>&lt;b&gt;</p>\n<b>&lt;i&gt;</b>\n</main>");
  });

  it("renders tables with a caption, scoped headers, a stable order and bounded pages", () => {
    const region = '<div role="region" aria-label="Hours &amp; users" tabindex="0">';
    const head = '<caption>Hours &amp; users</caption><thead><tr><th scope="col">User</th>';
    const markup = table(hours).value;
    expect(markup).toBe(
      region +
        "<table>" +
        head +
        '<th scope="col">Hours</th></tr></thead><tbody>' +
        '<tr><th scope="row">Cy</th><td>1</td></tr>' +
        '<tr><th scope="row">Al</th><td>2</td></tr>' +
        '<tr><th scope="row">Bo &lt;3</th><td>2</td></tr></tbody></table></div>',
    );
    expect(table({ ...hours, rows: [...hours.rows].reverse() }).value).toBe(markup);
    const byKey = table({ ...hours, order: undefined }).value;
    expect(["Al", "Bo", "Cy"].map((user) => byKey.indexOf(user))).toEqual(
      ["Al", "Bo", "Cy"].map((user) => byKey.indexOf(user)).sort((a, b) => a - b),
    );
    expect(table({ ...hours, rows: [] }).value).toBe("<p>No hours.</p>");
    expect(() => table({ ...hours, rows: [hours.rows[0]!, hours.rows[0]!] })).toThrow(TypeError);
    const paged = table({ ...hours, pageSize: 2 }).value;
    expect(paged.startsWith('<div data-pages="2">' + region)).toBe(true);
    expect(paged).toContain('<tr hidden><th scope="row">Bo &lt;3</th>');
    expect(paged.match(/<tr hidden>/g)).toHaveLength(1);
    expect(paged).toContain(
      '<nav aria-label="Pages of Hours &amp; users">' +
        '<button type="button" aria-disabled="true">Previous page</button>' +
        '<output aria-live="polite">Page 1 of 2</output>' +
        '<button type="button" aria-disabled="false">Next page</button></nav></div>',
    );
    for (const pageSize of [0, 1.5, MAX_PAGE_SIZE + 1])
      expect(() => table({ ...hours, pageSize })).toThrow(RangeError);
    const many = Array.from({ length: MAX_ROWS + 1 }, (_, index) => ({
      id: String(index),
      user: "U",
      hours: 1,
    }));
    const cut = table({ ...hours, rows: many }).value;
    expect(cut).toContain("<p>Shown: 1,000 of 1,001 rows.</p>");
    expect(cut.match(/<th scope="row">/g)).toHaveLength(MAX_ROWS);
    expect(table({ ...hours, rows: many.slice(0, DEFAULT_PAGE_SIZE + 1) }).value).toContain(
      `data-pages="${DEFAULT_PAGE_SIZE}"`,
    );
  });

  it("renders lists with a label, a stable order and bounded pages", () => {
    const notes = {
      label: "Notes <new>",
      items: ["b", "a", "<c>"],
      key: (item: string) => item,
      value: (item: string) => html`<strong>${item}</strong>`,
      empty: "No notes.",
    };
    expect(list(notes).value).toBe(
      '<ul aria-label="Notes &lt;new&gt;"><li><strong>&lt;c&gt;</strong></li>' +
        "<li><strong>a</strong></li><li><strong>b</strong></li></ul>",
    );
    expect(list({ ...notes, items: [] }).value).toBe("<p>No notes.</p>");
    const paged = list({ ...notes, pageSize: 1 }).value;
    expect(paged).toContain('<div data-pages="1"><ul aria-label="Notes &lt;new&gt;">');
    expect(paged).toContain("<li hidden><strong>b</strong></li></ul>");
    expect(paged).toContain(
      '<nav aria-label="Pages of Notes &lt;new&gt;"><button type="button" aria-disabled="true">',
    );
    expect(paged).toContain('<output aria-live="polite">Page 1 of 3</output>');
  });

  it("takes whole numbers only, unless the field allows fractions", () => {
    const days = number({ id: "days", name: "Days", value: 7 });
    const refused = (() => {
      try {
        return parseForm([days], { days: "15.5" });
      } catch (error) {
        return error;
      }
    })();
    expect(refused).toMatchObject({ errors: { days: "Enter a whole number." } });
    expect(parseForm([days], { days: "15" })).toEqual({ days: 15 });
    expect(parseForm([{ ...days, fractions: true }], { days: "15.5" })).toEqual({ days: 15.5 });
    const markup = form({
      id: "f",
      action: "/save",
      fields: [days],
      submit: "Save",
      values: {},
    }).value;
    expect(markup).not.toContain("step=");
  });

  it("binds labels, hints and errors to each form field", () => {
    const markup = form({
      id: "review",
      action: "/actions/save",
      fields,
      submit: "Save <now>",
      values: { hours: 7.5, days: ["Tue"], final: true, share: 'https://x.example/?a="b"' },
      errors: { note: "Enter a value.", days: "Select one or more options." },
    }).value;
    expect(markup.startsWith('<form id="review" action="/actions/save" method="post"')).toBe(true);
    expect(markup).toContain(" novalidate data-addon-form>");
    expect(markup).toContain(
      '<div data-field="note"><label for="review-note">Note (required)</label>' +
        '<p id="review-note-hint">Tell the manager why.</p>' +
        '<p id="review-note-error" data-error>Error: Enter a value.</p>' +
        '<input id="review-note" name="note" type="text" value="" required aria-invalid="true"' +
        ' aria-describedby="review-note-hint review-note-error"></div>',
    );
    expect(markup).toContain(
      '<input id="review-hours" name="hours" type="number" step="any" value="7.5" aria-invalid="false">',
    );
    expect(markup).toContain('<p id="review-hours-error" data-error></p>');
    expect(markup).toContain(
      '<fieldset data-field="decision"><legend>Decision</legend>' +
        '<p id="review-decision-error" data-error></p>' +
        '<div><input id="review-decision-2" name="decision" type="radio" value="" aria-invalid="false">' +
        '<label for="review-decision-2">None</label></div>' +
        '<div><input id="review-decision-0" name="decision" type="radio" value="Approve" checked' +
        ' aria-invalid="false"><label for="review-decision-0">Approve</label></div>',
    );
    expect(markup).toContain(
      '<fieldset data-field="days" aria-describedby="review-days-error">' +
        "<legend>Days (required)</legend>",
    );
    expect(markup).toContain(
      '<input id="review-days-1" name="days" type="checkbox" value="Tue" checked aria-invalid="true">',
    );
    expect(markup).toContain(
      '<div data-field="final"><input id="review-final" name="final" type="checkbox" value="true"' +
        ' checked aria-invalid="false"><label for="review-final">Final</label>',
    );
    expect(markup).toContain(
      '<input id="review-share" name="share" type="url" value="https://x.example/?a=&quot;b&quot;"' +
        ' readonly aria-invalid="false"><button type="button" data-copy="review-share">Copy</button>',
    );
    expect(
      markup.endsWith(
        '<button type="submit">Save &lt;now&gt;</button><output aria-live="polite"></output></form>',
      ),
    ).toBe(true);
    const plain = form({
      id: "plain",
      action: "/links/decide",
      fields: [fields[0]],
      submit: "Go",
      values: {},
    });
    expect(plain.value).toContain('aria-invalid="false" aria-describedby="plain-note-hint">');
    for (const options of [
      { id: "plain", action: "javascript:alert(1)" },
      { id: "plain", action: "https://elsewhere.example/actions/save" },
      { id: "two words", action: "/actions/save" },
    ])
      expect(() => form({ ...options, fields, submit: "Go", values: {} })).toThrow(TypeError);
    expect(() =>
      form({
        id: "twice",
        action: "/actions/save",
        fields: [fields[0], fields[0]],
        submit: "Go",
        values: {},
      }),
    ).toThrow(TypeError);
    const a = text({ id: "a", name: "A", value: "" });
    for (const id of ["a-hint", "a-error", "a-state", "a-clear", "a-0", "a-12"]) {
      const other = text({ id, name: "B", value: "" });
      for (const pair of [
        [a, other],
        [other, a],
      ])
        expect(() =>
          form({ id: "pair", action: "/actions/save", fields: pair, submit: "Go", values: {} }),
        ).toThrow(`Fields a and ${id} make the same element ID. Change one of the field IDs.`);
    }
    const alone = text({ id: "a-hint", name: "B", value: "" });
    expect(
      form({
        id: "pair",
        action: "/actions/save",
        fields: [alone, { ...a, id: "b" }],
        submit: "Go",
        values: {},
      }).value,
    ).toContain('<input id="pair-a-hint" name="a-hint"');
    const people = userDropdown({ id: "owner", name: "Owner", value: "" });
    expect(() =>
      // @ts-expect-error A form has no user list for user dropdowns.
      form({ id: "people", action: "/actions/save", fields: [people], submit: "Go", values: {} }),
    ).toThrow("Unexpected variant");
  });

  it("renders a multi-line text field as a bound text area and keeps its line breaks", () => {
    const rows = {
      ...text({
        id: "rows",
        name: "Rows",
        value: "",
        required: true,
        description: "One per line.",
      }),
      multiline: true,
    };
    const markup = (errors?: { rows: string }) =>
      form({
        id: "import",
        action: "/actions/import",
        fields: [rows],
        submit: "Import",
        values: { rows: "\na,b\n<c>" },
        errors,
      }).value;
    expect(markup({ rows: "Enter a value." })).toContain(
      '<div data-field="rows"><label for="import-rows">Rows (required)</label>' +
        '<p id="import-rows-hint">One per line.</p>' +
        '<p id="import-rows-error" data-error>Error: Enter a value.</p>' +
        '<textarea id="import-rows" name="rows" rows="8" required aria-invalid="true"' +
        ' aria-describedby="import-rows-hint import-rows-error">\n\na,b\n&lt;c&gt;</textarea></div>',
    );
    expect(markup()).toContain('aria-invalid="false" aria-describedby="import-rows-hint">');
    const parsed = parseForm([rows], { rows: ["a,b\r\n\r\n  c,d \n"] });
    expect(parsed).toEqual({ rows: "a,b\n\n  c,d \n" });
    expectTypeOf(parsed).toEqualTypeOf<{ rows: string }>();
    expect(parseForm([rows], { rows: "a\r\n".repeat(MAX_TEXT_LENGTH / 2) })).toEqual({
      rows: "a\n".repeat(MAX_TEXT_LENGTH / 2),
    });
    expect(() => parseForm([rows], { rows: "x".repeat(MAX_TEXT_LENGTH + 1) })).toThrow(
      expect.objectContaining({ errors: { rows: "Enter at most 1,048,576 characters." } }),
    );
  });

  it("never shows a saved secret and parses keep, replace and clear", () => {
    const render = (field: SecretField, values?: object, errors?: object) =>
      form({
        id: "configure",
        action: "/actions/configure",
        fields: [field],
        submit: "Save",
        values: values as never,
        errors: errors as never,
      }).value;
    for (const markup of [
      render(signing, { signing: saved }),
      render({ ...signing, value: saved } as SecretField),
    ])
      expect(markup).not.toContain("whsec_");
    expect(render(signing)).toBe(
      '<form id="configure" action="/actions/configure" method="post" novalidate data-addon-form>' +
        '<div data-field="signing" data-secret><label for="configure-signing">Signing secret</label>' +
        `<p id="configure-signing-state" data-state>${setState}</p>` +
        '<p id="configure-signing-hint">The receiver checks it.</p>' +
        '<p id="configure-signing-error" data-error></p>' +
        '<input id="configure-signing" name="signing" type="password" autocomplete="new-password"' +
        ' aria-invalid="false" aria-describedby="configure-signing-state configure-signing-hint">' +
        '<div data-clear><input id="configure-signing-clear" name="signing:clear" type="checkbox"' +
        ' value="true" aria-invalid="false">' +
        '<label for="configure-signing-clear">Clear the saved secret</label></div></div>' +
        '<button type="submit">Save</button><output aria-live="polite"></output></form>',
    );
    const unset = render(
      { ...signing, set: false },
      {},
      { signing: "Use at least 32 characters." },
    );
    expect(unset).toContain('<p id="configure-signing-state" data-state>Status: not set.</p>');
    expect(unset).toContain(
      ' aria-invalid="true" aria-describedby="configure-signing-state configure-signing-hint' +
        ' configure-signing-error"><div data-clear hidden><input',
    );
    const change = (input: object) => parseForm([signing], input).signing;
    expect(change({})).toEqual({ kind: "keep" });
    expect(change({ signing: [" "], "signing:clear": "yes" })).toEqual({ kind: "keep" });
    expect(change({ signing: [saved] })).toEqual({ kind: "replace", secret: saved });
    expect(change({ signing: "", "signing:clear": ["true"] })).toEqual({ kind: "clear" });
    expect(change({ "signing:clear": true })).toEqual({ kind: "clear" });
    expectTypeOf(parseForm([signing], {})).toEqualTypeOf<{ signing: SecretChange }>();
    for (const [input, message] of [
      [
        { signing: [saved], "signing:clear": ["true"] },
        "Enter a new secret or clear the saved one, not both.",
      ],
      [{ signing: saved.repeat(MAX_TEXT_LENGTH) }, "Enter at most 1,048,576 characters."],
      [{ signing: [saved, saved] }, "Enter a value."],
    ] as const)
      try {
        parseForm([signing], input);
        throw new Error("Expected a form error.");
      } catch (error) {
        expect(error).toBeInstanceOf(FormError);
        expect((error as FormError).errors).toEqual({ signing: message });
        expect((error as FormError).message).not.toContain("whsec_");
      }
  });

  it("parses form submissions into typed values and reports each invalid field", () => {
    const valid = parseForm(fields, {
      note: ["Fine"],
      hours: "7.5",
      decision: "Reject",
      days: ["Tue", "Mon", "Tue"],
      final: ["true"],
      share: "https://changed.example",
    });
    expect(valid).toEqual({
      note: "Fine",
      hours: 7.5,
      decision: "Reject",
      days: ["Mon", "Tue"],
      final: true,
      share: "",
    });
    expectTypeOf(valid).toEqualTypeOf<{
      note: string;
      hours: number;
      decision: string;
      days: string[];
      final: boolean;
      share: string;
    }>();
    expect(parseForm(fields, { note: "x", hours: 3, days: "Mon" })).toMatchObject({
      hours: 3,
      decision: "",
      days: ["Mon"],
      final: false,
    });
    const errors = (input: unknown) => {
      try {
        parseForm(fields, input);
      } catch (error) {
        if (error instanceof FormError) return error.errors;
        throw error;
      }
      throw new Error("Expected a form error.");
    };
    expect(
      errors({ note: " ", hours: "", decision: "Maybe", days: ["Wed"], final: "yes" }),
    ).toEqual({
      note: "Enter a value.",
      hours: "Enter a number.",
      decision: "Select one option.",
      days: "Select only the listed options.",
      final: "Select or clear this box.",
    });
    expect(errors({ note: ["a", "b"], hours: "1e400", days: [] })).toEqual({
      note: "Enter a value.",
      hours: "Enter a number.",
      days: "Select one or more options.",
    });
    const required = checkbox({ id: "agree", name: "Agree", value: false, required: true });
    const site = link({ id: "site", name: "Site", value: "" });
    for (const [input, message] of [
      [{ agree: false, site: "javascript:alert(1)" }, "Select this box."],
      [{ agree: "true", site: "ftp://files.example" }, undefined],
    ] as const)
      try {
        parseForm([required, site], input);
        throw new Error("Expected a form error.");
      } catch (error) {
        expect(error).toBeInstanceOf(FormError);
        expect((error as FormError).errors).toEqual({
          ...(message && { agree: message }),
          site: "Enter a web address that starts with https:// or http://.",
        });
        expect((error as FormError).message).toMatch(/^Correct these form fields: /);
      }
    expect(parseForm([site], { site: "http://ok.example/path" })).toEqual({
      site: "http://ok.example/path",
    });
    // A body that is no object is wrong input, so an action answers 400 for it and not 500.
    for (const input of [undefined, null, [], "note"])
      expect(() => parseForm(fields, input)).toThrow(FormError);
  });
});

describe("UI block fields for records and long lists", () => {
  const clients = Array.from({ length: 200 }, (_, index) => `c${index}`);
  const client = {
    ...dropdown({ id: "client", name: "Client", value: "", allowedValues: clients }),
    labels: { c1: "Acme <1>" },
  };
  const day = date({ id: "day", name: "Day", value: "2026-02-28", required: true });
  const record = hidden({ id: "record", value: 'r"1' });
  const csv = file({ id: "csv", name: "CSV file", accept: ".csv", required: true });
  const limit = number({ id: "limit", name: "Limit", value: 8 });
  const errors = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      if (error instanceof FormError) return error.errors;
      throw error;
    }
    throw new Error("Expected a form error.");
  };

  it("shows the labels of two dropdowns in one list of fields", () => {
    const fields = [
      {
        ...dropdown({ id: "by", name: "By", value: "day", allowedValues: ["day"] }),
        labels: { day: "One day" },
      },
      {
        ...dropdown({ id: "as", name: "As", value: "csv", allowedValues: ["csv"] }),
        labels: { csv: "A table" },
      },
    ];
    const markup = form({ id: "two", fields, submit: "Show", values: {} }).value;
    expect(markup).toContain(">One day</label>");
    expect(markup).toContain(">A table</label>");
  });

  it("renders a date, a hidden value, labels and a select list for many options", () => {
    const markup = form({
      id: "rule",
      action: "/actions/save",
      fields: [record, day, client],
      submit: "Save",
      values: { day: "2026-03-01", client: "c1" },
    }).value;
    expect(markup).toContain('<input name="record" type="hidden" value="r&quot;1">');
    expect(markup).toContain('name="day" type="date" value="2026-03-01" required');
    expect(markup).toContain('<select id="rule-client" name="client"');
    expect(markup).toContain('<option value="c1" selected>Acme &lt;1&gt;</option>');
    expect(markup.match(/<option/g)).toHaveLength(201);
    expect(markup).not.toContain('type="radio"');
    const few = form({
      id: "few",
      fields: [{ ...client, allowedValues: ["c1"] }],
      submit: "Show",
      values: {},
    }).value;
    expect(few).toContain('type="radio" value="c1"');
    expect(few).toContain(">Acme &lt;1&gt;</label>");
    expect(few).toContain('<form id="few" method="get"');
    expect(() =>
      form({ id: "leak", fields: [secret({ id: "key", name: "Key", set: true })], submit: "Go" }),
    ).toThrow("no action");
    expect(() => form({ id: "leak", fields: [csv], submit: "Go" })).toThrow("no action");
    const picker = form({ id: "up", action: "/actions/up", fields: [csv], submit: "Go" }).value;
    expect(picker).toContain('<input id="up-csv" name="csv" type="file" accept=".csv" required');
    const many = dropdownMultiple({ id: "ids", name: "IDs", value: [], allowedValues: clients });
    expect(form({ id: "many", fields: [many], submit: "Show", values: {} }).value).toContain(
      '<div data-options><div><input id="many-ids-0"',
    );
    expect(() => date({ id: "day", name: "Day", value: "2026-02-30" })).toThrow(TypeError);
  });

  it("needs the present values of a record that a form changes", () => {
    const base = { id: "edit", action: "/actions/save", submit: "Save" };
    // @ts-expect-error The form would show the default limit in place of the saved one.
    form({ ...base, fields: [limit] });
    // @ts-expect-error The hidden field names a record, so each field needs its present value.
    form({ ...base, fields: [record, limit, day], values: { limit: 4 } });
    form({ ...base, fields: [record] });
    form({ ...base, fields: [limit], values: {} });
    expect(form({ ...base, fields: [record, limit], values: { limit: 4 } }).value).toContain(
      'value="4"',
    );
  });

  it("checks a date, a hidden value and an option", () => {
    const fields = [record, day, client];
    const good = { record: ["r1"], day: ["2028-02-29"], client: [""] };
    const values = parseForm(fields, good);
    expect(values).toEqual({ record: "r1", day: "2028-02-29", client: "" });
    expectTypeOf(values).toEqualTypeOf<{ record: string; day: string; client: string }>();
    expect(errors(() => parseForm(fields, { day: "2026-13-01", client: "Acme <1>" }))).toEqual({
      record: "The form did not send record. Open the page again.",
      day: "Enter a date as YYYY-MM-DD.",
      client: "Select one option.",
    });
    const long = "x".repeat(MAX_TEXT_LENGTH + 1);
    expect(errors(() => parseForm([record, csv], { record: long, csv: long }))).toEqual({
      record: "The form did not send record. Open the page again.",
      csv: "Enter at most 1,048,576 characters.",
    });
    const sent = parseForm([csv], { csv: ["a\r\nb"] });
    expect(sent).toEqual({ csv: "a\nb" });
    expectTypeOf(sent).toEqualTypeOf<{ csv: string }>();
    expect(errors(() => parseForm([csv], { csv: [""] }))).toEqual({
      csv: "Choose a file that has text.",
    });
    expect(parseForm([{ ...csv, required: false }], {})).toEqual({ csv: "" });
  });

  it("reads the query of a page: defaults at first, then the checked values", () => {
    const days = dropdownMultiple({
      id: "days",
      name: "Days",
      value: ["Mon"],
      allowedValues: ["Mon", "Tue"],
    });
    const all = checkbox({ id: "all", name: "All", value: true });
    const name = text({ id: "name", name: "Name", value: "", required: true });
    const fields = [day, days, all, name];
    const read = (query: string) => parseQuery(fields, new URLSearchParams(query));
    const defaults = { day: "2026-02-28", days: ["Mon"], all: true, name: "" };
    expect(parseQuery(fields, undefined)).toEqual(defaults);
    for (const unsafe of [secret({ id: "key", name: "Key", set: true }), csv])
      expect(() => parseQuery([unsafe], new URLSearchParams("key=a&csv=b"))).toThrow(TypeError);
    expect(read("auth_token=x")).toEqual(defaults);
    expect(read("day=2026-01-02&days=Mon&days=Tue&all=true&name=a")).toEqual({
      day: "2026-01-02",
      days: ["Mon", "Tue"],
      all: true,
      name: "a",
    });
    expect(read("days=&all=&name=a")).toMatchObject({ days: [], all: false });
    expect(errors(() => read("day=soon&name="))).toEqual({
      day: "Enter a date as YYYY-MM-DD.",
      name: "Enter a value.",
    });
  });

  it("says how many rows there are when it does not get them all", () => {
    expect(table({ ...hours, total: 3412 }).value).toContain("<p>Shown: 3 of 3,412 rows.</p>");
    expect(table({ ...hours, total: 3 }).value).toBe(table(hours).value);
    expect(() => table({ ...hours, total: 2 })).toThrow(RangeError);
    const part = (query: string) => rowPart(new URLSearchParams(query), { limit: 3 });
    expect(part("page=3")).toEqual({ name: "page", page: 3, limit: 3, offset: 6 });
    for (const query of ["", "page=0", "page=-1", "page=1.5", "page=x", "page=9999999999"])
      expect(part(query).page).toBe(1);
    expect(() => table({ ...hours, part: part("") })).toThrow("Give total with part");
    expect(() => table({ ...hours, total: 8, part: { ...part(""), limit: 2 } })).toThrow(
      "Give at most the 2 rows",
    );
    const middle = table({ ...hours, total: 8, part: part("page=2") }).value;
    expect(middle).toContain('<nav aria-label="Pages of Hours &amp; users" data-part="page">');
    expect(middle).toContain('data-page="1" aria-disabled="false">Previous page');
    expect(middle).toContain("Page 2 of 3, 8 rows");
    // The rows keep the order of the query that read them.
    expect(middle.indexOf("Bo")).toBeLessThan(middle.indexOf("Al"));
    const gone = table({ ...hours, rows: [], total: 3, part: part("page=5") }).value;
    expect(gone).toContain("This page has no rows.");
    expect(gone).toContain('data-page="1" aria-disabled="false">Previous page');
    expect(table({ ...hours, rows: [], total: 0, part: part("") }).value).toBe("<p>No hours.</p>");
  });
});

describe("UI block requests", () => {
  it("serves a page again to its own script only: the token in the header, from the same origin", async () => {
    const { app, emulator, fromPage, requested } = await installed();
    const again = await emulator.sendFromComponent("/components/review", { method: "GET" });
    expect([again.status, again.headers.get("content-type")]).toEqual([
      200,
      "text/html; charset=utf-8",
    ]);
    expect(again.headers.get("content-security-policy")).toContain("frame-ancestors");
    const token = requested.at(-1)!.headers.get("x-addon-token")!;
    const read = async (query: string, headers: Record<string, string>) => {
      const url = `${base}/components/review${query}`;
      return (await app.fetchHandler(new Request(url, { headers }))).status;
    };
    const header = { "x-addon-token": token };
    expect(await read("", { ...header, "sec-fetch-site": "same-origin" })).toBe(200);
    expect(await read("", { ...header, "sec-fetch-site": "cross-site" })).toBe(403);
    expect(await read("", header)).toBe(403);
    expect(await read(`?auth_token=${token}`, { ...header, "sec-fetch-site": "same-origin" })).toBe(
      401,
    );
    expect(await read(`?auth_token=${token}`, {})).toBe(200);
    const none = await fromPage("/components/review", { method: "GET", headers: {} });
    expect(none.status).toBe(401);
  });

  it("submits a component form through the action path and marks the fields it rejects", async () => {
    const { emulator, saved } = await installed();
    const page = await emulator.sendComponent("/components/review");
    expect(page.status).toBe(200);
    const markup = await page.text();
    expect(markup).toContain('<form id="review" action="/actions/save"');
    const {
      page: dom,
      sent,
      replaced,
      field,
    } = browse(markup, base + "/components/review?auth_token=viewer", (path, init) =>
      emulator.sendFromComponent(path, {
        method: init.method as "GET" | "POST",
        ...(init.body !== undefined && { body: JSON.parse(String(init.body)) }),
      }),
    );
    expect(replaced).toEqual([base + "/components/review"]);
    const form = dom.root.querySelector("form")!;
    const output = form.querySelector("output")!;
    field("review-hours").value = "many";
    await form.dispatch("submit");
    expect(sent[0]![0]).toBe("/actions/save");
    expect(sent[0]![1]).toMatchObject({
      method: "POST",
      mode: "same-origin",
      credentials: "omit",
      headers: { "x-addon-token": "viewer", "content-type": "application/json" },
    });
    expect(JSON.parse(String(sent[0]![1].body))).toEqual({
      note: [""],
      hours: ["many"],
      decision: ["Approve"],
      final: [false],
    });
    expect([output.textContent, output.dataset.outcome]).toEqual([
      "Correct the marked fields and try again.",
      "failed",
    ]);
    expect(field("review-note-error").textContent).toBe("Error: Enter a value.");
    expect(field("review-note").getAttribute("aria-invalid")).toBe("true");
    expect(field("review-note").getAttribute("aria-describedby")).toBe(
      "review-note-hint review-note-error",
    );
    expect(field("review-hours-error").textContent).toBe("Error: Enter a number.");
    expect(field("review-days-0").getAttribute("aria-invalid")).toBe("true");
    expect(dom.root.querySelector("fieldset")!.getAttribute("aria-describedby")).toBeNull();
    expect(form.querySelectorAll("fieldset")[1]!.getAttribute("aria-describedby")).toBe(
      "review-days-error",
    );
    expect(dom.focused).toBe(field("review-note"));
    expect(saved).toEqual([]);
    field("review-note").value = "Checked";
    field("review-hours").value = "7.5";
    field("review-decision-0").checked = false;
    field("review-decision-1").checked = true;
    field("review-days-1").checked = true;
    const answered = form.dispatch("submit");
    // A screen reader can hold back the text of a busy element, so the form must not be one.
    expect([output.textContent, form.hasAttribute("aria-busy")]).toEqual(["Working…", false]);
    await answered;
    const notice = dom.root.querySelector("output[data-notice]")!;
    expect([notice.textContent, notice.dataset.outcome]).toEqual(["Saved Reject.", "done"]);
    expect([sent.at(-1)![0], sent.at(-1)![1].method]).toEqual(["/components/review", "GET"]);
    // The handler drew the page again, so the field shows what the handler gives.
    expect(field("review-note").value).toBe("");
    expect(saved).toEqual([
      { note: "Checked", hours: 7.5, decision: "Reject", days: ["Tue"], final: false, share: "" },
    ]);
    expect(field("review-note-error").textContent).toBe("");
    expect(field("review-note").getAttribute("aria-invalid")).toBe("false");
    expect(field("review-note").getAttribute("aria-describedby")).toBe("review-note-hint");
    expect(field("review-hours").getAttribute("aria-describedby")).toBeNull();
  });

  it("pages tables and copies read-only values in the browser", async () => {
    const { emulator } = await installed();
    const markup = await (await emulator.sendComponent("/components/review")).text();
    const copied: string[] = [];
    let denied = false;
    const { page, field } = browse(
      markup,
      base + "/components/review?auth_token=viewer",
      () => Promise.reject(new TypeError("offline")),
      async (value) => {
        if (denied) throw new Error("denied");
        copied.push(value);
      },
    );
    const rows = page.root.querySelector("tbody")!.children;
    const [previous, label, next] = page.root.querySelector("nav")!.children;
    expect(rows.map((row) => row.hidden)).toEqual([false, false, true]);
    await next.dispatch("click");
    expect(rows.map((row) => row.hidden)).toEqual([true, true, false]);
    expect(label.textContent).toBe("Page 2 of 2");
    expect([previous.getAttribute("aria-disabled"), next.getAttribute("aria-disabled")]).toEqual([
      "false",
      "true",
    ]);
    await next.dispatch("click");
    expect(label.textContent).toBe("Page 2 of 2");
    await previous.dispatch("click");
    expect(rows.map((row) => row.hidden)).toEqual([false, false, true]);
    const copy = page.root.querySelector("button[data-copy]")!;
    const output = copy.form!.querySelector("output")!;
    await copy.dispatch("click");
    expect([copied, output.textContent]).toEqual([[base + "/share"], "Copied."]);
    denied = true;
    await copy.dispatch("click");
    expect([page.selected, output.textContent]).toEqual([field("review-share"), "Copied."]);
    page.copies = false;
    await copy.dispatch("click");
    expect([output.textContent, output.dataset.outcome]).toEqual([
      "Copy failed. Select the text and copy it.",
      "failed",
    ]);
    await copy.form!.dispatch("submit");
    expect(output.textContent).toBe(
      "The add-on did not answer, so this may be done already. Check the connection and the result before you try again.",
    );
  });

  /** A page with these blocks, in the page script's browser. `draw` gives the content for each query. */
  function pageOf(
    draw: (query: URLSearchParams) => { readonly value: string }[],
    post: (path: string, body: Record<string, string[]>) => object = () => ({ message: "Saved." }),
    hold?: (path: string) => Promise<void> | undefined,
  ) {
    const url = `${base}/components/page?auth_token=viewer`;
    const document = (query: URLSearchParams) =>
      `<html><head></head><body><main id="app"><h1>Page</h1>${draw(query)
        .map(({ value }) => value)
        .join("")}</main></body></html>`;
    const opened = browse(document(new URLSearchParams()), url, async (path, init) => {
      await hold?.(path);
      if (init.method === "POST")
        return Response.json(post(path, JSON.parse(String(init.body)) as Record<string, string[]>));
      return new Response(document(new URL(path, url).searchParams), {
        headers: { "content-type": "text/html" },
      });
    });
    const notice = () => opened.page.root.querySelector("[data-notice]")!.textContent;
    return { ...opened, notice };
  }

  it("asks to try again when the answer to a page turn is lost, because a read changes nothing", async () => {
    const { page, notice } = pageOf(
      (query) => {
        const part = rowPart(query, { limit: 1 });
        return [table({ ...hours, rows: [hours.rows[part.offset]!], total: 3, part })];
      },
      undefined,
      () => Promise.reject(new TypeError("offline")),
    );
    await page.root.querySelector("nav")!.children.at(-1)!.dispatch("click");
    expect(notice()).toBe("The add-on did not answer. Check the connection and try again.");
  });

  it("names the button of a table row by the row, so that no two buttons sound the same", async () => {
    const rows = ["Acme", "Beta", "2026-12-07"];
    const { page, field } = pageOf(() => [
      table({
        caption: "Rules",
        rows,
        key: String,
        empty: "None",
        columns: [
          { label: "Name", value: (row) => html`<b>${row}</b>`, rowHeader: true },
          {
            label: "Change",
            value: (row) =>
              form({
                id: `change-${row}`,
                action: "/actions/change",
                fields: [],
                submit: row.startsWith("2026") ? `Approve ${row}` : "Remove",
              }),
          },
        ],
      }),
      table({
        caption: "Rows without a header",
        rows: ["x"],
        key: String,
        empty: "None",
        columns: [
          {
            label: "Change",
            value: () => form({ id: "bare", action: "/actions/x", fields: [], submit: "Stop" }),
          },
        ],
      }),
      form({ id: "add", action: "/actions/add", fields: [], submit: "Add" }),
    ]);
    const buttons = () =>
      page.root
        .querySelectorAll("button[type=submit]")
        .map((button) => [button.textContent, button.getAttribute("aria-label")]);
    const named = [
      ["Approve 2026-12-07", null],
      ["Remove", "Remove Acme"],
      ["Remove", "Remove Beta"],
      ["Stop", null],
      ["Add", null],
    ];
    expect(buttons()).toEqual(named);
    await field("add").dispatch("submit");
    expect(buttons()).toEqual(named);
  });

  it("gives typed text back only to the form of the same record", async () => {
    const name = text({ id: "name", name: "Name", value: "" });
    let rows = [
      ["r1", "One"],
      ["r2", "Two"],
    ];
    const draw = () => [
      ...rows.map(([id, value], index) =>
        form({
          id: `edit-${index}`,
          action: "/actions/save",
          fields: [hidden({ id: "rule", value: id! }), name],
          submit: "Save",
          values: { name: value! },
        }),
      ),
      form({ id: "first", action: "/actions/drop", fields: [], submit: "Delete the first" }),
      form({ id: "add", action: "/actions/add", fields: [name], submit: "Add", values: {} }),
    ];
    const { field } = pageOf(draw, (path) => {
      if (path === "/actions/drop") rows = rows.slice(1);
      return { message: "Done." };
    });
    field("add-name").value = "Three, half typed";
    field("edit-1-name").value = "Two, half typed";
    await field("add").dispatch("submit");
    expect(field("edit-1-name").value).toBe("Two, half typed");
    field("edit-0-name").value = "One, half typed";
    field("add-name").value = "Three, half typed";
    await field("first").dispatch("submit");
    // The form edit-0 is for r2 now.
    expect(field("edit-0").querySelector("input[type=hidden]")!.value).toBe("r2");
    expect(field("edit-0-name").value).toBe("Two");
    expect(field("add-name").value).toBe("Three, half typed");
  });

  it("shows the refusal of a form beside the page when that form is for another record now", async () => {
    let shown = "a";
    let answer!: () => void;
    const { page, field, notice } = pageOf(
      () => [
        form({
          id: "edit",
          action: "/actions/save",
          fields: [
            hidden({ id: "rule", value: shown }),
            text({ id: "name", name: "Name", value: "" }),
          ],
          submit: "Save",
          values: { name: shown },
        }),
        form({ id: "next", action: "/actions/next", fields: [], submit: "Next" }),
      ],
      (path) => {
        if (path === "/actions/next") shown = "b";
        return path === "/actions/next"
          ? { message: "Next." }
          : { status: "failed", message: "The name of a is taken." };
      },
      (path) =>
        path === "/actions/save" ? new Promise<void>((resolve) => (answer = resolve)) : undefined,
    );
    const saved = field("edit").dispatch("submit");
    await field("next").dispatch("submit");
    answer();
    await saved;
    expect(field("edit-name").value).toBe("b");
    expect(field("edit").querySelector("output")!.textContent).toBe("");
    expect(notice()).toBe("The name of a is taken.");
    expect(page.root.querySelectorAll("form")).toHaveLength(2);
  });

  it.each([3, 7, 8])(
    "lets a person choose nothing in an optional dropdown with %i options",
    (n) => {
      const allowedValues = Array.from({ length: n }, (_, index) => `c${index}`);
      const client = dropdown({ id: "client", name: "Client", value: "", allowedValues });
      const draw = (field: typeof client, value: string) => {
        const page = new FakePage(
          form({ id: "f", fields: [field], submit: "Go", values: { client: value } }).value,
        );
        const options = page.root.querySelectorAll("input, option");
        return {
          values: options.map((option) => option.value),
          chosen: options
            .filter((option) => option.checked || option.hasAttribute("selected"))
            .map((option) => option.value),
        };
      };
      expect(draw(client, "c1")).toEqual({ values: ["", ...allowedValues], chosen: ["c1"] });
      expect(draw(client, "").values).toEqual(["", ...allowedValues]);
      if (n < 8) expect(draw(client, "").chosen).toEqual([""]);
      expect(draw({ ...client, required: true }, "c1").values).toEqual(allowedValues);
      expect(parseForm([client], { client: [""] })).toEqual({ client: "" });
    },
  );

  it.each(["form", "page"])(
    "keeps a choice that still loads when a person makes the next one with a %s button",
    async (second) => {
      const a = [text({ id: "a", name: "A", value: "" })];
      const b = [text({ id: "b", name: "B", value: "" })];
      const waiting: (() => void)[] = [];
      const { page, sent, field } = pageOf(
        (query) => [
          form({ id: "fa", fields: a, submit: "A", values: parseQuery(a, query) }),
          form({ id: "fb", fields: b, submit: "B", values: parseQuery(b, query) }),
          table({
            caption: "Rows",
            rows: [1],
            total: 40,
            part: rowPart(query, { limit: 1 }),
            key: String,
            empty: "None",
            columns: [{ label: "Row", value: String }],
          }),
        ],
        undefined,
        () => new Promise<void>((resolve) => waiting.push(resolve)),
      );
      field("fa-a").value = "x";
      const first = field("fa").dispatch("submit");
      field("fb-b").value = "y";
      const next = page.root.querySelector("nav[data-part]")!.querySelectorAll("button")[1]!;
      const later = second === "form" ? field("fb").dispatch("submit") : next.dispatch("click");
      await vi.waitFor(() => expect(waiting).toHaveLength(2));
      for (const go of waiting) go();
      await Promise.all([first, later]);
      // The next page of the rows before is no page of the new choice, which starts at its first page.
      expect(sent.map(([path]) => new URL(path, base).search)).toEqual(
        second === "form" ? ["?a=x", "?a=x&b=y"] : ["?a=x", "?a=x"],
      );
      expect(field("fa-a").value).toBe("x");
    },
  );

  it.each([undefined, "/actions/save"])(
    "keeps the error that the page draws after its form was sent to %s",
    async (action) => {
      let saved = "";
      const fields = [text({ id: "project", name: "Project", value: "" })];
      const { field } = pageOf(
        (query) => {
          const project = action ? saved : parseQuery(fields, query).project;
          const errors = project === "old" ? { project: "This one is archived." } : {};
          return [
            form({
              id: "p",
              ...(action && { action }),
              fields,
              submit: "Go",
              values: { project },
              errors,
            }),
          ];
        },
        (_, { project }) => {
          saved = project![0]!;
          return { message: "Saved." };
        },
      );
      field("p-project").value = "old";
      await field("p").dispatch("submit");
      expect(field("p-project-error").textContent).toBe("Error: This one is archived.");
      expect(field("p-project").getAttribute("aria-invalid")).toBe("true");
      field("p-project").value = "new";
      await field("p").dispatch("submit");
      expect(field("p-project-error").textContent).toBe("");
    },
  );

  it("loads link content with the fragment credential and submits through the link path", async () => {
    const { app, ids, decisions, fromPage } = await installed();
    const url = await app.links(ids).url("decide", { subject: "2026-W51" });
    const shell = await app.fetchHandler(new Request(base + "/links/decide"));
    const markup = await shell.text();
    expect(markup).toContain('data-addon-link=""');
    const { page, sent, replaced, field } = browse(markup, url, fromPage);
    await vi.waitFor(() => expect(page.root.querySelector("form")).not.toBeNull());
    expect(replaced).toEqual([]);
    const credential = decodeURIComponent(new URL(url).hash.slice("#link=".length));
    expect(sent[0]).toEqual([
      "/links/decide",
      expect.objectContaining({ method: "GET", headers: { "x-addon-link": credential } }),
    ]);
    const main = page.getElementById("app")!;
    expect(main.textContent).toContain("Week 2026-W51");
    const form = page.root.querySelector("form")!;
    await form.dispatch("submit");
    expect(field("decide-decision-error").textContent).toBe("Error: Select one option.");
    expect(page.focused).toBe(field("decide-decision-0"));
    expect(field("decide-remark").tagName).toBe("TEXTAREA");
    field("decide-decision-0").checked = true;
    field("decide-remark").value = "Thanks\nfor the week\n";
    await form.dispatch("submit");
    expect(sent.at(-2)![1].headers).toEqual({
      "x-addon-link": credential,
      "content-type": "application/json",
    });
    expect(JSON.parse(String(sent.at(-2)![1].body))).toMatchObject({
      remark: ["Thanks\r\nfor the week\r\n"],
    });
    const notice = page.root.querySelector("output[data-notice]")!;
    expect(notice.textContent).toBe("Decision saved.");
    expect(decisions).toEqual([{ decision: "Approve", remark: "Thanks\nfor the week\n" }]);
    const stale = browse(markup, base + "/links/decide#link=stale", fromPage);
    await vi.waitFor(() =>
      expect(stale.page.root.querySelector("output")!.textContent).toBe(
        "This link no longer works. Ask the sender for a new link.",
      ),
    );
    const text = "Clockify received too many requests. Try again in 5 seconds.";
    const busy = browse(markup, url, async () => Response.json({ error: text }, { status: 503 }));
    await vi.waitFor(() => expect(busy.page.root.querySelector("output")!.textContent).toBe(text));
    const offline = browse(markup, url, () => Promise.reject(new TypeError("offline")));
    await vi.waitFor(() =>
      expect(offline.page.root.querySelector("output")!.dataset.outcome).toBe("failed"),
    );
    const plain = browse(markup, url, async () => new Response("Plain <b>text</b>"));
    await vi.waitFor(() =>
      expect(plain.page.getElementById("app")!.textContent).toContain("Plain <b>text</b>"),
    );
  });

  it("sends a new secret once, then empties its field and shows the saved state", async () => {
    const markup = form({
      id: "configure",
      action: "/actions/configure",
      fields: [{ ...signing, set: false }],
      submit: "Save",
    }).value;
    const replies: Response[] = [];
    const { page, sent, field } = browse(
      `<html><body>${markup}</body></html>`,
      base + "/components/settings?auth_token=viewer",
      // The page cannot be drawn again, so the form stays and must not keep the secret.
      async (_path, init) =>
        init.method === "GET" ? new Response(null, { status: 503 }) : replies.shift()!,
    );
    const posted = () => sent.filter(([, init]) => init.method === "POST");
    const form_ = page.root.querySelector("form")!;
    const state = field("configure-signing-state");
    const box = page.root.querySelector("[data-clear]")!;
    const reply = (status: number, body: object) =>
      replies.push(
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      );
    reply(400, { errors: { signing: "Use at least 32 characters.", plan: "Needs PRO." } });
    field("configure-signing").value = "short";
    await form_.dispatch("submit");
    expect(JSON.parse(String(posted()[0]![1].body))).toEqual({ signing: ["short"] });
    // The form has no field for the second error, so the form itself says it.
    expect(form_.querySelector("output")!.textContent).toBe("Needs PRO.");
    expect([field("configure-signing").value, state.textContent, box.hidden]).toEqual([
      "short",
      "Status: not set.",
      true,
    ]);
    reply(200, { message: "Saved." });
    field("configure-signing").value = saved;
    await form_.dispatch("submit");
    expect(JSON.parse(String(posted()[1]![1].body))).toEqual({ signing: [saved] });
    expect([field("configure-signing").value, state.textContent, box.hidden]).toEqual([
      "",
      setState,
      false,
    ]);
    reply(200, { message: "Saved." });
    await form_.dispatch("submit");
    expect(JSON.parse(String(posted()[2]![1].body))).toEqual({ signing: [""] });
    expect(state.textContent).toBe(setState);
    expect(page.root.querySelector("output[data-notice]")!.textContent).toBe(
      "Saved. The page could not show the new state. Open the page again.",
    );
    reply(200, { message: "Saved." });
    field("configure-signing-clear").checked = true;
    await form_.dispatch("submit");
    expect(JSON.parse(String(posted()[3]![1].body))).toEqual({
      signing: [""],
      "signing:clear": ["true"],
    });
    expect([field("configure-signing-clear").checked, state.textContent, box.hidden]).toEqual([
      false,
      "Status: not set.",
      true,
    ]);
  });

  it("keeps a submitted secret out of the responses and the logs", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    const { emulator } = await installed();
    const page = await (await emulator.sendComponent("/components/review")).text();
    const both = await emulator.sendFromComponent("/actions/rotate", {
      method: "POST",
      body: { signing: [saved], "signing:clear": ["true"] },
    });
    const replaced = await emulator.sendFromComponent("/actions/rotate", {
      method: "POST",
      body: { signing: [saved] },
    });
    const replies = [await both.text(), await replaced.text()];
    expect([both.status, replaced.status]).toEqual([400, 200]);
    expect(replies.map((body) => JSON.parse(body))).toEqual([
      { errors: { signing: "Enter a new secret or clear the saved one, not both." } },
      { message: "Secret: replace." },
    ]);
    for (const text of [page, ...replies, JSON.stringify(logged.mock.calls)])
      expect(text).not.toContain("whsec_");
  });

  it("serves html results as HTML and rejected bodies as JSON field errors", async () => {
    const { app, ids, emulator, fromPage } = await installed();
    const preview = await emulator.sendFromComponent("/actions/preview", { method: "POST" });
    expect(preview.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(preview.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await preview.text()).toBe("<p>&lt;b&gt;</p>");
    const rejected = await emulator.sendFromComponent("/actions/save", {
      method: "POST",
      body: { note: "", hours: "1" },
    });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({
      errors: { note: "Enter a value.", days: "Select one or more options." },
    });
    const malformed = await emulator.sendFromComponent("/actions/save", {
      method: "POST",
      body: ["note"],
    });
    expect([malformed.status, await malformed.json()]).toEqual([
      400,
      { errors: { body: "Send the form fields as a JSON object." } },
    ]);
    const url = await app.links(ids).url("decide", { subject: "2026-W51" });
    const credential = decodeURIComponent(new URL(url).hash.slice("#link=".length));
    const headers = { "x-addon-link": credential, "content-type": "application/json" };
    const content = await fromPage("/links/decide", { method: "GET", headers });
    expect(content.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(content.headers.get("vary")).toBe("x-addon-link");
    const refused = await fromPage("/links/decide", {
      method: "POST",
      headers,
      body: JSON.stringify({ decision: "Later" }),
    });
    expect(refused.status).toBe(400);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(await refused.json()).toEqual({ errors: { decision: "Select one option." } });
    const checked = await emulator.sendFromComponent("/actions/check", {
      method: "POST",
      body: { note: " " },
    });
    expect([checked.status, await checked.json()]).toEqual([
      400,
      { errors: { note: "Enter a value." } },
    ]);
    const fine = await emulator.sendFromComponent("/actions/check", {
      method: "POST",
      body: { note: "ok" },
    });
    expect(await fine.json()).toEqual({ message: "Checked ok." });
    const crash = await emulator.sendFromComponent("/actions/crash", { method: "POST" });
    expect(crash.status).toBe(500);
    const quick = await app.links(ids).url("quick", { subject: "2026-W51" });
    const remark = (value: string) =>
      fromPage("/links/quick", {
        method: "POST",
        headers: {
          ...headers,
          "x-addon-link": decodeURIComponent(new URL(quick).hash.slice("#link=".length)),
        },
        body: JSON.stringify({ remark: [value] }),
      });
    // A form takes what the server takes: a request body of 1 MiB.
    expect((await remark("x".repeat(MAX_TEXT_LENGTH - 100))).status).toBe(200);
    expect((await remark("x".repeat(MAX_TEXT_LENGTH))).status).toBe(413);
  });
});
