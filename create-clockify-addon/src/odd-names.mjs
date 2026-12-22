import { partsOf } from "./page-forms.mjs";
import { verdict } from "./verdict.mjs";

/** A tag and both kinds of quotes. A page that writes them as they are shows bold text, or ends an attribute too early. */
const ending = ` <b>"Avalon's"</b>`;
/** What an attribute holds that ended at the first quote, or at the second one. */
const cut = [`<b>`, `<b>"Avalon`];
const isHtml =
  /<(?:!doctype|html|body|table|t[dhr]|div|span|p|br|[uo]l|li|h[1-6]|a|img)\b/i;

/** Change each text of a record and of what it holds. `change(name, text)` returns the new text, or none. */
export function changeTexts(value, change, name = "") {
  if (typeof value === "string") return change(name, value) ?? value;
  if (typeof value === "object" && value !== null)
    for (const [key, inner] of Object.entries(value))
      value[key] = changeTexts(
        inner,
        change,
        Array.isArray(value) ? name : key,
      );
  return value;
}

/** Give each record of `tables` another name, also where another record repeats the name. */
export function renameRecords(state, tables, rename) {
  const names = new Map(
    tables
      .flatMap((table) => state[table] ?? [])
      .filter(({ name }) => name)
      .map(({ name }) => [name, rename(name)]),
  );
  changeTexts(state, (field, text) =>
    /name$/i.test(field) ? names.get(text) : undefined,
  );
}

/**
 * Give each client, project, task and person of the emulated workspace a name that a page must escape. The description
 * of an entry gets the same ending: every member of a workspace can write one.
 */
export function giveOddNames(state) {
  renameRecords(
    state,
    ["clients", "projects", "tasks", "users"],
    (name) => name + ending,
  );
  for (const entry of state.entries ?? [])
    if (entry.description) entry.description += ending;
}

/** Whether a document shows such a name as markup: the tag became an element, or a quote ended an attribute. */
export function showsMarkup(html) {
  let before;
  for (const part of partsOf(html)) {
    if (before === "b" && part.text?.startsWith('"Avalon')) return true;
    const values = Object.values(part.attributes ?? {});
    if (values.some((value) => cut.some((end) => value.endsWith(end))))
      return true;
    before = part.start;
  }
  return false;
}

/** The texts of a message: those inside a JSON body, or else the body itself. */
function textsOf(body) {
  const texts = [];
  try {
    changeTexts({ body: JSON.parse(body) }, (_, text) => void texts.push(text));
  } catch {
    texts.push(body);
  }
  return texts;
}

/** Look for the odd names in what the add-on shows. */
export function watchNames() {
  const failures = [];
  let seen = false;
  function look(at, html) {
    seen ||= html.includes("Avalon");
    if (showsMarkup(html)) failures.push(at);
  }
  return {
    /** Look at an answer of the add-on. */
    answer({ at, html, text }) {
      if (html) look(at, text);
    },
    check(messages) {
      for (const { method, path, body } of messages)
        for (const text of textsOf(body))
          if (isHtml.test(text)) look(`the message to ${method} ${path}`, text);
      return verdict("names.escaped", {
        none: seen
          ? undefined
          : "No page and no HTML message showed the name of a client, a project, a task or a person.",
        failures,
        failed:
          "These put a name from Clockify into HTML as it is, so a tag in a name or in a description becomes part of the page. Write it with html`…` of @apet97/clockify-addon-sdk/ui/blocks, which escapes each value, and keep unsafeHtml for HTML of your own:",
        passed:
          "Every page and HTML message shows a name with a tag and quotes in it as text.",
      });
    },
  };
}
