const join = (items) => items.join(", ");
const unique = (items) => [...new Set(items)];

/** A check that fails on `failures`, warns on `warnings` and is skipped when the add-on has nothing of the kind. */
export function verdict(
  id,
  { failures = [], failed, warnings = [], warned, passed, none, unseen },
) {
  if (none) return { id, status: "skip", message: none };
  const open = [
    warnings.length ? `${warned} ${join(unique(warnings))}.` : undefined,
    unseen,
  ]
    .filter(Boolean)
    .join(" ");
  if (failures.length)
    return {
      id,
      status: "fail",
      message: `${failed} ${join(unique(failures))}.${open && " " + open}`,
    };
  return open
    ? { id, status: "warn", message: open }
    : { id, status: "pass", message: passed };
}
