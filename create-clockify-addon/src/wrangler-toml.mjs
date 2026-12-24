/**
 * What the creator reads and writes in wrangler.toml. A person edits this file too, so a line can be indented, a string
 * can have single quotes, and a comment can follow.
 */

/** The file of the deployed Worker, which wrangler reads by itself. */
export const liveConfig = "wrangler.toml";
/** The ID that stands in the file until the first deploy. */
export const placeholderD1 = "00000000-0000-0000-0000-000000000000";

const text = String.raw`("(?:[^"\\\n]|\\.)*"|'[^'\n]*')`;
const end = String.raw`[ \t]*(?:#.*)?$`;
const line = (name) =>
  String.raw`^[ \t]*(?:${name}|"${name}"|'${name}')[ \t]*=`;
const table = new RegExp(String.raw`^[ \t]*\[[ \t]*vars[ \t]*\]${end}`, "m");

/** The text of a TOML string, or undefined when it has an escape that JSON does not know. */
function unquoted(string) {
  if (string.startsWith("'")) return string.slice(1, -1);
  try {
    return JSON.parse(string);
  } catch {
    return undefined;
  }
}

/** The first text with this name in the file, such as the `name` of the Worker. */
export function tomlText(toml, name) {
  const found = new RegExp(
    line(name) + String.raw`[ \t]*` + text + end,
    "m",
  ).exec(toml);
  return found ? unquoted(found[1]) : undefined;
}

/** Whether a line of the file sets this name, in whatever table and with whatever value. */
export const setsName = (toml, name) => new RegExp(line(name), "m").test(toml);

/** Where the lines of the [vars] table begin and end. The variables of an environment are in a table of their own. */
function varsPlace(toml) {
  const head = table.exec(toml);
  if (!head) return undefined;
  const from = head.index + head[0].length;
  const next = toml.slice(from).search(/^[ \t]*\[/m);
  return { from, to: next < 0 ? toml.length : from + next };
}

/**
 * The text that [vars] gives a variable of the Worker, or undefined when it gives none. `unread(name)` gets a variable
 * that the file sets in another form, so that no caller takes it for missing.
 */
export function workerVar(toml, name, unread) {
  const place = varsPlace(toml);
  const lines = place ? toml.slice(place.from, place.to) : "";
  const value = tomlText(lines, name);
  if (value !== undefined) return value;
  const [top] = toml.split(/^[ \t]*\[/m);
  if (
    setsName(lines, name) ||
    (/^[ \t]*vars[ \t]*[=.]/m.test(top) && top.includes(name))
  )
    unread(name);
  return undefined;
}

/** The file with this variable in its one [vars] table, or without it when `value` is undefined. */
export function withWorkerVar(toml, name, value) {
  const added = `${name} = ${JSON.stringify(value)}`;
  const place = varsPlace(toml);
  if (value === undefined)
    return place
      ? toml.slice(0, place.from) +
          toml
            .slice(place.from, place.to)
            .replace(new RegExp(line(name) + ".*\\n?", "m"), "") +
          toml.slice(place.to)
      : toml;
  if (!place) return `${toml.trimEnd()}\n\n[vars]\n${added}\n`;
  const lines = toml.slice(place.from, place.to);
  const old = new RegExp(line(name) + ".*$", "m");
  return (
    toml.slice(0, place.from) +
    (old.test(lines) ? lines.replace(old, () => added) : `\n${added}${lines}`) +
    toml.slice(place.to)
  );
}

/** Each text with this name, in a line of its own or inside `{ … }`. */
const allTexts = (toml, name) =>
  [
    ...toml.matchAll(
      new RegExp(
        `(?<![\\w-])${name}["']?[ \\t]*=[ \\t]*("[^"\\n]*"|'[^'\\n]*')`,
        "g",
      ),
    ),
  ].map(([, quoted]) => quoted.slice(1, -1));

/** The host of each address in PUBLIC_BASE_URL and in the routes, also in those of an environment. */
function hostsIn(toml) {
  const lists = [...toml.matchAll(/^[ \t]*routes[ \t]*=[ \t]*\[([^\]]*)\]/gm)];
  const listed = lists.flatMap(([, list]) =>
    // A text of the list itself. One in `{ … }` has a name.
    [...list.matchAll(/(?:^|,)\s*(?:"([^"\n]*)"|'([^'\n]*)')(?!\s*=)/g)].map(
      ([, double, single]) => double ?? single,
    ),
  );
  return [
    workerVar(toml, "PUBLIC_BASE_URL", () => undefined) ?? "",
    ...allTexts(toml, "route"),
    ...allTexts(toml, "pattern"),
    ...listed,
  ]
    .map((address) =>
      address
        .toLowerCase()
        .replace(/^(?:https?:\/\/)?\**/, "")
        .replace(/[/:*].*$/, ""),
    )
    .filter(Boolean);
}

/** What the file of a test deployment has in common with that of the live Worker, in words. A deploy would change it. */
export function sharedWithLive(live, test) {
  const [ours, theirs] = [live, test].map((toml) =>
    toml.replace(/^[ \t]*#.*$/gm, ""),
  );
  const worker = tomlText(theirs, "name");
  const names = allTexts(ours, "database_name");
  const ids = ours.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) ?? [];
  // A deploy gives a route to the new Worker. The zone of a route is no address: both Workers can have hosts in it.
  const addresses = theirs
    .replace(/zone_name["']?[ \t]*=[ \t]*(?:"[^"\n]*"|'[^'\n]*')/g, "")
    .toLowerCase()
    .split(/[^\w.-]+/);
  return [
    allTexts(ours, "name").includes(worker) && `the Worker name ${worker}`,
    ...allTexts(theirs, "database_name")
      .filter((name) => names.includes(name))
      .map((name) => `the database_name ${name}`),
    ...new Set(
      ids
        .filter((id) => id !== placeholderD1 && theirs.includes(id))
        .map((id) => `the database ID ${id}`),
    ),
    ...new Set(
      hostsIn(ours)
        .filter((host) => addresses.includes(host))
        .map((host) => `the address ${host}`),
    ),
  ].filter(Boolean);
}

/** How to make the file of a test deployment. */
export const testConfigSteps = (file, live) =>
  `To make ${file}, copy ${liveConfig} and give the copy another name${
    /database_name/.test(live)
      ? `, another database_name and the database_id ${placeholderD1}`
      : ""
  }. Remove PUBLIC_BASE_URL, the routes and CLOCKIFY_PARENT_ORIGIN from it.`;
