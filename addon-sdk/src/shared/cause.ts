const MAX_CAUSE_DEPTH = 8;

/** The first error in the cause chain of `error`, itself included, that `match` accepts. */
export function findCause<T>(error: unknown, match: (value: unknown) => value is T): T | undefined {
  let next = error;
  for (let depth = 0; next && depth < MAX_CAUSE_DEPTH; depth++) {
    if (match(next)) return next;
    next = typeof next === "object" ? (next as { cause?: unknown }).cause : undefined;
  }
  return undefined;
}
