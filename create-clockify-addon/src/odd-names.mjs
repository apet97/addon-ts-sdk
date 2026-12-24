import { partsOf } from "./page-forms.mjs";
import { verdict } from "./verdict.mjs";

/**
 * A tag in entities, and both kinds of quotes. HTML that escapes the name shows them as they are, and HTML that does
 * not shows the tag, or ends an attribute too early. The tag itself would also break a right add-on: Clockify takes no
 * < and no > in the name of a tag, and an add-on may give a tag the name of a client.
 */
const ending = ` &lt;b&gt;"Avalon's"`;
const unescaped = `<b>"Avalon`;
/** What an attribute holds that ended at the first quote, or at the second one. */
const cut = [`<b>`, `&lt;b&gt;`, `&lt;b&gt;"Avalon`];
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

/** Whether a document does not escape such a name: it shows the tag, or a quote ended an attribute. */
export function showsMarkup(html) {
  for (const { text, attributes = {} } of partsOf(html)) {
    const values = Object.values(attributes);
    if ([text, ...values].some((shown) => shown?.includes(unescaped)))
      return true;
    if (values.some((value) => cut.some((end) => value.endsWith(end))))
      return true;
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
          : "In this run no page and no HTML message showed the name of a client, a project, a task or a person.",
        failures,
        failed:
          "These put a name from Clockify into HTML as it is, so &lt;b&gt; in a name or in a description becomes <b>, and a quote ends an attribute. Write it with html`…` of @apet97/clockify-addon-sdk/ui/blocks, which escapes each value, and keep unsafeHtml for HTML of your own:",
        passed:
          "Every page and HTML message shows a name with &lt;b&gt; and quotes in it as text.",
      });
    },
  };
}
