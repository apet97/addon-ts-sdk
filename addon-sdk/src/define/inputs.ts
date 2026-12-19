import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { FormError } from "../ui/forms";
import { AddonDefinitionError } from "./common";
import { HttpError } from "./responses";

/**
 * The type of one declared query parameter or body field. `date` is a real calendar day written
 * `YYYY-MM-DD`; `string[]` takes repeated parameters or one comma-separated value. Add `?` to make a
 * field optional, such as `"date?"`.
 */
export type InputType = "string" | "date" | "number" | "integer" | "boolean" | "string[]";
/** Declared query parameters or body fields, keyed by name. A request that breaks one gets HTTP 400. */
export type InputDeclaration = Readonly<Record<string, InputType | `${InputType}?`>>;

type Base<T> = T extends `${infer B}?`
  ? Base<B>
  : T extends "number" | "integer"
    ? number
    : T extends "boolean"
      ? boolean
      : T extends "string[]"
        ? string[]
        : string;
type Optional<D> = { [K in keyof D]: D[K] extends `${string}?` ? K : never }[keyof D];

/** The checked values of an {@link InputDeclaration}. */
export type InputValues<D> = {
  readonly [K in Exclude<keyof D, Optional<D>>]: Base<D[K]>;
} & {
  readonly [K in Optional<D>]?: Base<D[K]>;
};

/** The `:name` segments of a route path, such as `{ jobId: string }` for `/api/sweeps/:jobId`. */
export type PathParams<P extends string> = string extends P
  ? Readonly<Record<string, string>>
  : P extends `${string}/:${infer Name}/${infer Rest}`
    ? { readonly [K in Name]: string } & PathParams<`/${Rest}`>
    : P extends `${string}/:${infer Name}`
      ? { readonly [K in Name]: string }
      : Record<never, never>;

const TYPES = new Set<string>(["string", "date", "number", "integer", "boolean", "string[]"]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Whether `value` is a real calendar day written YYYY-MM-DD. */
export function isDay(value: unknown): value is string {
  return (
    typeof value === "string" &&
    DAY.test(value) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  );
}

export function checkDeclaration(at: string, declaration: unknown) {
  if (declaration === undefined) return;
  if (declaration === null || typeof declaration !== "object" || Array.isArray(declaration))
    throw new AddonDefinitionError(`${at} must map each field name to a type.`);
  for (const [name, type] of Object.entries(declaration))
    if (typeof type !== "string" || !TYPES.has(type.replace(/\?$/, "")))
      throw new AddonDefinitionError(
        `${at}.${name} has type ${String(type)}. Use string, date, number, integer, boolean or string[], with ? for optional.`,
      );
}

function convert(type: string, raw: unknown): readonly [unknown] | string {
  switch (type) {
    case "string":
      return typeof raw === "string" && raw.trim() ? [raw] : "Enter a value.";
    case "date":
      return isDay(raw) ? [raw] : "Enter a date as YYYY-MM-DD.";
    case "number":
    case "integer": {
      const value = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
      if (typeof value !== "number" || !Number.isFinite(value)) return "Enter a number.";
      return type === "integer" && !Number.isInteger(value) ? "Enter a whole number." : [value];
    }
    case "boolean":
      if (raw === true || raw === "true" || raw === "1") return [true];
      if (raw === false || raw === "false" || raw === "0") return [false];
      return "Enter true or false.";
    default: {
      const items = (Array.isArray(raw) ? raw : [raw]).flatMap((item) =>
        typeof item === "string" ? item.split(",") : [item],
      );
      if (!items.every((item) => typeof item === "string")) return "Enter a list of text values.";
      const values = (items as string[]).map((item) => item.trim()).filter(Boolean);
      return values.length ? [values] : "Enter one or more values.";
    }
  }
}

function read(declaration: InputDeclaration, get: (name: string) => unknown): object {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [name, declared] of Object.entries(declaration)) {
    const optional = declared.endsWith("?");
    const type = optional ? declared.slice(0, -1) : declared;
    const raw = get(name);
    if (raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && !raw.length)) {
      if (!optional) errors[name] = "Enter a value.";
      continue;
    }
    if (type !== "string[]" && Array.isArray(raw) && raw.length > 1) {
      errors[name] = "Send one value.";
      continue;
    }
    const outcome = convert(type, Array.isArray(raw) && type !== "string[]" ? raw[0] : raw);
    if (typeof outcome === "string") errors[name] = outcome;
    else values[name] = outcome[0];
  }
  if (Object.keys(errors).length) throw new FormError(errors);
  return Object.freeze(values);
}

/** Check query parameters against a declaration. Throws FormError (HTTP 400) for a missing or malformed one. */
export function readQuery<const D extends InputDeclaration>(
  declaration: D,
  query: URLSearchParams | undefined,
): InputValues<D> {
  return read(declaration, (name) => {
    const values = query?.getAll(name) ?? [];
    return values.length > 1 ? values : values[0];
  }) as InputValues<D>;
}

/** Check a JSON or form body against a declaration. Throws FormError (HTTP 400) for a missing or malformed field. */
export function readBody<const D extends InputDeclaration>(
  declaration: D,
  body: unknown,
): InputValues<D> {
  if (body === null || typeof body !== "object" || Array.isArray(body))
    throw new FormError({ body: "Send the fields as a JSON object." });
  return read(declaration, (name) =>
    Object.hasOwn(body, name) ? (body as Record<string, unknown>)[name] : undefined,
  ) as InputValues<D>;
}

/** The first value of each query parameter. */
export function queryObject(query: URLSearchParams | undefined): Readonly<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const [name, value] of query ?? []) if (!Object.hasOwn(values, name)) values[name] = value;
  return Object.freeze(values);
}

/** A span of time: `start` inclusive, `end` exclusive, both ISO instants. */
export interface TimeWindow {
  readonly start: string;
  readonly end: string;
}

function nextDay(day: string) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/**
 * The instants that bound the calendar days `from` through `to` (both inclusive, YYYY-MM-DD) in a time
 * zone: from local midnight at the start of `from` to local midnight after `to`. A day is 23 or 25 hours
 * long across a daylight-saving change. Throws HttpError 400 for a day that is not in the calendar, `to`
 * before `from`, or an unknown time zone, so a handler can pass request values straight in.
 */
export function dayWindow(from: string, to: string = from, timeZone = "UTC"): TimeWindow {
  if (!isDay(from) || !isDay(to)) throw new HttpError(400, "Send dates as YYYY-MM-DD.");
  if (to < from) throw new HttpError(400, "The end date is before the start date.");
  try {
    return { start: startOfDayIn(from, timeZone), end: startOfDayIn(nextDay(to), timeZone) };
  } catch {
    throw new HttpError(400, `Unknown time zone ${timeZone}.`);
  }
}
