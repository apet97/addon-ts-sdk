import { escapeClockifyHtmlText as escape } from "../clockify/clockify-security";
import { isHtml, unsafeHtml, type Html } from "../define/responses";
import { assertNever } from "../shared/assert-never";
import { isCanonicalRequestPath } from "../shared/path";
import type { FormField, FormValues, SecretField } from "./forms";

export { unsafeHtml, type Html } from "../define/responses";
export {
  FormError,
  MAX_TEXT_LENGTH,
  parseForm,
  secret,
  type FormField,
  type FormValues,
  type SecretChange,
  type SecretField,
} from "./forms";

/** Tables and lists show this many rows on each page when pageSize is not set. */
export const DEFAULT_PAGE_SIZE = 25;
/** The largest page size of a table or list. */
export const MAX_PAGE_SIZE = 100;
/** A table or list shows at most this many rows. Filter or page the data before you render it. */
export const MAX_ROWS = 1000;

/** A template value. Text and numbers are escaped, Html is used as it is, false, null and undefined show nothing. */
export type Content = Html | string | number | false | null | undefined | readonly Content[];

function render(value: Content): string {
  if (value === false || value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(render).join("");
  return isHtml(value) ? value.value : escape(String(value));
}

/** Build markup from a template literal. Each value is escaped unless it is Html. */
export function html(strings: TemplateStringsArray, ...values: readonly Content[]): Html {
  return unsafeHtml(
    strings.reduce((markup, text, index) => markup + render(values[index - 1]) + text),
  );
}

function attributes(values: Readonly<Record<string, string | boolean | undefined>>) {
  return Object.entries(values)
    .map(([name, value]) =>
      value === true ? " " + name : typeof value === "string" ? ` ${name}="${escape(value)}"` : "",
    )
    .join("");
}

/** How a table or list sorts and pages its rows. */
export interface RowOptions<Row> {
  /** A unique key for each row. Rows with the same order sort by key. */
  readonly key: (row: Row) => string;
  /** Compare two rows. Without it, rows sort by key. */
  readonly order?: (a: Row, b: Row) => number;
  /** The text to show when there are no rows. */
  readonly empty: string;
  /** Rows on each page, from 1 to MAX_PAGE_SIZE. */
  readonly pageSize?: number;
}

function arrange<Row>(items: readonly Row[], options: RowOptions<Row>) {
  const { key, order, pageSize = DEFAULT_PAGE_SIZE } = options;
  if (items.length > MAX_ROWS)
    throw new RangeError(`Show at most ${MAX_ROWS} rows. Filter or page the data first.`);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE)
    throw new RangeError(`Use a whole page size from 1 to ${MAX_PAGE_SIZE}.`);
  const keyed = items.map((item) => [key(item), item] as const);
  if (new Set(keyed.map(([id]) => id)).size !== keyed.length)
    throw new TypeError("Give each row a unique key.");
  keyed.sort(([a, x], [b, y]) => order?.(x, y) || (a < b ? -1 : a > b ? 1 : 0));
  return { rows: keyed.map(([, item]) => item), pageSize };
}

function pages(label: string, pageSize: number, count: number, markup: string) {
  if (count <= pageSize) return unsafeHtml(markup);
  return unsafeHtml(
    `<div data-pages="${pageSize}">${markup}<nav aria-label="Pages of ${escape(label)}">` +
      '<button type="button" aria-disabled="true">Previous page</button>' +
      `<output aria-live="polite">Page 1 of ${Math.ceil(count / pageSize)}</output>` +
      '<button type="button" aria-disabled="false">Next page</button></nav></div>',
  );
}

const hidden = (index: number, pageSize: number) => (index < pageSize ? "" : " hidden");

/** One table column. */
export interface Column<Row> {
  readonly label: string;
  readonly value: (row: Row) => Content;
  /** Show the cells of this column as row headers. */
  readonly rowHeader?: boolean;
}

export interface TableOptions<Row> extends RowOptions<Row> {
  readonly caption: string;
  readonly columns: readonly Column<Row>[];
  readonly rows: readonly Row[];
}

/** A captioned table with scoped headers in a scrollable region, an empty state and pages. */
export function table<Row>(options: TableOptions<Row>): Html {
  const { caption, columns } = options;
  const { rows, pageSize } = arrange(options.rows, options);
  if (!rows.length) return html`<p>${options.empty}</p>`;
  const cells = (row: Row) =>
    columns
      .map(({ value, rowHeader }) =>
        rowHeader ? `<th scope="row">${render(value(row))}</th>` : `<td>${render(value(row))}</td>`,
      )
      .join("");
  return pages(
    caption,
    pageSize,
    rows.length,
    `<div role="region" aria-label="${escape(caption)}" tabindex="0"><table>` +
      `<caption>${escape(caption)}</caption><thead><tr>` +
      columns.map(({ label }) => `<th scope="col">${escape(label)}</th>`).join("") +
      "</tr></thead><tbody>" +
      rows.map((row, index) => `<tr${hidden(index, pageSize)}>${cells(row)}</tr>`).join("") +
      "</tbody></table></div>",
  );
}

export interface ListOptions<Item> extends RowOptions<Item> {
  /** The accessible name of the list. */
  readonly label: string;
  readonly items: readonly Item[];
  readonly value: (item: Item) => Content;
}

/** A labelled list with an empty state and pages. */
export function list<Item>(options: ListOptions<Item>): Html {
  const { label, value } = options;
  const { rows, pageSize } = arrange(options.items, options);
  if (!rows.length) return html`<p>${options.empty}</p>`;
  const items = rows.map(
    (item, index) => `<li${hidden(index, pageSize)}>${render(value(item))}</li>`,
  );
  return pages(
    label,
    pageSize,
    rows.length,
    `<ul aria-label="${escape(label)}">${items.join("")}</ul>`,
  );
}

const token = /^[A-Za-z][\w-]*$/;
const secretStates = {
  set: "Status: set. The page does not show the saved secret. Leave the field empty to keep it.",
  unset: "Status: not set.",
};

export interface FormOptions<F extends FormField> {
  /** Unique on the page. The IDs of the field elements start with it. */
  readonly id: string;
  /** The same-origin path of the action or link page that gets the submission. */
  readonly action: string;
  /** Fields from text, number, checkbox, link, dropdown, dropdownMultiple and secret. */
  readonly fields: readonly F[];
  /** The text of the submit button. */
  readonly submit: string;
  /** Values to show in place of the field defaults. A secret field takes no value. */
  readonly values?: Partial<FormValues<Exclude<F, SecretField>>>;
  /** A message to show next to each invalid field, keyed by field ID. */
  readonly errors?: Readonly<Partial<Record<F["id"], string>>>;
}

function control(form: string, field: FormField, value: unknown, error: string | undefined) {
  const id = `${form}-${field.id}`;
  const label = escape(
    field.name + (field.type !== "SECRET" && field.required ? " (required)" : ""),
  );
  const hint =
    field.description === undefined ? "" : `<p id="${id}-hint">${escape(field.description)}</p>`;
  const notes = `${hint}<p id="${id}-error" data-error>${error === undefined ? "" : "Error: " + escape(error)}</p>`;
  const invalid = String(error !== undefined);
  const described =
    [hint && `${id}-hint`, error !== undefined && `${id}-error`].filter(Boolean).join(" ") ||
    undefined;
  switch (field.type) {
    case "TXT":
    case "LINK":
    case "NUMBER": {
      const area = field.type === "TXT" && field.multiline;
      return (
        `<div data-field="${field.id}"><label for="${id}">${label}</label>${notes}` +
        (area ? "<textarea" : "<input") +
        attributes({
          id,
          name: field.id,
          type: area ? undefined : { TXT: "text", LINK: "url", NUMBER: "number" }[field.type],
          rows: area && "8",
          step: field.type === "NUMBER" && field.fractions && "any",
          value: area ? undefined : String(value),
          placeholder: field.placeholder,
          required: field.required,
          readonly: field.readOnly,
          "aria-invalid": invalid,
          "aria-describedby": described,
        }) +
        (area ? `>\n${escape(String(value))}</textarea>` : ">") +
        (field.copyable ? `<button type="button" data-copy="${id}">Copy</button>` : "") +
        "</div>"
      );
    }
    case "CHECKBOX":
      return (
        `<div data-field="${field.id}"><input` +
        attributes({
          id,
          name: field.id,
          type: "checkbox",
          value: "true",
          checked: value === true,
          required: field.required,
          disabled: field.readOnly,
          "aria-invalid": invalid,
          "aria-describedby": described,
        }) +
        `><label for="${id}">${label}</label>${notes}</div>`
      );
    case "DROPDOWN_SINGLE":
    case "DROPDOWN_MULTIPLE": {
      const type = field.type === "DROPDOWN_SINGLE" ? "radio" : "checkbox";
      const chosen: unknown[] = [value].flat();
      const options = field.allowedValues.map(
        (option, index) =>
          "<div><input" +
          attributes({
            id: `${id}-${index}`,
            name: field.id,
            type,
            value: option,
            checked: chosen.includes(option),
            required: type === "radio" && field.required,
            disabled: field.readOnly,
            "aria-invalid": invalid,
          }) +
          `><label for="${id}-${index}">${escape(option)}</label></div>`,
      );
      return (
        `<fieldset data-field="${field.id}"${attributes({ "aria-describedby": described })}>` +
        `<legend>${label}</legend>${notes}${options.join("")}</fieldset>`
      );
    }
    case "SECRET":
      return (
        `<div data-field="${field.id}" data-secret><label for="${id}">${label}</label>` +
        `<p id="${id}-state" data-state>${secretStates[field.set ? "set" : "unset"]}</p>${notes}<input` +
        attributes({
          id,
          name: field.id,
          type: "password",
          autocomplete: "new-password",
          "aria-invalid": invalid,
          "aria-describedby": [`${id}-state`, described].filter(Boolean).join(" "),
        }) +
        `><div${attributes({ "data-clear": true, hidden: !field.set })}><input` +
        attributes({
          id: `${id}-clear`,
          name: `${field.id}:clear`,
          type: "checkbox",
          value: "true",
          "aria-invalid": invalid,
        }) +
        `><label for="${id}-clear">Clear the saved secret</label></div></div>`
      );
    default:
      return assertNever(field);
  }
}

/** A form whose labels, hints and errors are bound to its fields. pageScript sends it as JSON. */
export function form<const F extends FormField>(options: FormOptions<F>): Html {
  const { id, action, fields, submit } = options;
  const values: Readonly<Record<string, unknown>> = options.values ?? {};
  const errors: Readonly<Record<string, string | undefined>> = options.errors ?? {};
  if (!token.test(id) || !isCanonicalRequestPath(action))
    throw new TypeError(
      "Use letters, digits, - and _ in the form ID and a same-origin action path.",
    );
  const ids = new Set(fields.map(({ id }) => id));
  if (!fields.every(({ id }) => token.test(id)) || ids.size !== fields.length)
    throw new TypeError("Give each field a unique ID of letters, digits, - and _.");
  for (const { id: field } of fields) {
    const base = /^(.+)-(?:hint|error|state|clear|\d+)$/.exec(field)?.[1];
    if (base !== undefined && ids.has(base))
      throw new TypeError(
        `Fields ${base} and ${field} make the same element ID. Change one of the field IDs.`,
      );
  }
  return unsafeHtml(
    `<form${attributes({ id, action, method: "post", novalidate: true, "data-addon-form": true })}>` +
      fields
        .map((field) =>
          control(
            id,
            field,
            field.type === "SECRET" ? undefined : (values[field.id] ?? field.value),
            errors[field.id],
          ),
        )
        .join("") +
      `<button type="submit">${escape(submit)}</button><output aria-live="polite"></output></form>`,
  );
}

/** For each page path, the label and action path of each button that pageScript adds. */
export type PageActions = Readonly<
  Record<string, readonly (readonly [label: string, path: string])[]>
>;

/**
 * The browser module for component, settings and link pages. Serve it as a module asset.
 * It sends forms with the page credential, shows field errors and results in live regions,
 * empties secret fields after a save, pages tables and lists, copies read-only values,
 * loads link page content and adds the page actions.
 */
export function pageScript(actions: PageActions = {}): string {
  return `const pages = ${JSON.stringify(actions)};
const secrets = ${JSON.stringify(secretStates)};
const refusals = {
  "shutting-down": "The add-on is stopping. Try again in one minute.",
  "already-running": "This job is already running.",
  "too-many-jobs": "Too many jobs are running. Try again later.",
  "invalid-kind": "The add-on cannot run this job. Tell the add-on developer.",
  "invalid-state": "The job cannot start in its current state.",
  conflict: "Another change occurred at the same time. Try again.",
  "open-subject-exists": "A job of this type is already open in this workspace. Wait until it ends.",
  "installation-removed": "The add-on is not installed in this workspace.",
  "lost-lease": "Another worker took the job. Try again.",
};
const failures = {
  401: "Your session expired. Open the page again.",
  403: "You do not have access to this action.",
  429: "Too many requests. Try again in one minute.",
};
const offline = "The add-on did not answer. Check the connection and try again.";
const url = new URL(location.href);
const linked = document.documentElement.hasAttribute("data-addon-link");
const headers = {};
if (linked) {
  failures[401] = "This link no longer works. Ask the sender for a new link.";
  headers["x-addon-link"] = new URLSearchParams(url.hash.slice(1)).get("link") ?? "";
} else {
  headers["x-addon-token"] = url.searchParams.get("auth_token") ?? "";
  url.searchParams.delete("auth_token");
  history.replaceState(history.state, "", url.href);
}
const root = document.getElementById("app") ?? document.body;
function output() {
  const status = document.createElement("output");
  status.setAttribute("aria-live", "polite");
  return status;
}
function show(status, outcome, text) {
  status.dataset.outcome = outcome;
  status.textContent = text;
}
function result(text) {
  if (!text) return ["done", "Done."];
  let reply;
  try {
    reply = JSON.parse(text);
  } catch {
    return ["done", text];
  }
  if (typeof reply === "string") return ["done", reply];
  const message = typeof reply?.message === "string" ? reply.message : undefined;
  if (reply?.status === "started") return ["done", "Started. The job runs in the background."];
  if (reply?.status === "refused") {
    const why = refusals[reply.reason] ?? message ?? (typeof reply.reason === "string" ? "Reason: " + reply.reason + "." : "");
    return ["failed", ("Not started. " + why).trim()];
  }
  if (reply?.status === "failed") return ["failed", message ?? "The action failed. Try again later."];
  return ["done", message ?? "Done."];
}
function request(path, body) {
  return fetch(path, {
    method: body === undefined ? "GET" : "POST",
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
    body,
  });
}
function json(reply, text) {
  return /^application\\/json/i.test(reply.headers.get("content-type") ?? "") ? JSON.parse(text) : undefined;
}
function failure(status, answer) {
  const message = answer?.message ?? answer?.error;
  if (status !== 401 && typeof message === "string") return message;
  return failures[status] ?? "The request failed with HTTP " + status + ". Try again later.";
}
async function post(path, body, status) {
  show(status, "pending", "Working…");
  try {
    const reply = await request(path, JSON.stringify(body));
    const text = await reply.text();
    if (reply.ok) {
      show(status, ...result(text));
      return true;
    }
    const answer = json(reply, text);
    const errors = reply.status === 400 ? answer?.errors : undefined;
    show(status, "failed", errors ? "Correct the marked fields and try again." : failure(reply.status, answer));
    return errors;
  } catch {
    show(status, "failed", offline);
  }
}
function mark(form, errors) {
  let first;
  for (const field of form.querySelectorAll("[data-field]")) {
    const name = field.dataset.field;
    const message = Object.hasOwn(errors, name) ? errors[name] : "";
    const error = field.querySelector("[data-error]");
    const controls = field.querySelectorAll("input, select, textarea");
    const described = field.tagName === "FIELDSET" ? field : controls[0];
    const ids = (described.getAttribute("aria-describedby") ?? "").split(" ").filter((id) => id && id !== error.id);
    if (message) ids.push(error.id);
    if (ids.length) described.setAttribute("aria-describedby", ids.join(" "));
    else described.removeAttribute("aria-describedby");
    error.textContent = message ? "Error: " + message : "";
    for (const control of controls) control.setAttribute("aria-invalid", String(Boolean(message)));
    if (message) first ??= controls[0];
  }
  first?.focus();
}
function enhance(scope) {
  for (const form of scope.querySelectorAll("form[data-addon-form]")) {
    const status = form.querySelector("output");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (form.hasAttribute("aria-busy")) return;
      form.setAttribute("aria-busy", "true");
      const body = Object.create(null);
      const data = new FormData(form);
      for (const field of form.querySelectorAll("[readonly]")) data.delete(field.name);
      for (const [name, value] of data) (body[name] ??= []).push(value);
      const outcome = await post(form.getAttribute("action"), body, status);
      mark(form, outcome === true ? {} : (outcome ?? {}));
      if (outcome === true)
        for (const field of form.querySelectorAll("[data-secret]")) {
          const [input, clear] = field.querySelectorAll("input");
          const state = clear.checked ? "unset" : input.value.trim() ? "set" : "";
          if (state) {
            field.querySelector("[data-state]").textContent = secrets[state];
            field.querySelector("[data-clear]").hidden = state === "unset";
          }
          input.value = "";
          clear.checked = false;
        }
      form.removeAttribute("aria-busy");
    });
  }
  for (const pager of scope.querySelectorAll("[data-pages]")) {
    const size = Number(pager.dataset.pages);
    const items = [...pager.querySelector("tbody, ul").children];
    const count = Math.ceil(items.length / size);
    const [previous, label, next] = pager.lastElementChild.children;
    let page = 0;
    const go = (step) => {
      page = Math.min(Math.max(page + step, 0), count - 1);
      items.forEach((item, index) => {
        item.hidden = Math.floor(index / size) !== page;
      });
      previous.setAttribute("aria-disabled", String(page === 0));
      next.setAttribute("aria-disabled", String(page === count - 1));
      label.textContent = "Page " + (page + 1) + " of " + count;
    };
    previous.addEventListener("click", () => go(-1));
    next.addEventListener("click", () => go(1));
  }
  for (const button of scope.querySelectorAll("button[data-copy]")) {
    button.addEventListener("click", async () => {
      const field = document.getElementById(button.dataset.copy);
      const status = button.form.querySelector("output");
      try {
        await navigator.clipboard.writeText(field.value);
        show(status, "done", "Copied.");
      } catch {
        field.select();
        if (document.execCommand("copy")) show(status, "done", "Copied.");
        else show(status, "failed", "Copy failed. Select the text and copy it.");
      }
    });
  }
}
async function load() {
  const status = output();
  root.append(status);
  show(status, "pending", "Loading…");
  try {
    const reply = await request(location.pathname);
    const text = await reply.text();
    if (!reply.ok) return show(status, "failed", failure(reply.status, json(reply, text)));
    const content = document.createElement("div");
    if (/^text\\/html/i.test(reply.headers.get("content-type") ?? "")) content.innerHTML = text;
    else content.textContent = text;
    status.before(content);
    show(status, "done", "");
    enhance(content);
  } catch {
    show(status, "failed", offline);
  }
}
if (linked) load();
else {
  const status = output();
  for (const [label, path] of pages[location.pathname] ?? []) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", async () => {
      button.disabled = true;
      await post(path, {}, status);
      button.disabled = false;
    });
    root.append(button, status);
  }
  enhance(root);
}
`;
}

/** The stylesheet for pages that use the blocks. Serve it as a style asset. */
export const pageStyle: string = `:root{color-scheme:light;font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:light-dark(#333,#e4e4e4)}
:root[data-clockify-theme="dark"]{color-scheme:dark;background:#1e2226}
body{margin:0}
main{padding:16px}
h1{margin:0 0 12px;font-size:18px;font-weight:500}
p{margin:0 0 8px}
button,input,select,textarea{font:inherit}
button{margin:8px 8px 0 0;padding:5px 15px;border:1px solid transparent;border-radius:2px;color:#fff;background:#0277bd;cursor:pointer}
button:hover{background:#01579b}
:focus-visible{outline:2px solid #0277bd;outline-offset:2px}
button:disabled,[aria-disabled="true"]{opacity:.6;cursor:default}
output{display:block;margin-top:8px}
output[data-outcome="failed"],[data-error]{color:light-dark(#c62828,#ef9a9a);font-weight:500}
[data-error]:empty{display:none}
[data-field],fieldset{margin:0 0 12px}
fieldset{padding:0;border:0}
label,legend{display:block;margin:0 0 4px;padding:0}
[type="checkbox"]+label,[type="radio"]+label{display:inline;margin-inline-start:6px}
input:not([type="checkbox"],[type="radio"]),select,textarea{box-sizing:border-box;width:100%;max-width:32em;padding:5px 8px;border:1px solid #767676;border-radius:2px;background:transparent;color:inherit}
[aria-invalid="true"]{border:2px solid light-dark(#c62828,#ef9a9a)}
[role="region"]{overflow:auto;margin:0 0 12px}
table{border-collapse:collapse;width:100%}
caption{padding:0 0 4px;font-weight:500;text-align:start}
th,td{padding:4px 8px;border-bottom:1px solid light-dark(#ddd,#3a3f44);text-align:start;vertical-align:top}
nav{display:flex;flex-wrap:wrap;align-items:center;gap:0 8px}
`;
