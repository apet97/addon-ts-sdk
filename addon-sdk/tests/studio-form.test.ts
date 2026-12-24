// The settings form of the Studio's page, with a small stand-in for the DOM and for the Studio's server.
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

/** The parts of an element that studio.js uses. Every other property is a plain value. */
class Element {
  [property: string]: unknown;
  children: (Element | string)[] = [];
  dataset = {};
  constructor(readonly tag: string) {}
  append(...children: (Element | string)[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: (Element | string)[]) {
    this.children = children;
  }
  setAttribute() {}
  insertCell() {
    return new Element("td");
  }
  get options() {
    return this.children;
  }
  get selectedOptions() {
    return this.children.filter((option) => (option as Element).selected);
  }
  /** The text and the elements inside. */
  get inside(): (Element | string)[] {
    return this.children.flatMap((child) =>
      typeof child === "string" ? [child] : [child, ...child.inside],
    );
  }
}

const settings = [
  { id: "hours", name: "Hours", type: "NUMBER", value: 10 },
  { id: "note", name: "Note", type: "TXT", value: "none" },
  { id: "apiKeySecret", name: "Key", type: "TXT", value: "" },
  { id: "round", name: "Round", type: "CHECKBOX", value: false },
  { id: "mode", name: "Mode", type: "DROPDOWN_SINGLE", value: "a", allowedValues: ["a", "b"] },
];

async function studio(values: object) {
  const state = {
    boot: "1",
    ...{ roles: [], plans: [], currencies: [], timeZones: [], themes: [], pages: [] },
    ...{ webhooks: [], schedules: [], users: [], capabilities: [], activity: [], requests: [] },
    ...{ logs: [], readiness: { status: "pending" } },
    settings: { tabs: [{ settings }] },
    savedSettings: { generation: "1", values } as object | null,
  };
  const sent: { settings: { id: string; value: unknown }[] }[] = [];
  const elements = new Map<string, Element>();
  const document = {
    getElementById(id: string) {
      if (!elements.has(id)) elements.set(id, new Element(id));
      return elements.get(id);
    },
    createElement: (tag: string) => new Element(tag),
    querySelectorAll: () => [],
  };
  let poll = async () => {};
  const names = { document, location: {}, window: { addEventListener() {} } };
  const page = {
    ...names,
    fetch: async (_: string, init?: { body: string }) => {
      if (init) sent.push(JSON.parse(init.body));
      return Response.json(init ? { label: "SETTINGS_UPDATED", status: "204" } : state);
    },
    Option: function (text: string, value: string) {
      return Object.assign(new Element("option"), { textContent: text, value });
    },
    setInterval: (refresh: () => Promise<void>) => (poll = refresh),
  };
  const source = await readFile(
    new URL("../../create-clockify-addon/src/studio.js", import.meta.url),
    "utf8",
  );
  const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
  await new AsyncFunction(...Object.keys(page), source)(...Object.values(page));
  const form = () => document.getElementById("settings")!;
  const input = (name: string) => {
    const label = form().inside.find(
      (item) => item instanceof Element && String(item.children[0]).startsWith(`${name} `),
    ) as Element;
    return label.children[1] as Element;
  };
  return {
    state,
    form,
    input,
    poll: () => poll(),
    async save() {
      (form().onsubmit as (event: object) => void)({ preventDefault() {} });
      await expect.poll(() => sent.length).toBeGreaterThan(0);
      return Object.fromEntries(sent.pop()!.settings.map(({ id, value }) => [id, value]));
    },
  };
}

it("shows the stored values, and the default of a setting that nobody saved", async () => {
  const page = await studio({ hours: 7.5, round: true, mode: "b" });
  expect(page.input("Hours").value).toBe(7.5);
  expect(page.input("Note").value).toBe("none");
  expect(page.input("Round").checked).toBe(true);
  expect(page.input("Mode").selectedOptions).toMatchObject([{ value: "b" }]);

  // A new installation, for example after a change of the role, starts with the defaults.
  page.state.savedSettings = { generation: "2", values: {} };
  await page.poll();
  expect(page.input("Hours").value).toBe(10);
  expect(page.input("Round").checked).toBe(false);
});

it("lets the browser send a fraction", async () => {
  const page = await studio({});
  // Without a step, a number field takes whole numbers only, and the browser does not submit the form.
  expect(page.input("Hours").step).toBe("any");
  page.input("Hours").value = "7.5";
  expect(await page.save()).toMatchObject({ hours: 7.5, note: "none" });
});

it("keeps a stored value in which the server hides a token", async () => {
  const page = await studio({ note: "https://example.com/?key=[token]" });
  expect(page.form().inside).toContain("Note (stored, not shown) ");
  expect(await page.save()).not.toHaveProperty("note");
});

it("keeps a stored secret that it does not show, until somebody enters another one", async () => {
  const page = await studio({ apiKeySecret: "[redacted]" });
  expect(page.form().inside).toContain("Key (stored, not shown) ");
  expect(page.input("Key").value).toBe("");
  expect(await page.save()).not.toHaveProperty("apiKeySecret");
  page.input("Key").value = "new";
  (page.input("Key").oninput as () => void)();
  expect(await page.save()).toHaveProperty("apiKeySecret", "new");
});
