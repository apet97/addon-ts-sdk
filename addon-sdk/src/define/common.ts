import { brandClass } from "../shared/brand";
import { parseVerifiedHttpUrl } from "../shared/loopback";

export class AddonDefinitionError extends Error {
  static {
    brandClass(this, "AddonDefinitionError");
  }

  override readonly name = "AddonDefinitionError";
}

/** What keeps the add-on from starting. The SDK writes the text, so a log shows it without redaction. */
export class AddonStartError extends AddonDefinitionError {
  static {
    brandClass(this, "AddonStartError");
  }
}

export type Collection<T> = readonly T[] | Readonly<Record<string, T>>;

export function entries<T extends { readonly id?: string }>(
  items: Collection<T> | undefined,
): [string, T][] {
  if (!items) return [];
  return Array.isArray(items) ? items.map((item) => [item.id ?? "", item]) : Object.entries(items);
}

export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [name: string]: JsonValue };

/**
 * `T` where JSON keeps it, and `never` for each part that JSON loses, such as a function, a Date or undefined. A type of
 * the project fits as `interface` too, which TypeScript never takes for a `JsonValue`.
 */
export type JsonOf<T> = T extends string | number | boolean | null
  ? T
  : T extends readonly (infer Item)[]
    ? readonly JsonOf<Item>[]
    : T extends (...given: never) => unknown
      ? never
      : T extends object
        ? { readonly [K in keyof T]: JsonOf<T[K]> }
        : never;

function plainObject(value: object) {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function snapshot<T>(value: T, seen = new WeakMap<object, object>()): T {
  if (value === null || typeof value !== "object") return value;
  if (!Array.isArray(value) && !plainObject(value)) return value;
  const previous = seen.get(value);
  if (previous) return previous as T;
  const copy = Array.isArray(value) ? new Array(value.length) : {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(copy, key, { value: snapshot(item, seen), enumerable: true });
  }
  return Object.freeze(copy) as T;
}

export function assertManifestJson(value: unknown, ancestors = new Set<object>()): void {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    Number.isFinite(value)
  )
    return;
  if (
    typeof value !== "object" ||
    ancestors.has(value) ||
    (!Array.isArray(value) && !plainObject(value))
  )
    throw new AddonDefinitionError(
      "Use only finite numbers, text, booleans, null, arrays and plain objects in manifest JSON. Remove cycles.",
    );
  ancestors.add(value);
  for (const field of Array.isArray(value) ? value : Object.values(value))
    assertManifestJson(field, ancestors);
  ancestors.delete(value);
}

export function requireParentOrigin(value: unknown): string {
  let origin: string | undefined;
  let reason = "";
  if (typeof value === "string" && !value.includes("*") && URL.canParse(value)) {
    try {
      origin = parseVerifiedHttpUrl(value).origin;
    } catch (error) {
      if (error instanceof Error) reason = " " + error.message;
    }
  }
  if (typeof origin === "string" && origin === value) return origin;
  throw new AddonDefinitionError(
    "Set parentOrigin or CLOCKIFY_PARENT_ORIGIN to https://app.clockify.me, or in a developer workspace to https://developer.clockify.me with DEVELOPER_MODE=true." +
      reason +
      (origin ? ` Did you mean ${origin}?` : ""),
  );
}

export function slug(name: string): string {
  return name.toLowerCase().replaceAll("_", "-");
}
