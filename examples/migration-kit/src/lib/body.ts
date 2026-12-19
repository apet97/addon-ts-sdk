/**
 * The action body as one value per field. The page's forms post each field as a one-item array, and API clients and
 * tests post plain values; both read the same.
 */
export function fields(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  return Object.fromEntries(
    Object.entries(body).map(([name, value]) => [
      name,
      Array.isArray(value) && value.length === 1 ? value[0] : value,
    ]),
  );
}
