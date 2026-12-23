import { dropdown, number, text } from "@apet97/clockify-addon-sdk/define";
import {
  date,
  FormError,
  type FormValues,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { matchByName } from "@apet97/clockify115-sdk/resolve";
import { MAX_PERIOD_DAYS } from "./periods.js";

/** The words of the page for a period and for the unused hours. */
export const PERIOD_LABELS = {
  month: "Month",
  week: "Week",
  days: "A number of days",
};
export const ROLLOVER_LABELS = {
  none: "End with the period",
  carry: "Carry over to the next period",
};

/** The fields that choose one retainer. */
export const targetFields = [
  {
    ...dropdown({
      id: "target",
      name: "Retainer for",
      allowedValues: ["project", "client"],
      value: "project",
      required: true,
    }),
    labels: { project: "A project", client: "A client" },
  },
  text({
    id: "id",
    name: "Project or client",
    value: "",
    required: true,
    description:
      "Its name. When two have the same name, the ID at the end of its address in Clockify.",
  }),
];

/**
 * The project or client that an admin entered, by its name or its ID. An archived one counts when no active one has the
 * name.
 */
export function entered(
  records: readonly {
    readonly id: string;
    readonly name: string;
    readonly archived?: boolean;
  }[],
  value: string,
): { readonly id: string; readonly name: string } | undefined {
  const exact = records.find(({ id }) => id === value.trim());
  if (exact) return exact;
  for (const includeArchived of [false, true]) {
    const match = matchByName([...records], value, { includeArchived });
    if (match.kind === "one") return match.entity;
    if (match.kind === "many")
      throw new FormError({
        id: `${match.matches.length} have this name. Enter the ID at the end of its address in Clockify.`,
      });
  }
  return undefined;
}

/** The fields of the form that adds or changes a retainer. */
export const retainerFields = [
  ...targetFields,
  number({
    id: "hours",
    name: "Hours in each period",
    value: 40,
    required: true,
    fractions: true,
  }),
  {
    ...dropdown({
      id: "period",
      name: "Period",
      allowedValues: ["month", "week", "days"],
      value: "month",
      required: true,
    }),
    labels: PERIOD_LABELS,
  },
  number({
    id: "days",
    name: "Days in each period",
    value: 30,
    required: true,
    description: `Counts only when the period is a number of days. From 1 to ${MAX_PERIOD_DAYS}.`,
  }),
  date({ id: "startDay", name: "Start day", required: true }),
  text({
    id: "timeZone",
    name: "Time zone",
    value: "UTC",
    required: true,
    description: "An IANA time zone, such as Europe/Berlin.",
  }),
  {
    ...dropdown({
      id: "rollover",
      name: "Unused hours",
      allowedValues: ["none", "carry"],
      value: "none",
      required: true,
    }),
    labels: ROLLOVER_LABELS,
  },
  text({
    id: "amount",
    name: "Amount in each period",
    value: "",
    description: "Optional, for example 1000.00.",
  }),
  text({
    id: "currency",
    name: "Currency of the amount",
    value: "",
    placeholder: "USD",
  }),
];

/** The checked values of the retainer form. */
export type RetainerValues = FormValues<(typeof retainerFields)[number]>;
