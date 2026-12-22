import type { ClockifyDropdownSetting, ClockifyTypedSetting } from "../clockify/clockify-settings";
import type { ClockifySetting } from "../clockify/generated/v1_6";
import {
  HttpError,
  httpResponse,
  json,
  type HandlerResult,
  type Result,
} from "../define/responses";
import type { ValueFor } from "../define/settings";
import { assertNever } from "../shared/assert-never";
import { isDay } from "../shared/day";
import { brandClass } from "../shared/brand";

/** The maximum number of characters in a text value, after each \r\n becomes \n. */
export const MAX_TEXT_LENGTH = 100_000;

/** A form field for a saved secret, such as a signing key. Make it with secret. */
export interface SecretField {
  readonly type: "SECRET";
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  /** Whether a secret is saved. The form shows this state and never the secret. */
  readonly set: boolean;
}

/** What a secret field asks for. keep: the field was empty. clear: the clear box was selected. */
export type SecretChange =
  | { readonly kind: "keep" }
  | { readonly kind: "replace"; readonly secret: string }
  | { readonly kind: "clear" };

/**
 * A form field for a saved secret. The form shows whether a secret is set, an empty password input and a box
 * that clears the secret. An empty submission keeps the saved secret.
 */
export function secret<const Id extends string>(
  options: Omit<SecretField, "type"> & { readonly id: Id },
): SecretField & { readonly id: Id } {
  return { type: "SECRET", ...options };
}

/** A form field for a calendar day. Make it with date. */
export interface DateField {
  readonly type: "DATE";
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  /** The default day, YYYY-MM-DD, or "" for none. */
  readonly value: string;
  readonly required?: boolean;
  readonly readOnly?: boolean;
}

/** A form field for a calendar day, YYYY-MM-DD. An empty field that is not required gives "". */
export function date<const Id extends string>(
  options: Omit<DateField, "type" | "value"> & { readonly id: Id; readonly value?: string },
): DateField & { readonly id: Id } {
  const value = options.value ?? "";
  if (value && !isDay(value))
    throw new TypeError(`Give the date field ${options.id} a day as YYYY-MM-DD, or "".`);
  return { type: "DATE", ...options, value };
}

/** A value that a form sends and does not show, such as the ID of the record that it changes. Make it with hidden. */
export interface HiddenField {
  readonly type: "HIDDEN";
  readonly id: string;
  readonly value: string;
}

/**
 * A value that a form sends and does not show, such as the ID of the record that a button in a table row changes.
 * A person can change it in the browser, so the action checks that the record exists and that this person may change it.
 */
export function hidden<const Id extends string>(options: {
  readonly id: Id;
  readonly value: string;
}): HiddenField & { readonly id: Id } {
  return { type: "HIDDEN", ...options };
}

/** What a form adds to a dropdown. Clockify settings do not have it. */
interface Labels {
  /** The text to show for each allowed value, such as a client's name for its ID. A value without one shows itself. */
  readonly labels?: Readonly<Record<string, string>>;
}

/**
 * A field that a form can show. Make it with text, number, checkbox, link, dropdown, dropdownMultiple, date, hidden or
 * secret.
 */
export type FormField =
  | SecretField
  | (ClockifyTypedSetting<"TXT", string> & {
      /** Show a text area that keeps line breaks. Only forms use this option. Clockify settings do not. */
      readonly multiline?: boolean;
    })
  | ClockifyTypedSetting<"LINK", string>
  | ClockifyTypedSetting<"NUMBER", number>
  | ClockifyTypedSetting<"CHECKBOX", boolean>
  | DateField
  | HiddenField
  | (ClockifyDropdownSetting<"DROPDOWN_SINGLE", string> & Labels)
  | (ClockifyDropdownSetting<"DROPDOWN_MULTIPLE", string[]> & Labels);

/** The checked values of a form submission, keyed by field ID. A secret field gives a SecretChange. */
export type FormValues<F extends FormField> = {
  -readonly [P in F as P["id"]]: P extends {
    readonly type: infer T extends ClockifySetting["type"];
  }
    ? ValueFor<T>
    : P extends SecretField
      ? SecretChange
      : string;
};

/** Throw from parseBody to reject fields. The action or link route answers HTTP 400 with { errors }. */
export class FormError extends Error {
  static {
    brandClass(this, "FormError");
  }

  override readonly name = "FormError";

  constructor(readonly errors: Readonly<Record<string, string>>) {
    super("Correct these form fields: " + Object.keys(errors).join(", ") + ".");
  }
}

function one(raw: unknown): unknown {
  return Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
}

function check(field: FormField, raw: unknown, clear: unknown): readonly [unknown] | string {
  if (field.type !== "SECRET" && field.type !== "HIDDEN" && field.readOnly)
    return [structuredClone(field.value)];
  const single = one(raw);
  switch (field.type) {
    case "TXT":
    case "LINK": {
      const raw = single ?? "";
      if (typeof raw !== "string" || (field.required && !raw.trim())) return "Enter a value.";
      const value = raw.replaceAll("\r\n", "\n");
      if (value.length > MAX_TEXT_LENGTH)
        return `Enter at most ${MAX_TEXT_LENGTH.toLocaleString("en-US")} characters.`;
      if (field.type === "LINK" && value && !/^https?:$/.test(URL.parse(value)?.protocol ?? ""))
        return "Enter a web address that starts with https:// or http://.";
      return [value];
    }
    case "DATE": {
      const value = single ?? "";
      if (isDay(value) || (value === "" && !field.required)) return [value];
      return "Enter a date as YYYY-MM-DD.";
    }
    case "HIDDEN":
      return typeof single === "string" && single.length <= MAX_TEXT_LENGTH
        ? [single]
        : `The form did not send ${field.id}. Open the page again.`;
    case "NUMBER": {
      const value = typeof single === "string" && single.trim() ? Number(single) : single;
      return typeof value === "number" && Number.isFinite(value) ? [value] : "Enter a number.";
    }
    case "CHECKBOX": {
      if (single !== undefined && single !== "" && typeof single !== "boolean" && single !== "true")
        return "Select or clear this box.";
      const value = single === true || single === "true";
      return field.required && !value ? "Select this box." : [value];
    }
    case "DROPDOWN_SINGLE": {
      const value = single ?? "";
      return typeof value === "string" &&
        (field.allowedValues.includes(value) || (!value && !field.required))
        ? [value]
        : "Select one option.";
    }
    case "DROPDOWN_MULTIPLE": {
      // The page script sends one empty value for a list without a selection in a form that filters the page.
      const values = (raw === undefined ? [] : [raw].flat()).filter(
        (value) => value !== "" || field.allowedValues.includes(""),
      );
      if (
        !values.every((value) => typeof value === "string" && field.allowedValues.includes(value))
      )
        return "Select only the listed options.";
      if (field.required && !values.length) return "Select one or more options.";
      return [field.allowedValues.filter((value) => values.includes(value))];
    }
    case "SECRET": {
      const value = single ?? "";
      const box = one(clear);
      const cleared = box === true || box === "true";
      if (typeof value !== "string") return "Enter a value.";
      if (value.length > MAX_TEXT_LENGTH)
        return `Enter at most ${MAX_TEXT_LENGTH.toLocaleString("en-US")} characters.`;
      if (cleared && value.trim()) return "Enter a new secret or clear the saved one, not both.";
      const change: SecretChange = cleared
        ? { kind: "clear" }
        : value.trim()
          ? { kind: "replace", secret: value }
          : { kind: "keep" };
      return [change];
    }
    default:
      return assertNever(field);
  }
}

/**
 * Check a form submission against its fields and return the typed values.
 * Each field accepts a value or a one-item array. Read-only fields keep their declared value.
 * A secret field reads its new secret from its ID and the clear box from `<ID>:clear`.
 * Throws FormError with one message for each invalid field.
 */
export function parseForm<const F extends FormField>(
  fields: readonly F[],
  input: unknown,
): FormValues<F> {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new TypeError("Send the form fields as a JSON object.");
  const read = (key: string): unknown =>
    Object.hasOwn(input, key) ? (input as Readonly<Record<string, unknown>>)[key] : undefined;
  const values: [string, unknown][] = [];
  const errors: [string, string][] = [];
  for (const field of fields) {
    const outcome = check(field, read(field.id), read(`${field.id}:clear`));
    if (typeof outcome === "string") errors.push([field.id, outcome]);
    else values.push([field.id, outcome[0]]);
  }
  if (errors.length) throw new FormError(Object.fromEntries(errors));
  return Object.fromEntries(values) as FormValues<F>;
}

/**
 * The values of a form without an action, which chooses what its page shows, from the page's `ctx.request.query`.
 * A field that the query does not name has its declared value, so the first opening of the page shows the defaults.
 * Throws FormError for an invalid value: the page then keeps what it shows and marks the field.
 */
export function parseQuery<const F extends FormField>(
  fields: readonly F[],
  query: URLSearchParams | undefined,
): FormValues<F> {
  const secret = fields.find(({ type }) => type === "SECRET");
  if (secret)
    throw new TypeError(`${secret.id} is a secret. Do not send it in the query of a page.`);
  const sent = fields.filter(({ id }) => query?.has(id));
  const input = Object.fromEntries(sent.map(({ id }) => [id, query?.getAll(id)]));
  return {
    ...Object.fromEntries(
      fields.map((field) => [field.id, "value" in field ? structuredClone(field.value) : ""]),
    ),
    ...parseForm(sent, input),
  } as FormValues<F>;
}

export function rejected(error: unknown): Result {
  return error instanceof FormError
    ? json({ errors: error.errors }, 400)
    : httpResponse({ status: 400 });
}

export async function checked(run: () => Result): Promise<HandlerResult> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof FormError) return rejected(error);
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    throw error;
  }
}
