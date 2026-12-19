import { dropdown, text } from "@apet97/clockify-addon-sdk/define";
import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { Symptom } from "./model.js";
import { MAX_DAYS } from "./model.js";
import type { Question } from "./read.js";

const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 7;

const SYMPTOMS = {
  "Anything unexpected": "any",
  "Wrong amounts": "wrong-amounts",
  "Missing entries": "missing-entries",
  "Rounding surprise": "rounding",
  "Time-zone surprise": "time-zone",
} as const satisfies Record<string, Symptom>;

export const questionFields = [
  dropdown({
    id: "symptom",
    name: "What looks wrong",
    value: "Anything unexpected",
    allowedValues: Object.keys(SYMPTOMS),
  }),
  text({
    id: "member",
    name: "Member's email",
    value: "",
    placeholder: "Leave empty for yourself",
  }),
  text({
    id: "from",
    name: "First day",
    value: "",
    placeholder: "YYYY-MM-DD, default a week ago",
  }),
  text({
    id: "to",
    name: "Last day",
    value: "",
    placeholder: `YYYY-MM-DD, default today, at most ${MAX_DAYS} days`,
  }),
];

/** Parse the form. Empty dates mean the last seven days up to today. */
export function parseQuestion(
  body: unknown,
  now: number,
): Question & { readonly symptom: Symptom } {
  const values = parseForm(questionFields, body ?? {});
  const symptom =
    (SYMPTOMS as Readonly<Partial<Record<string, Symptom>>>)[values.symptom] ??
    "any";
  const to = values.to.trim() || new Date(now).toISOString().slice(0, 10);
  const last = Date.parse(`${to}T00:00:00Z`);
  const from =
    values.from.trim() ||
    (Number.isFinite(last)
      ? new Date(last - (DEFAULT_DAYS - 1) * DAY_MS).toISOString().slice(0, 10)
      : to);
  return { symptom, member: values.member, from, to };
}

export { FormError };
