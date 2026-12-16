export class AddonDefinitionError extends Error {
  override readonly name = "AddonDefinitionError";
}

export type Collection<T> = readonly T[] | Readonly<Record<string, T>>;

export function entries<T extends { readonly id?: string }>(
  items: Collection<T> | undefined,
): [string, T][] {
  if (!items) return [];
  return Array.isArray(items) ? items.map((item) => [item.id ?? "", item]) : Object.entries(items);
}

export function snapshot<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return Object.freeze(value.map(snapshot)) as T;
  return Object.freeze(
    Object.fromEntries(Object.entries(value).map(([k, v]) => [k, snapshot(v)])),
  ) as T;
}

export function slug(name: string): string {
  return name.toLowerCase().replaceAll("_", "-");
}
