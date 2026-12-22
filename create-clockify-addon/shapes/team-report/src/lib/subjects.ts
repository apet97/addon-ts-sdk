/** What a line counts: a named project or user, one that the add-on could not name, or time without a project. */
export type Subject =
  | { readonly kind: "named"; readonly id: string; readonly name: string }
  | { readonly kind: "unnamed"; readonly id: string }
  | { readonly kind: "none" };

/** The subject with this ID. Without an ID the time has no project or no user. */
export function subjectOf(
  id: string | null,
  names: ReadonlyMap<string, string>,
): Subject {
  if (id === null) return { kind: "none" };
  const name = names.get(id);
  return name === undefined
    ? { kind: "unnamed", id }
    : { kind: "named", id, name };
}

/** The text that names a line, for ordering and display. */
export function label(line: Subject, none: string): string {
  switch (line.kind) {
    case "named":
      return line.name;
    case "unnamed":
      return line.id;
    case "none":
      return none;
  }
}

/** Orders lines by time, then by name. */
export function mostTimeFirst(
  a: { readonly subject: Subject; readonly seconds: number },
  b: { readonly subject: Subject; readonly seconds: number },
): number {
  return (
    b.seconds - a.seconds ||
    label(a.subject, "").localeCompare(label(b.subject, ""))
  );
}
