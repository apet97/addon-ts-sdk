import { dropdown, number, text } from "@apet97/clockify-addon-sdk/define";
import type { FormValues } from "@apet97/clockify-addon-sdk/ui/blocks";
import { MAX_PERIOD_DAYS } from "./periods.js";

/** The fields that choose one retainer. */
export const targetFields = [
  dropdown({
    id: "target",
    name: "Retainer for",
    allowedValues: ["project", "client"],
    value: "project",
    required: true,
  }),
  text({
    id: "id",
    name: "Project or client ID",
    value: "",
    required: true,
    description:
      "The ID at the end of the project or client address in Clockify.",
  }),
];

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
  dropdown({
    id: "period",
    name: "Period",
    allowedValues: ["month", "week", "days"],
    value: "month",
    required: true,
  }),
  number({
    id: "days",
    name: "Days in each period",
    value: 30,
    required: true,
    description: `Counts only when the period is days. From 1 to ${MAX_PERIOD_DAYS}.`,
  }),
  text({
    id: "startDay",
    name: "Start day",
    value: "",
    placeholder: "YYYY-MM-DD",
    required: true,
  }),
  text({
    id: "timeZone",
    name: "Time zone",
    value: "UTC",
    required: true,
    description: "An IANA time zone, such as Europe/Berlin.",
  }),
  dropdown({
    id: "rollover",
    name: "Unused hours",
    allowedValues: ["none", "carry"],
    value: "none",
    required: true,
    description: "carry adds the hours that the previous period left unused.",
  }),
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
