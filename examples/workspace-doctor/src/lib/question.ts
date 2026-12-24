import { dropdown, text } from "@apet97/clockify-addon-sdk/define";
import { date, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { Symptom } from "./model.js";
import { MAX_DAYS } from "./model.js";
import type { Question } from "./read.js";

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
  date({
    id: "from",
    name: "First day",
    description: "Leave it empty for the seven days up to the last day.",
  }),
  date({
    id: "to",
    name: "Last day",
    description: `Leave it empty for today. The doctor reads at most ${MAX_DAYS} days.`,
  }),
];

/** Parse the form. Empty dates stay empty: which day is today depends on the time zone of the member. */
export function parseQuestion(
  body: unknown,
): Question & { readonly symptom: Symptom } {
  const values = parseForm(questionFields, body ?? {});
  const symptom =
    (SYMPTOMS as Readonly<Partial<Record<string, Symptom>>>)[values.symptom] ??
    "any";
  const { member, from, to } = values;
  return { symptom, member, from, to };
}
