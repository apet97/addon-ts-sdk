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
import { DEFAULT_MAX_BODY_BYTES } from "../adapters/body-limit";

/**
 * The maximum number of characters in a text value, after each \r\n becomes \n. A request body holds at most this
 * many bytes unless the runtime sets `maxBodyBytes`, so the form takes what the server takes.
 */
export const MAX_TEXT_LENGTH = DEFAULT_MAX_BODY_BYTES;
const tooLong = `Enter at most ${MAX_TEXT_LENGTH.toLocaleString("en-US")} characters.`;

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

/** A form field for a text file, such as a CSV file. Make it with file. */
export interface FileField {
  readonly type: "FILE";
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly required?: boolean;
  /** The files to offer, as in the accept attribute of HTML, such as `.csv,text/csv`. */
  readonly accept?: string;
}

/**
 * A form field for a text file. The page sends the text of the file, which must be UTF-8. No file gives "".
 * The whole form can have as many bytes as a request body: 1 MiB unless the runtime sets `maxBodyBytes`.
 */
export function file<const Id extends string>(
  options: Omit<FileField, "type"> & { readonly id: Id },
): FileField & { readonly id: Id } {
  return { type: "FILE", ...options };
}

/** What a form adds to a dropdown. Clockify settings do not have it. */
interface Labels {
  /** The text to show for each allowed value, such as a client's name for its ID. A value without one shows itself. */
  readonly labels?: Readonly<Record<string, string | undefined>>;
}

/**
 * A field that a form can show. Make it with text, number, checkbox, link, dropdown, dropdownMultiple, date, file,
 * hidden or secret.
 */
export type FormField =
  | SecretField
  | (ClockifyTypedSetting<"TXT", string> & {
      /** Show a text area that keeps line breaks. Only forms use this option. Clockify settings do not. */
      readonly multiline?: boolean;
    })
  | ClockifyTypedSetting<"LINK", string>
  | (ClockifyTypedSetting<"NUMBER", number> & {
      /** Take fractions such as 7.5. Without it the field takes whole numbers only. */
      readonly fractions?: boolean;
    })
  | ClockifyTypedSetting<"CHECKBOX", boolean>
  | DateField
  | FileField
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
  if ("readOnly" in field && field.readOnly) return [structuredClone(field.value)];
  const single = one(raw);
  switch (field.type) {
    case "TXT":
    case "LINK": {
      const raw = single ?? "";
      if (typeof raw !== "string" || (field.required && !raw.trim())) return "Enter a value.";
      const value = raw.replaceAll("\r\n", "\n");
      if (value.length > MAX_TEXT_LENGTH) return tooLong;
      if (field.type === "LINK" && value && !/^https?:$/.test(URL.parse(value)?.protocol ?? ""))
        return "Enter a web address that starts with https:// or http://.";
      return [value];
    }
    case "DATE": {
      const value = single ?? "";
      if (isDay(value) || (value === "" && !field.required)) return [value];
      return "Enter a date as YYYY-MM-DD.";
    }
    case "FILE": {
      const value = single ?? "";
      if (typeof value !== "string" || (field.required && !value.trim()))
        return "Choose a file that has text.";
      return value.length > MAX_TEXT_LENGTH ? tooLong : [value.replaceAll("\r\n", "\n")];
    }
    case "HIDDEN":
      return typeof single === "string" && single.length <= MAX_TEXT_LENGTH
        ? [single]
        : `The form did not send ${field.id}. Open the page again.`;
    case "NUMBER": {
      const value = typeof single === "string" && single.trim() ? Number(single) : single;
      if (typeof value !== "number" || !Number.isFinite(value)) return "Enter a number.";
      return field.fractions || Number.isInteger(value) ? [value] : "Enter a whole number.";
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
      if (value.length > MAX_TEXT_LENGTH) return tooLong;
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
 * Throws FormError with one message for each invalid field, and for an input that is not an object, such as the
 * body of a request that holds no JSON.
 */
export function parseForm<const F extends FormField>(
  fields: readonly F[],
  input: unknown,
): FormValues<F> {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new FormError({ body: "Send the form fields as a JSON object." });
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
  const unsafe = fields.find(({ type }) => type === "SECRET" || type === "FILE");
  if (unsafe)
    throw new TypeError(
      `${unsafe.id} is a ${unsafe.type.toLowerCase()} field. Do not send it in the query of a page.`,
    );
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

/** The answer of a handler, with its own refusals as JSON. Without `asJson`, an HttpError is for the caller. */
export async function checked(run: () => Result, asJson = true): Promise<HandlerResult> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof FormError) return rejected(error);
    if (asJson && error instanceof HttpError) return json({ error: error.message }, error.status);
    throw error;
  }
}
