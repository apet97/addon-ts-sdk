/**
 * The page's forms send each field as an array of strings, as FormData gives it. Unwrap each one-value field, so a
 * handler reads the same body from the browser as from a JSON caller.
 */
export function formBody(input: unknown): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return {};
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => [
      key,
      Array.isArray(value) && value.length === 1 && typeof value[0] === "string"
        ? value[0]
        : value,
    ]),
  );
}
