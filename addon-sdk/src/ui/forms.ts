import type { ClockifyDropdownSetting, ClockifyTypedSetting } from "../clockify/clockify-settings";
import { httpResponse, json, type HandlerResult, type Result } from "../define/responses";
import type { ValueFor } from "../define/settings";
import { assertNever } from "../shared/assert-never";
import { brandClass } from "../shared/brand";

/** The maximum number of characters in a text value, after each \r\n becomes \n. */
export const MAX_TEXT_LENGTH = 100_000;

/** A settings field that a form can show. Make it with text, number, checkbox, link, dropdown or dropdownMultiple. */
export type FormField =
  | (ClockifyTypedSetting<"TXT", string> & {
      /** Show a text area that keeps line breaks. Only forms use this option. Clockify settings do not. */
      readonly multiline?: boolean;
    })
  | ClockifyTypedSetting<"LINK", string>
  | ClockifyTypedSetting<"NUMBER", number>
  | ClockifyTypedSetting<"CHECKBOX", boolean>
  | ClockifyDropdownSetting<"DROPDOWN_SINGLE", string>
  | ClockifyDropdownSetting<"DROPDOWN_MULTIPLE", string[]>;

/** The checked values of a form submission, keyed by field ID. */
export type FormValues<F extends FormField> = {
  -readonly [P in F as P["id"]]: ValueFor<P["type"]>;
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

function check(field: FormField, raw: unknown): readonly [ValueFor<FormField["type"]>] | string {
  if (field.readOnly) return [structuredClone(field.value)];
  const single: unknown = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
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
    case "NUMBER": {
      const value = typeof single === "string" && single.trim() ? Number(single) : single;
      return typeof value === "number" && Number.isFinite(value) ? [value] : "Enter a number.";
    }
    case "CHECKBOX": {
      if (single !== undefined && single !== false && single !== true && single !== "true")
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
      const values: unknown[] = raw === undefined ? [] : [raw].flat();
      if (
        !values.every((value) => typeof value === "string" && field.allowedValues.includes(value))
      )
        return "Select only the listed options.";
      if (field.required && !values.length) return "Select one or more options.";
      return [field.allowedValues.filter((value) => values.includes(value))];
    }
    default:
      return assertNever(field);
  }
}

/**
 * Check a form submission against its fields and return the typed values.
 * Each field accepts a value or a one-item array. Read-only fields keep their declared value.
 * Throws FormError with one message for each invalid field.
 */
export function parseForm<const F extends FormField>(
  fields: readonly F[],
  input: unknown,
): FormValues<F> {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new TypeError("Send the form fields as a JSON object.");
  const values: [string, unknown][] = [];
  const errors: [string, string][] = [];
  for (const field of fields) {
    const raw = Object.hasOwn(input, field.id)
      ? (input as Readonly<Record<string, unknown>>)[field.id]
      : undefined;
    const outcome = check(field, raw);
    if (typeof outcome === "string") errors.push([field.id, outcome]);
    else values.push([field.id, outcome[0]]);
  }
  if (errors.length) throw new FormError(Object.fromEntries(errors));
  return Object.fromEntries(values) as FormValues<F>;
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
    throw error;
  }
}
