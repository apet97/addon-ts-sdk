/**
 * What the creator reads and writes in wrangler.toml. A person edits this file too, so a line can be indented, a string
 * can have single quotes, and a comment can follow.
 */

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
