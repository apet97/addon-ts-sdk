/** The elements that have no end tag. */
const single = new Set(
  "area base br col embed hr img input link meta source track wbr".split(" "),
);
/** The elements whose content is text, also where it looks like a tag. */
const literal = new Set(["script", "style", "textarea", "title"]);
const entities = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const decode = (text) =>
  text.replace(
    /&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi,
    (all, decimal, hex, name) =>
      decimal || hex
        ? String.fromCodePoint(parseInt(decimal ?? hex, decimal ? 10 : 16))
        : (entities[name] ?? all),
  );

function attributesOf(text) {
  const attributes = {};
  for (const [, name, double, one, bare] of text.matchAll(
    /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
  ))
    attributes[name.toLowerCase()] ??= decode(double ?? one ?? bare ?? "");
  return attributes;
}

/** The tags and texts of a page in their order: `{ start, attributes }`, `{ end }` or `{ text }`. */
export function* partsOf(html) {
  const tags =
    /<!--[\s\S]*?-->|<![a-z][^>]*>|<(\/?)([a-z][\w:-]*)((?:[^>=]|=(?!\s*["'])|=\s*"[^"]*"|=\s*'[^']*')*)>/gi;
  let at = 0;
  for (let found = tags.exec(html); found; found = tags.exec(html)) {
    const [, end, tag, inside] = found;
    if (found.index > at) yield { text: decode(html.slice(at, found.index)) };
    at = tags.lastIndex;
    if (!tag) continue;
    const name = tag.toLowerCase();
    if (end) {
      yield { end: name };
      continue;
    }
    yield { start: name, attributes: attributesOf(inside) };
    if (!literal.has(name)) continue;
    const rest = new RegExp(`</${name}\\s*>`, "gi");
    rest.lastIndex = at;
    const close = rest.exec(html)?.index ?? html.length;
    // A text area leaves out the line break after its tag. The code of a script is no text of the page.
    if (name === "textarea" || name === "title")
      yield { text: decode(html.slice(at, close).replace(/^\r?\n/, "")) };
    at = close;
    tags.lastIndex = close;
  }
}

const trimmed = (text) => text.replace(/\s+/g, " ").trim();
/** The inputs from which the browser takes the line breaks. */
const oneLine = new Set("text search tel url email password".split(" "));

function kindOf(tag, type, several) {
  if (tag === "textarea") return "text";
  if (tag === "select") return several ? "choices" : "choice";
  return { radio: "choice", checkbox: "box" }[type] ?? type;
}

/**
 * The forms of a page as a person sees them. Each has its `id`, the `action` that it sends to (none when it chooses what
 * its own page shows), the text of its `button`, and its `fields` in their order:
 *
 * - `kind` is the type of an input, or `text`, `box` (yes or no), `choice` (one of `options`) or `choices` (any of them);
 * - `values` holds what the browser sends for it as long as nobody touches it, and `off` what it sends for no value;
 * - `label`, `hint` and `placeholder` are what the page says about it;
 * - `locked` tells that a person cannot change it, and then the page does not send it.
 */
export function formsOf(html) {
  const forms = [];
  const labels = new Map();
  const texts = new Map();
  const open = [];
  let form;
  /** The field of a control. Radio buttons and check boxes with one name are one field. */
  function control(tag, at, parent) {
    const { name } = at;
    const type = tag === "input" ? (at.type || "text").toLowerCase() : tag;
    if (!form || !name || name.endsWith(":clear")) return;
    if (["submit", "button", "reset", "image"].includes(type)) return;
    const ticks = type === "radio" || type === "checkbox";
    const known = form.fields.find((field) => field.name === name);
    const option = { value: at.value ?? "on", id: at.id };
    if (ticks && known?.options) {
      if (known.kind === "box") known.kind = "choices";
      known.options.push(option);
      if ("checked" in at) known.values.push(option.value);
      return;
    }
    const { min, max, step, placeholder = "", value: shown = "" } = at;
    const field = {
      name,
      kind: kindOf(tag, type, "multiple" in at),
      // The page's script sends false for the unticked box of checkbox(), which is the first element of its field.
      off:
        type === "checkbox" && "data-field" in parent.at && parent.first
          ? [false]
          : [],
      id: at.id,
      group: open.findLast(({ name }) => name === "fieldset"),
      wrapper: open.findLast(({ name }) => name === "label"),
      described: at["aria-describedby"],
      placeholder,
      label: at["aria-label"],
      values: ticks
        ? "checked" in at
          ? [option.value]
          : []
        : tag === "input"
          ? [oneLine.has(type) ? shown.replace(/[\r\n]/g, "") : shown]
          : [],
      ...(ticks && { options: [option] }),
      ...(tag === "select" && { options: [] }),
      min,
      max,
      step,
      locked: "disabled" in at || "readonly" in at,
    };
    form.fields.push(field);
    return field;
  }
  function close(element) {
    const { name, at, field } = element;
    const text = trimmed(element.text);
    if (at.id) texts.set(at.id, text);
    if (name === "label" && at.for) labels.set(at.for, text);
    if (name === "textarea" && field) field.values = [element.text];
    if (name === "legend") {
      const group = open.findLast(({ name }) => name === "fieldset");
      if (group) group.legend = text;
    }
    if (name === "option") {
      const select = open.findLast(({ name }) => name === "select")?.field;
      if (select && !("disabled" in at)) {
        const value = at.value ?? text;
        select.options.push({ value, label: text });
        if ("selected" in at) select.values.push(value);
      }
    }
    // A list that opens downwards shows its first option when none is selected.
    if (name === "select" && field?.kind === "choice" && !field.values.length)
      field.values = field.options.slice(0, 1).map(({ value }) => value);
    if (name === "button" && form && (at.type || "submit") === "submit")
      form.button ||= text;
    if (name === "form") form = undefined;
  }
  for (const { start, attributes: at, end, text } of partsOf(html)) {
    if (text !== undefined) {
      for (const element of open) element.text += text;
    } else if (end) {
      const index = open.findLastIndex(({ name }) => name === end);
      if (index >= 0) while (open.length > index) close(open.pop());
    } else {
      if (start === "option" && open.at(-1)?.name === "option")
        close(open.pop());
      const parent = open.at(-1) ?? { at: {}, first: false };
      const element = { name: start, at, text: "", first: true };
      if (start === "form") {
        const { id, action } = at;
        form = { id, action: action || undefined, button: "", fields: [] };
        forms.push(form);
      }
      if (["input", "select", "textarea"].includes(start))
        element.field = control(start, at, parent);
      parent.first = false;
      if (!single.has(start)) open.push(element);
    }
  }
  while (open.length) close(open.pop());
  const read = (ids) =>
    (ids ?? "")
      .split(" ")
      .map((id) => texts.get(id))
      .filter(Boolean)
      .join(" ");
  for (const { fields } of forms)
    for (const field of fields) {
      const { id, group, wrapper, described, options } = field;
      const several = field.kind === "choice" || field.kind === "choices";
      field.label = trimmed(
        field.label ??
          (several ? group?.legend : undefined) ??
          labels.get(id) ??
          wrapper?.text ??
          group?.legend ??
          "",
      );
      field.hint = read(described) || read(group?.at["aria-describedby"]);
      for (const option of options ?? [])
        option.label ??= labels.get(option.id) ?? option.value;
      for (const name of ["id", "group", "wrapper", "described"])
        delete field[name];
    }
  return forms;
}

/** Whether a form asks a person for something. One that does not is a button: it sends what the page put into it. */
export const asks = ({ fields }) =>
  fields.some(({ kind, locked }) => kind !== "hidden" && !locked);

/**
 * What the page sends for a form when a person entered `entered`, a map from the name of a field to its list of values.
 * A field without an entry keeps what the page shows. Returns the `path` and the `body` of the request, or for a form
 * without an action the `query` with which the page draws itself again.
 */
export function requestOf({ action, fields }, entered = new Map()) {
  const body = {};
  for (const { name, values, off, locked } of fields) {
    if (locked) continue;
    const entries = entered.get(name) ?? values;
    const sent = entries.length ? entries : off;
    if (sent.length) body[name] = sent;
  }
  if (action !== undefined) return { path: action, body };
  const query = fields.flatMap(({ name }) =>
    (body[name] ?? [""]).map((value) => [name, value || ""]),
  );
  return { query };
}

/** The words of a name such as sendMonthly. */
const spaced = (name) => name.replace(/([a-z])([A-Z])/g, "$1 $2");
const away =
  /\b(?:pause|stop|disable|skip|ignore|mute|hide|exclude|dry\b|cancel|remove|delete|clear|reset|discard|close|end\b|revoke|disconnect|undo|reject|archive)/i;
/**
 * Whether the name of a box or of a button says that it stops something or takes it away. Then it is no way to see the
 * add-on at work.
 */
export const takesAway = (name) => away.test(spaced(name));

const day = 86_400_000;
const iso = (at) => new Date(at).toISOString();
/** What a person writes for each kind of value. A pattern looks at what the page or the add-on says about the field. */
const formats = [
  [/\bYYYY-MM-DDTHH:MM|date and time/i, "datetime-local"],
  [/\bYYYY-MM-DD\b|\bdate\b|\bday\b/i, "date"],
  [/\bYYYY-MM\b|\bmonth\b/i, "month"],
  [/\bYYYY-Www\b|\bISO week\b/i, "week"],
  [/\bHH:MM\b|\btime of day\b|\bo'clock\b/i, "time"],
  [/e-?mail|\bmail address\b/i, "email"],
  [/\bhttps?\b|\bURLs?\b|\bweb address\b|\bwebhook\b/i, "url"],
  [/\btime ?zone\b|\bIANA\b/i, "zone"],
  [/\bcurrency\b|\bISO 4217\b/i, "currency"],
  [/\bcolou?r\b/i, "color"],
  [/\bJSON\b/i, "json"],
  [
    /\bnumbers?\b|\bhours\b|\bminutes\b|\bamount\b|\bpercent|%|\brate\b|\bprice\b|\bbudget\b|\blimit\b|\bthreshold|\bcount\b|\bhow many\b/i,
    "number",
  ],
];

function valuesOf(kind, { now, email, address }, { name = "", label = "" }) {
  const today = iso(now).slice(0, 10);
  const [from, until] = [
    /\b(?:from|start|since|begin)/i,
    /\b(?:to|until|end)\b/i,
  ];
  const about = `${spaced(name)} ${label}`;
  switch (kind) {
    case "date": {
      const before = iso(now - 7 * day).slice(0, 10);
      return from.test(about) ? [before, today] : [today, before];
    }
    case "month":
      return [
        today.slice(0, 7),
        iso(Date.parse(today.slice(0, 7) + "-01") - day).slice(0, 7),
      ];
    case "week": {
      // The week of a day is the week of its Thursday.
      const weekday = (new Date(now).getUTCDay() + 6) % 7;
      const thursday = new Date(now + (3 - weekday) * day);
      const first = Date.UTC(thursday.getUTCFullYear(), 0, 1);
      const week = Math.floor((thursday.getTime() - first) / (7 * day)) + 1;
      return [`${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`];
    }
    case "time":
      return until.test(about) ? ["17:00"] : ["09:00", "10:00"];
    case "datetime-local":
      return [iso(from.test(about) ? now - 7 * day : now).slice(0, 16)];
    case "email":
      return [email];
    case "url":
      return [address];
    case "zone":
      return ["UTC"];
    case "currency":
      return ["USD"];
    case "color":
      return ["#03A9F4"];
    case "json":
      return ["{}", "[]"];
    case "number":
      return ["1", "10"];
    default:
      return [];
  }
}

/**
 * The example that a text gives, such as Europe/Berlin in "An IANA time zone, such as Europe/Berlin." Without quotes it
 * has a digit, a capital or a sign in it: "such as the last month" gives none.
 */
const example =
  /\b(?:[Ff]or example|[Ss]uch as|[Ee]\.g\.|[Ee]xample:)[\s,:]*(?:"([^"]+)"|“([^”]+)”|(\S*[\dA-Z@/:_-]\S*))/;
/** Three dots, or a format such as YYYY-MM, are no value. */
const unfinished = /…|\.\.\.|Y{4}|\bHH\b/;

/** What a text about a field asks for: a record that it names, its own example and values of its format. */
function read(text, world, field) {
  if (!text) return [];
  const found = [];
  if (/\bIDs?\b/.test(text) || /(?:^|_)ids?$|Ids?$/.test(field.name))
    found.push(world.recordId(text) ?? world.recordId(field.name));
  const [, double, curly, word] = example.exec(text) ?? [];
  const shown = double ?? curly ?? word?.replace(/[.,;:)]+$/, "");
  if (shown && !unfinished.test(shown)) found.push(shown);
  if (/\bnames?\b/i.test(text)) found.push(world.recordName(text));
  for (const [pattern, kind] of formats)
    if (pattern.test(text)) found.push(...valuesOf(kind, world, field));
  return found;
}

const plainText = "example";

/** What a person writes into a column of a file, by the name of the column. The first pattern that fits counts. */
const cells = [
  [/e-?mail/i, ({ email }) => email],
  [/duration|task|tag|rate/i, () => ""],
  [/date|day/i, ({ now }) => iso(now - day).slice(0, 10)],
  [/billable/i, () => "true"],
  [/currency/i, () => "USD"],
  [/hour|quantity|amount|price|cost|number|^id$/i, () => "1"],
  [/note|description|comment/i, ({ text = plainText }) => text],
];

/** One row for a file whose columns a text names, such as "Columns: person, project, start, end." */
function sheet(text, world) {
  const [, list] = /\bcolumns\b[^:.]*:\s*([^.\n]+)/i.exec(text) ?? [];
  if (!list) return undefined;
  const names = list
    .split(/,|\band\b/)
    .map(trimmed)
    .filter(Boolean);
  const dated = names.some((name) => /date|day/i.test(name));
  const clock = (time) =>
    dated ? time : `${iso(world.now - day).slice(0, 10)}T${time}:00`;
  const row = names.map((name) => {
    if (/start|begin|from/i.test(name)) return clock("09:00");
    if (/end|stop|until/i.test(name)) return clock("10:00");
    const cell = cells.find(([pattern]) => pattern.test(name));
    return cell
      ? cell[1](world)
      : (world.recordName(name) ?? world.text ?? plainText);
  });
  const quoted = (cell) =>
    /[",\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  return (
    [names, row.map(quoted)].map((line) => line.join(",")).join("\n") + "\n"
  );
}

/** A number that the field takes: within min and max, and on a step that starts at min. */
function numbers({ min, max, step, values }, said) {
  const low = min === undefined || min === "" ? undefined : Number(min);
  const high = max === undefined || max === "" ? undefined : Number(max);
  const size = Number(step) > 0 ? Number(step) : 1;
  const on = (value) => {
    const base = low ?? 0;
    const near = base + Math.ceil((value - base) / size) * size;
    return low !== undefined && near < low
      ? low
      : high !== undefined && near > high
        ? base + Math.floor((high - base) / size) * size
        : near;
  };
  const named = (said?.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  return [
    // Zero is what a field shows as long as nobody entered a number.
    ...(said ? [] : values.filter((value) => Number(value))),
    ...[...named, 1, 10, 0].map((value) => String(on(value))),
  ];
}

/**
 * What a person could enter in a field, the likeliest first. Each answer is the list of values that the browser sends.
 * What the page shows comes first, then what its texts ask for. `said` is what the add-on answered about the field: its
 * answer comes before the texts, and what the page shows is then wrong.
 *
 * `world` has the time `now`, the `email` and the `address` to type, the `secret` for a password, `recordId(text)` for
 * the ID of a record that a text names, `recordName(text)` for its name, and `used(id)`, which tells whether time was
 * tracked on a record. `text` is what the person writes where no text asks for anything else.
 */
export function answersOf(field, world, said) {
  const { kind, name, label, hint, placeholder, values, options } = field;
  const shown = values.some(Boolean) ? [values] : [];
  const one = (texts) => texts.filter(Boolean).map((text) => [String(text)]);
  switch (kind) {
    case "hidden":
      return [values];
    case "box": {
      const ticked = [options[0].value];
      return shown.length || !takesAway(`${name} ${label}`)
        ? [ticked, []]
        : [[], ticked];
    }
    case "choice":
    case "choices": {
      const offered = options.map(({ value }) => value).filter(Boolean);
      const others = [
        ...offered.filter(world.used),
        ...offered.filter((value) => !world.used(value)),
      ].map((value) => [value]);
      return [
        ...(said ? [] : shown),
        ...others,
        ...(kind === "choices" ? [offered] : []),
      ];
    }
    case "number":
    case "range":
      return one(numbers(field, said));
    case "password":
      // A field for a secret can want an address that holds one, such as the address of a chat's webhook.
      return one([world.secret, world.address + world.secret]);
    case "text":
    case "search":
    case "tel":
    case "file":
      return [
        ...(said ? [] : shown),
        ...one([
          sheet(hint, world),
          ...read(said, world, field),
          ...read(placeholder, world, field),
          unfinished.test(placeholder) ? "" : placeholder,
          ...read(hint, world, field),
          ...read(label, world, field),
          ...(said ? numbers({ values: [] }, said) : []),
          world.text,
          plainText,
        ]),
        [""],
      ];
    default:
      // An input of another type takes only its own format.
      return [
        ...(said ? [] : shown),
        ...one(valuesOf(kind, world, field)),
        ...(shown.length ? shown : [[""]]),
      ];
  }
}
