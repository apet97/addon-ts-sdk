/** The emulator's tables whose records have a name, and what a reader calls such a record. */
const NAMED = {
  users: "person",
  projects: "project",
  clients: "client",
  tasks: "task",
  tags: "tag",
  groups: "group",
} as const;

/** An ID as Clockify writes it: 24 hexadecimal digits. An email address can hold one, and it tells who somebody is. */
const ID = /\b[0-9a-f]{24}\b(?!@)/g;

/**
 * What a page says to a reader: no comment, no script, no style, no tag and no attribute, such as the value of an
 * option. The text of a field is left out too, because a person may have typed an ID there.
 */
export const said = (html: string) =>
  html
    .replace(/<!--[^]*?-->|<(script|style|template|textarea)\b[^]*?<\/\1\s*>/gi, " ")
    .replace(/<(?:"[^"]*"|'[^']*'|[^'">])*>/g, " ");

/**
 * The records of the workspace whose ID a page shows although they have a name, such as `project Site`. When two records
 * of one kind have the same name, the ID may tell them apart.
 */
export function shownIds(html: string, state: Readonly<Record<string, unknown>>): string[] {
  const ids = new Set(said(html).match(ID));
  return Object.entries(NAMED).flatMap(([table, kind]) => {
    const records = (state[table] ?? []) as readonly {
      readonly id: string;
      readonly name?: string | null;
    }[];
    return records
      .filter(({ id, name }) => name && ids.has(id))
      .filter((record) => !records.some((other) => other !== record && other.name === record.name))
      .map(({ name }) => `${kind} ${name}`);
  });
}

/** The reader of a page knows a person and a project by the name. Built into `checkInvariants`. */
export const INVARIANT_NAMES = "a page shows names, not IDs";
const NAMED_IN_MESSAGE = 3;

/** The first page that shows an ID where the workspace has a name, in words for the report. `opened`: the HTML by path. */
export function pageWithIds(
  opened: ReadonlyMap<string, string>,
  state: Readonly<Record<string, unknown>>,
): string | undefined {
  for (const [path, html] of opened) {
    const shown = shownIds(html, state);
    if (!shown.length) continue;
    const more = shown.length - NAMED_IN_MESSAGE;
    return (
      `The page ${path} shows the ID of ${shown.slice(0, NAMED_IN_MESSAGE).join(", ")}` +
      `${more > 0 ? ` and ${more} more` : ""}. Show the name, or give the reason for the ID in showsIds.`
    );
  }
  return undefined;
}

/** A reason for a path that is no page excuses nothing, and one without words tells the reader of the report nothing. */
export function checkShowsIds(
  reasons: Readonly<Record<string, string>>,
  pages: readonly string[],
): void {
  for (const [path, reason] of Object.entries(reasons)) {
    if (!pages.includes(path))
      throw new TypeError(
        `showsIds names ${path}, which is no page of the add-on. Its pages: ${pages.join(", ") || "none"}.`,
      );
    if (!reason.trim()) throw new TypeError(`showsIds needs a reason in words for ${path}.`);
  }
}
