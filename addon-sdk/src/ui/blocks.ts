import { escapeClockifyHtmlText as escape } from "../clockify/clockify-security";
import { isHtml, unsafeHtml, type Html } from "../define/responses";
import { assertNever } from "../shared/assert-never";
import { isCanonicalRequestPath } from "../shared/path";
import type { FileField, FormField, FormValues, HiddenField, SecretField } from "./forms";

export { unsafeHtml, type Html } from "../define/responses";
export {
  FormError,
  MAX_TEXT_LENGTH,
  date,
  file,
  hidden,
  parseForm,
  parseQuery,
  secret,
  type DateField,
  type FileField,
  type FormField,
  type FormValues,
  type HiddenField,
  type SecretChange,
  type SecretField,
} from "./forms";

/** Tables and lists show this many rows on each page when pageSize is not set. */
export const DEFAULT_PAGE_SIZE = 25;
/** The largest page size of a table or list. */
export const MAX_PAGE_SIZE = 100;
/** A table or list holds at most this many rows, and says how many there are when it gets more. */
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
  /** How many rows there are, when you give only some of them. The block then says so. */
  readonly total?: number;
  /** The page of a long list that you give, from rowPart. It needs total. The rows keep the order you give. */
  readonly part?: RowPart;
}

/** One page of a list that is too long to read at once. */
export interface RowPart {
  /** The query parameter that holds the page number. */
  readonly name: string;
  /** The page number, from 1. */
  readonly page: number;
  /** How many rows to read. */
  readonly limit: number;
  /** How many rows to skip. */
  readonly offset: number;
}

/**
 * The page of a long list that the viewer asks for, from the page's `ctx.request.query`. Read `limit` rows from
 * `offset`, count them all, and give both to table, `{ rows, total, part }`, or list, `{ items, total, part }`. The block shows the buttons.
 * Give each such list on one page its own `name`.
 */
export function rowPart(
  query: URLSearchParams | undefined,
  { name = "page", limit = DEFAULT_PAGE_SIZE }: Partial<Pick<RowPart, "name" | "limit">> = {},
): RowPart {
  if (!token.test(name)) throw new TypeError("Use letters, digits, - and _ in the part name.");
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE)
    throw new RangeError(`Use a whole limit from 1 to ${MAX_PAGE_SIZE}.`);
  const asked = query?.get(name) ?? "";
  const page = /^[1-9]\d{0,8}$/.test(asked) ? Number(asked) : 1;
  return { name, page, limit, offset: (page - 1) * limit };
}

const count = (value: number) => value.toLocaleString("en-US");

function arrange<Row>(items: readonly Row[], options: RowOptions<Row>) {
  const { key, order, pageSize = DEFAULT_PAGE_SIZE, part, total = items.length } = options;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE)
    throw new RangeError(`Use a whole page size from 1 to ${MAX_PAGE_SIZE}.`);
  if (!Number.isInteger(total) || total < items.length)
    throw new RangeError("Give total as the number of all rows, the rows you give included.");
  if (part && options.total === undefined)
    throw new TypeError("Give total with part, so that the page says how many rows there are.");
  if (part && items.length > part.limit)
    throw new RangeError(`Give at most the ${part.limit} rows of this part.`);
  const keyed = items.map((item) => [key(item), item] as const);
  if (new Set(keyed.map(([id]) => id)).size !== keyed.length)
    throw new TypeError("Give each row a unique key.");
  if (!part) keyed.sort(([a, x], [b, y]) => order?.(x, y) || (a < b ? -1 : a > b ? 1 : 0));
  return {
    rows: keyed.slice(0, MAX_ROWS).map(([, item]) => item),
    pageSize: part ? MAX_PAGE_SIZE : pageSize,
    total,
  };
}

const pager = (label: string, position: string, back: string, next: string, data = "") =>
  `<nav aria-label="Pages of ${escape(label)}"${data}><button type="button"${back}>Previous page</button>` +
  `<output aria-live="polite">${position}</output><button type="button"${next}>Next page</button></nav>`;

/** Add the buttons of a paged block, and say how many rows there are when the block does not hold them all. */
function pages<Row>(
  label: string,
  { rows, pageSize, total }: { rows: readonly Row[]; pageSize: number; total: number },
  { part, empty }: RowOptions<Row>,
  markup: string,
) {
  if (part) {
    const last = Math.max(1, Math.ceil(total / part.limit));
    if (last === 1 && part.page === 1) return unsafeHtml(rows.length ? markup : emptyText(empty));
    const step = (page: number, on: boolean) =>
      attributes({ "data-page": String(page), "aria-disabled": String(!on) });
    return unsafeHtml(
      (rows.length ? markup : "<p>This page has no rows.</p>") +
        pager(
          label,
          `Page ${count(part.page)} of ${count(last)}, ${count(total)} rows`,
          step(Math.min(part.page - 1, last), part.page > 1),
          step(part.page + 1, part.page < last),
          attributes({ "data-part": part.name }),
        ),
    );
  }
  if (!rows.length && !total) return unsafeHtml(emptyText(empty));
  const cut =
    total > rows.length ? `<p>Shown: ${count(rows.length)} of ${count(total)} rows.</p>` : "";
  if (rows.length <= pageSize) return unsafeHtml(cut + markup);
  return unsafeHtml(
    `${cut}<div data-pages="${pageSize}">${markup}` +
      pager(
        label,
        `Page 1 of ${Math.ceil(rows.length / pageSize)}`,
        ' aria-disabled="true"',
        ' aria-disabled="false"',
      ) +
      "</div>",
  );
}

const emptyText = (text: string) => `<p>${escape(text)}</p>`;
const hide = (index: number, pageSize: number) => (index < pageSize ? "" : " hidden");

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
  const arranged = arrange(options.rows, options);
  const { rows, pageSize } = arranged;
  const cells = (row: Row) =>
    columns
      .map(({ value, rowHeader }) =>
        rowHeader ? `<th scope="row">${render(value(row))}</th>` : `<td>${render(value(row))}</td>`,
      )
      .join("");
  return pages(
    caption,
    arranged,
    options,
    `<div role="region" aria-label="${escape(caption)}" tabindex="0"><table>` +
      `<caption>${escape(caption)}</caption><thead><tr>` +
      columns.map(({ label }) => `<th scope="col">${escape(label)}</th>`).join("") +
      "</tr></thead><tbody>" +
      rows.map((row, index) => `<tr${hide(index, pageSize)}>${cells(row)}</tr>`).join("") +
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
  const arranged = arrange(options.items, options);
  const { rows, pageSize } = arranged;
  const items = rows.map(
    (item, index) => `<li${hide(index, pageSize)}>${render(value(item))}</li>`,
  );
  return pages(
    label,
    arranged,
    options,
    `<ul aria-label="${escape(label)}">${items.join("")}</ul>`,
  );
}

const token = /^[A-Za-z][\w-]*$/;
const secretStates = {
  set: "Status: set. The page does not show the saved secret. Leave the field empty to keep it.",
  unset: "Status: not set.",
};

/** A dropdown with more options than this shows as a select list instead of radio buttons. */
const MAX_RADIOS = 7;

type Filled<F> = Exclude<F, SecretField | HiddenField | FileField>;
type Present<F extends FormField> = [Filled<F>] extends [never]
  ? { readonly values?: Record<never, never> }
  : [Extract<F, HiddenField>] extends [never]
    ? { readonly values: Partial<FormValues<Filled<F>>> }
    : { readonly values: FormValues<Filled<F>> };

/**
 * `values` holds what the fields show: the saved values of the record or setting that the form changes. A field that
 * `values` leaves out shows its declared value, which a person would then save over the saved one. So a form with
 * fields to fill in needs `values`: give `{}` only when nothing is saved yet. A form with a hidden field changes the
 * record that the field names, and needs the value of each field. A secret or file field takes no value.
 */
export type FormOptions<F extends FormField> = Present<F> & {
  /** Unique on the page. The IDs of the field elements start with it. */
  readonly id: string;
  /**
   * The same-origin path of the action or link page that gets the submission. After a success the page is drawn again.
   * Without an action the form chooses what its own page shows: the page is drawn again with the fields in its query,
   * which parseQuery reads.
   */
  readonly action?: string;
  /** Fields from text, number, checkbox, link, dropdown, dropdownMultiple, date, file, hidden and secret. */
  readonly fields: readonly F[];
  /** The text of the submit button. */
  readonly submit: string;
  /** A message to show next to each invalid field, keyed by field ID. */
  readonly errors?: Readonly<Partial<Record<F["id"], string>>>;
};

function control(form: string, field: FormField, value: unknown, error: string | undefined) {
  if (field.type === "HIDDEN")
    return `<input${attributes({ name: field.id, type: "hidden", value: field.value })}>`;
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
    case "DATE":
    case "NUMBER": {
      const area = field.type === "TXT" && field.multiline;
      return (
        `<div data-field="${field.id}"><label for="${id}">${label}</label>${notes}` +
        (area ? "<textarea" : "<input") +
        attributes({
          id,
          name: field.id,
          type: area
            ? undefined
            : { TXT: "text", LINK: "url", DATE: "date", NUMBER: "number" }[field.type],
          rows: area && "8",
          step: field.type === "NUMBER" && field.fractions && "any",
          value: area ? undefined : String(value),
          placeholder: field.type === "DATE" ? undefined : field.placeholder,
          required: field.required,
          readonly: field.readOnly,
          "aria-invalid": invalid,
          "aria-describedby": described,
        }) +
        (area ? `>\n${escape(String(value))}</textarea>` : ">") +
        (field.type !== "DATE" && field.copyable
          ? `<button type="button" data-copy="${id}">Copy</button>`
          : "") +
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
      const shown = (option: string) =>
        escape(
          (field.labels && Object.hasOwn(field.labels, option) && field.labels[option]) || option,
        );
      const long = field.allowedValues.length > MAX_RADIOS;
      if (long && type === "radio") {
        const known = field.allowedValues.includes(String(value));
        const blank = !field.allowedValues.includes("") && (!field.required || !known);
        return (
          `<div data-field="${field.id}"><label for="${id}">${label}</label>${notes}<select` +
          attributes({
            id,
            name: field.id,
            required: field.required,
            disabled: field.readOnly,
            "aria-invalid": invalid,
            "aria-describedby": described,
          }) +
          `>${blank ? '<option value="">Select one option</option>' : ""}` +
          field.allowedValues
            .map(
              (option) =>
                `<option${attributes({ value: option, selected: option === value })}>${shown(option)}</option>`,
            )
            .join("") +
          "</select></div>"
        );
      }
      const choice = (option: string, end: number, checked: boolean, name: string) =>
        "<div><input" +
        attributes({
          id: `${id}-${end}`,
          name: field.id,
          type,
          value: option,
          checked,
          required: type === "radio" && field.required,
          disabled: field.readOnly,
          "aria-invalid": invalid,
        }) +
        `><label for="${id}-${end}">${name}</label></div>`;
      const options = field.allowedValues.map((option, index) =>
        choice(option, index, chosen.includes(option), shown(option)),
      );
      // A person cannot clear a radio button, so a field that may stay empty has a button for that.
      if (type === "radio" && !field.required && !field.allowedValues.includes(""))
        options.unshift(
          choice("", options.length, !field.allowedValues.includes(String(value)), "None"),
        );
      return (
        `<fieldset data-field="${field.id}"${attributes({ "aria-describedby": described })}>` +
        `<legend>${label}</legend>${notes}${long ? `<div data-options>${options.join("")}</div>` : options.join("")}</fieldset>`
      );
    }
    case "FILE":
      return (
        `<div data-field="${field.id}"><label for="${id}">${label}</label>${notes}<input` +
        attributes({
          id,
          name: field.id,
          type: "file",
          accept: field.accept,
          required: field.required,
          "aria-invalid": invalid,
          "aria-describedby": described,
        }) +
        "></div>"
      );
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

/** A form whose labels, hints and errors are bound to its fields. pageScript sends it and draws the page again. */
export function form<const F extends FormField>(options: FormOptions<F>): Html {
  const { id, action, fields, submit } = options;
  const values = (options.values ?? {}) as Readonly<Record<string, unknown>>;
  const errors: Readonly<Record<string, string | undefined>> = options.errors ?? {};
  if (!token.test(id) || (action !== undefined && !isCanonicalRequestPath(action)))
    throw new TypeError(
      "Use letters, digits, - and _ in the form ID and a same-origin action path.",
    );
  const unsafe = fields.find(({ type }) => type === "SECRET" || type === "FILE");
  if (action === undefined && unsafe)
    throw new TypeError(
      `Form ${id} has no action, so its ${unsafe.type.toLowerCase()} would be in the page's query.`,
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
    `<form${attributes({ id, action, method: action === undefined ? "get" : "post", novalidate: true, "data-addon-form": true })}>` +
      fields
        .map((field) =>
          control(
            id,
            field,
            field.type === "SECRET" || field.type === "HIDDEN"
              ? undefined
              : (values[field.id] ?? ("value" in field ? field.value : undefined)),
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
 * saves the file of an action that answers with `content-disposition: attachment`,
 * empties secret fields after a save, pages tables and lists, copies read-only values,
 * loads link page content and adds the page actions. After an action succeeds, it asks the page
 * handler for the page again and shows the new content, so the handler alone draws the page.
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
  "query-limit": "The request used too many database queries to start a job. Tell the add-on developer.",
};
const failures = {
  401: "Your session expired. Open the page again.",
  403: "You do not have access to this action.",
  413: "The form is larger than the add-on accepts. Choose a smaller file or enter less text.",
  429: "Too many requests. Try again in one minute.",
};
const offline = "The add-on did not answer. Check the connection and try again.";
const unsure = "The add-on did not answer, so this may be done already. Check the connection and the result before you try again.";
/** What a proxy answers when the add-on did not. */
const gateway = [502, 504, 520, 521, 522, 523, 524];
const unread = "The page could not read the file. Save it as UTF-8 text and choose it again.";
const correct = "Correct the marked fields and try again.";
const lost = "The page could not show the new state. Open the page again.";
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
/** A page that does not use defineComponent can have no element with the ID app. */
const content = (page) => page.getElementById("app") ?? page.body;
const root = content(document);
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
function failure(status, answer, sent) {
  const message = answer?.message ?? answer?.error;
  if (status !== 401 && typeof message === "string") return message;
  if (sent && gateway.includes(status)) return unsure;
  return failures[status] ?? "The add-on could not do this (error " + status + "). Try again later.";
}
/** With sent, the request was an action, which can be done although its answer is lost. */
async function refusal(reply, sent) {
  const text = await reply.text();
  const json = /^application\\/json/i.test(reply.headers.get("content-type") ?? "");
  const answer = json ? JSON.parse(text) : undefined;
  const errors = reply.status === 400 ? answer?.errors : undefined;
  return { outcome: "failed", status: reply.status, errors, text: errors ? correct : failure(reply.status, answer, sent) };
}
/** The file name in a content-disposition header (RFC 6266). A name in quotes can hold a semicolon. */
function fileName(disposition) {
  const encoded = /filename\\*=UTF-8''([^;\\s]+)/i.exec(disposition.replace(/"[^"]*"/g, '""'))?.[1];
  try {
    if (encoded) return decodeURIComponent(encoded);
  } catch {
    // The plain name stands beside it.
  }
  return (/filename="([^"]+)"/i.exec(disposition) ?? /filename=([^";]+)/i.exec(disposition))?.[1] ?? "download";
}
/** Save the file that an action answers with. A plain link to it cannot send the page credential. */
function save(file, disposition) {
  const name = fileName(disposition);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  return { outcome: "done", file: true, text: "The download of " + name + " started." };
}
async function post(path, body) {
  try {
    const reply = await request(path, JSON.stringify(body));
    if (!reply.ok) return await refusal(reply, true);
    const disposition = reply.headers.get("content-disposition") ?? "";
    if (/^attachment/i.test(disposition)) return save(await reply.blob(), disposition);
    const [outcome, text] = result(await reply.text());
    return { outcome, text };
  } catch {
    return { outcome: "failed", text: unsure };
  }
}
const same = (selector, name, value) =>
  [...root.querySelectorAll(selector)].find((element) => element.getAttribute(name) === value);
const label = (element) => element?.getAttribute("aria-label");
const submitter = (form) => form?.querySelector("button[type=submit]");
/** Name the focused element, so that its successor in the new content gets the focus. */
function focused() {
  const element = document.activeElement;
  if (!element || !drawn.some((node) => node.contains(element))) return () => {};
  const { id } = element;
  // A field with the ID id hides the id property of its form.
  const form = element === submitter(element.form) ? element.form.getAttribute("id") : "";
  const nav = element.closest("nav");
  const step = nav ? [...nav.children].indexOf(element) : -1;
  const region = label(element.closest("[role=region]"));
  return () => {
    const next =
      (id && document.getElementById(id)) ||
      (form && submitter(document.getElementById(form))) ||
      (nav && same("nav", "aria-label", label(nav))?.children[step]) ||
      (region && same("[role=region]", "aria-label", region)) ||
      root.querySelector("h1") ||
      root;
    if (next === root || next.tagName === "H1") next.setAttribute("tabindex", "-1");
    next.focus({ preventScroll: true });
  };
}
/** The forms that wait for an answer, by ID, and the forms whose content was accepted. */
const running = new Set();
const accepted = new Set();
/** What a form changes: its action and its hidden values. New content can have a form with the same ID for another record. */
const target = (form) =>
  form && JSON.stringify([form.getAttribute("action"), ...[...form.querySelectorAll("input[type=hidden]")].map(({ name, value }) => [name, value])]);
/** Keep what a person typed in the forms that the add-on has not accepted, for the same form of the same record. */
function typed() {
  const kept = [];
  for (const form of root.querySelectorAll("form[data-addon-form]")) {
    const formId = form.getAttribute("id");
    if (accepted.has(formId)) continue;
    for (const field of form.querySelectorAll("input, select, textarea")) {
      if (!field.id) continue;
      const box = field.type === "checkbox" || field.type === "radio";
      const initial = field.options
        ? ([...field.options].find((option) => option.defaultSelected) ?? field.options[0])?.value
        : field.defaultValue;
      if (box ? field.checked !== field.defaultChecked : field.value !== initial)
        kept.push([formId, target(form), field.id, field.value, field.checked, box, field.files]);
    }
  }
  return () => {
    for (const [formId, record, id, value, checked, box, files] of kept) {
      if (target(document.getElementById(formId)) !== record) continue;
      const field = document.getElementById(id);
      if (!field || field.readOnly || field.disabled) continue;
      if (files) field.files = files;
      else if (box) {
        if (field.value === value) field.checked = checked;
      } else if (!field.options || [...field.options].some((option) => option.value === value)) field.value = value;
    }
  };
}
let drawn = [];
let turn = 0;
/** The query of the latest request that chooses what the page shows. */
let wanted = url.search;
/** Every query parameter that held a page number. */
const parts = new Set();
/** A query without its page numbers. */
function choices(search) {
  const rest = new URLSearchParams(search);
  for (const name of parts) rest.delete(name);
  return String(rest);
}
const stale = { outcome: "stale", text: "" };
/**
 * Ask the page handler for the page and show it. The content changes only when the page answers, and the latest
 * request wins. The address gets the query of the content that it shows, and never holds the credential.
 * Returns undefined, stale when a later request took over, or what went wrong.
 */
async function draw(search, restart) {
  const current = ++turn;
  wanted = search;
  let problem;
  let fresh = [];
  try {
    const reply = await request(location.pathname + search);
    if (!reply.ok) problem = await refusal(reply);
    else {
      const text = await reply.text();
      if (!/^text\\/html/i.test(reply.headers.get("content-type") ?? "")) fresh = text ? [text] : [];
      else if (linked) {
        const page = document.createElement("div");
        page.innerHTML = text;
        fresh = [page];
      } else fresh = [...content(new DOMParser().parseFromString(text, "text/html")).childNodes];
      if (!fresh.length) problem = { outcome: "failed", text: lost };
    }
  } catch {
    problem = { outcome: "failed", text: offline };
  }
  if (current !== turn) return stale;
  if (problem) {
    wanted = url.search;
    accepted.clear();
    return problem;
  }
  const focus = focused();
  const fill = typed();
  const seen = new Map(
    restart ? [] : [...root.querySelectorAll("[data-pages]")].map((block) => [label(block.lastElementChild), block.dataset.page]),
  );
  const [x, y] = [scrollX, scrollY];
  for (const node of drawn) node.remove();
  tools[0].before(...fresh);
  drawn = contents();
  accepted.clear();
  enhance(root, seen);
  fill();
  focus();
  scrollTo(x, y);
  if (search !== url.search) {
    url.search = search;
    history.replaceState(history.state, "", url.href);
  }
}
/** A link that works once ends with its action: take away what a person could still press. */
function close() {
  for (const node of root.querySelectorAll("form[data-addon-form], nav[data-part]")) node.remove();
  root.setAttribute("tabindex", "-1");
  root.focus({ preventScroll: true });
}
/** Run an action, then draw the page again. A refusal changes nothing on the page. */
async function act(path, body, accept = () => {}) {
  const answer = await post(path, body);
  if (answer.outcome !== "done") return answer;
  // A form that gives a file keeps its choices, for the next file.
  if (!answer.file) accept();
  const problem = await draw(wanted);
  const ended = linked && (problem?.status === 401 || problem?.status === 410);
  if (ended) close();
  show(notice, "done", problem && problem !== stale && !ended ? answer.text + " " + lost : answer.text);
  return answer;
}
/**
 * The query of a form that chooses what the page shows, with an empty value for a field without one. It keeps the
 * choices of the other forms and starts each long list at its first page.
 */
function query(form, entries) {
  const search = new URLSearchParams(wanted);
  const names = new Set([...form.querySelectorAll("input, select, textarea")].map((field) => field.name));
  for (const name of [...names, ...parts]) search.delete(name);
  for (const [name, value] of entries) search.append(name, value);
  for (const name of names) if (name && !search.has(name)) search.append(name, "");
  return search.size ? "?" + search : "";
}
/** The JSON body of a form: a list of values for each field, false for a clear box and the text of a file. */
async function values(form, data) {
  const body = Object.create(null);
  for (const [name, value] of data)
    (body[name] ??= []).push(typeof value === "string" ? value : new TextDecoder("utf-8", { fatal: true }).decode(await value.arrayBuffer()));
  for (const { dataset, firstElementChild: box } of form.querySelectorAll("[data-field]"))
    if (box.getAttribute("type") === "checkbox" && !box.disabled) body[dataset.field] ??= [false];
  return body;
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
  const names = [...form.querySelectorAll("[data-field]")].map((field) => field.dataset.field);
  return Object.keys(errors).filter((name) => !names.includes(name)).map((name) => errors[name]).join(" ");
}
function emptySecrets(form) {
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
}
function wait(form) {
  show(form.querySelector("output"), "pending", "Working…");
}
/**
 * What a person typed that the browser cannot read, such as 31.02.2026 or a date without its year. The value of such a
 * field is empty, so only the page can tell it from a field that was left empty.
 */
function unreadable(form) {
  const wrong = [...form.querySelectorAll("input")].filter((field) => field.validity.badInput);
  return wrong.length
    ? Object.fromEntries(wrong.map(({ name, type }) => [name, type === "date" ? "Enter a full date that exists." : "Enter a number."]))
    : undefined;
}
async function send(form, id) {
  const data = new FormData(form);
  for (const field of form.querySelectorAll("[readonly]")) data.delete(field.name);
  const sent = target(form);
  const accept = () => {
    const now = document.getElementById(id);
    if (target(now) !== sent) return;
    accepted.add(id);
    emptySecrets(now);
  };
  const path = form.getAttribute("action");
  show(notice, "done", "");
  const errors = unreadable(form);
  if (errors) return { outcome: "failed", errors, text: correct };
  if (path === null) {
    accepted.add(id);
    const problem = await draw(query(form, data), true);
    if (problem) return problem;
    show(notice, "done", "The page is up to date.");
    return { outcome: "done" };
  }
  let body;
  try {
    body = await values(form, data);
  } catch {
    return { outcome: "failed", text: unread };
  }
  return act(path, body, accept);
}
/** The buttons of a form in a table row all have the same text, so their names also say which row it is. */
function nameButtons(form) {
  const row = form.closest("tr");
  if (!row) return;
  const header = [...row.querySelectorAll("th[scope=row]")].map((cell) => cell.textContent.trim()).join(" ");
  for (const button of form.querySelectorAll("button"))
    if (header && !button.textContent.includes(header)) button.setAttribute("aria-label", button.textContent + " " + header);
}
function enhance(scope, seen = new Map()) {
  for (const form of scope.querySelectorAll("form[data-addon-form]")) {
    const id = form.getAttribute("id");
    nameButtons(form);
    if (running.has(id)) wait(form);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (running.has(id)) return;
      running.add(id);
      wait(form);
      const sent = target(form);
      const answer = await send(form, id);
      running.delete(id);
      const failed = answer.outcome === "failed";
      // Another answer can have replaced the content, so find the form again. It can be for another record now.
      const now = document.getElementById(id);
      if (target(now) !== sent) {
        if (now) show(now.querySelector("output"), "done", "");
        if (failed) show(notice, "failed", answer.errors ? Object.values(answer.errors).join(" ") : answer.text);
        return;
      }
      // New content already marks what the add-on found wrong.
      const other = answer.errors || now === form ? mark(now, answer.errors ?? {}) : "";
      show(now.querySelector("output"), failed ? "failed" : "done", other || (failed ? answer.text : ""));
    });
  }
  for (const nav of scope.querySelectorAll("nav[data-part]")) {
    parts.add(nav.dataset.part);
    for (const button of nav.querySelectorAll("button")) {
      button.addEventListener("click", async () => {
        if (button.getAttribute("aria-disabled") === "true") return;
        show(notice, "pending", "Loading…");
        const search = new URLSearchParams(wanted);
        // A choice that still loads starts at its first page. The page number of this button is one of the rows before.
        if (choices(wanted) === choices(url.search)) search.set(nav.dataset.part, button.dataset.page);
        const problem = await draw("?" + search);
        if (problem === stale) return;
        const shown = same("nav", "aria-label", label(nav))?.querySelector("output").textContent ?? "";
        show(notice, problem ? "failed" : "done", problem?.text ?? shown);
      });
    }
  }
  for (const pager of scope.querySelectorAll("[data-pages]")) {
    const size = Number(pager.dataset.pages);
    const items = [...pager.querySelector("tbody, ul").children];
    const count = Math.ceil(items.length / size);
    const [previous, position, next] = pager.lastElementChild.children;
    let page = Number(seen.get(label(pager.lastElementChild)) ?? 0);
    const turnTo = (step) => {
      page = Math.min(Math.max(page + step, 0), count - 1);
      pager.dataset.page = page;
      items.forEach((item, index) => {
        item.hidden = Math.floor(index / size) !== page;
      });
      previous.setAttribute("aria-disabled", String(page === 0));
      next.setAttribute("aria-disabled", String(page === count - 1));
      position.textContent = "Page " + (page + 1) + " of " + count;
    };
    previous.addEventListener("click", () => turnTo(-1));
    next.addEventListener("click", () => turnTo(1));
    if (page) turnTo(0);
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
/** The buttons of the page and the live region stay in place when the content changes. */
const notice = output();
notice.setAttribute("data-notice", "");
/** The bar covers the lower edge of the page, so a control that gets the focus stops above it, however long the text is. */
new ResizeObserver(() => {
  document.documentElement.style.scrollPaddingBottom = notice.offsetHeight + "px";
}).observe(notice);
const tools = (linked ? [] : (pages[location.pathname] ?? [])).map(([name, path]) => {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = name;
  button.addEventListener("click", async () => {
    if (button.getAttribute("aria-disabled") === "true") return;
    button.setAttribute("aria-disabled", "true");
    show(notice, "pending", "Working…");
    const answer = await act(path, {});
    if (answer.outcome === "failed") show(notice, "failed", answer.text);
    button.removeAttribute("aria-disabled");
  });
  return button;
});
tools.push(notice);
const contents = () => [...root.childNodes].filter((node) => !tools.includes(node));
if (linked) {
  root.append(...tools);
  show(notice, "pending", "Loading…");
  draw(url.search).then((problem) => show(notice, problem ? "failed" : "done", problem?.text ?? ""));
} else {
  drawn = contents();
  root.append(...tools);
  enhance(root);
}
`;
}

/** The stylesheet for pages that use the blocks. Serve it as a style asset. */
export const pageStyle: string = `:root{color-scheme:light;font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:light-dark(#333,#e4e4e4)}
:root[data-clockify-theme="dark"]{color-scheme:dark;background:#1e2226}
body{margin:0;overflow-wrap:break-word}
main{padding:16px}
h1{margin:0 0 12px;font-size:18px;font-weight:500}
h2{margin:24px 0 8px;font-size:16px;font-weight:500}
h3{margin:16px 0 8px;font-size:14px;font-weight:500}
p{margin:0 0 8px}
button,input,select,textarea{font:inherit}
button{margin:8px 8px 0 0;padding:5px 15px;border:1px solid transparent;border-radius:2px;color:#fff;background:#0277bd;cursor:pointer}
button:hover{background:#01579b}
:focus-visible{outline:2px solid #0277bd;outline-offset:2px}
button:disabled,[aria-disabled="true"]{opacity:.6;cursor:default}
output{display:block;margin-top:8px}
output[data-outcome="failed"],[data-error]{color:light-dark(#c62828,#ef9a9a);font-weight:500}
[data-error]:empty{display:none}
output:empty{margin:0}
[data-notice]{position:sticky;bottom:0;background:light-dark(#fff,#1e2226)}
[data-notice]:not(:empty){padding:8px 0}
[data-options]{max-height:16em;overflow:auto}
form{margin:0 0 20px}
td form,li form{display:inline-block;margin:0}
[data-field],fieldset{margin:0 0 12px}
fieldset{min-width:0;padding:0;border:0}
label,legend{display:block;margin:0 0 4px;padding:0}
[type="checkbox"]+label,[type="radio"]+label{display:inline;margin-inline-start:6px}
input:not([type="checkbox"],[type="radio"]),select,textarea{box-sizing:border-box;width:100%;max-width:32em;padding:5px 8px;border:1px solid #767676;border-radius:2px;background:transparent;color:inherit}
:root [aria-invalid="true"]{border:2px solid light-dark(#c62828,#ef9a9a)}
::placeholder{color:light-dark(#666,#a0a0a0);opacity:1}
[role="region"]{overflow:auto;margin:0 0 12px}
table{border-collapse:collapse;width:100%}
caption{padding:0 0 4px;font-weight:500;text-align:start}
th,td{padding:4px 8px;border-bottom:1px solid light-dark(#ddd,#3a3f44);text-align:start;vertical-align:top;max-width:min(24em,60vw)}
td button{margin-top:0}
nav{display:flex;flex-wrap:wrap;align-items:center;gap:0 8px}
`;
