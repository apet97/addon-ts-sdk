import { dropdown, number, text } from "@apet97/clockify-addon-sdk/define";
import type { FormValues } from "@apet97/clockify-addon-sdk/ui/blocks";
import { GROUPINGS, METRIC_NAMES, METRICS } from "./measure.js";

/** The field that names one feed. */
export const feedFields = [
  text({ id: "feed", name: "Feed ID", value: "", required: true }),
];

/** The metrics that Clockify's summary report gives for the whole feed, but not for a group. */
const totalOnly = METRIC_NAMES.filter(
  (name) => METRICS[name].summary.groupInstead !== null,
);

/** The fields of the form that defines a feed. */
export const definitionFields = [
  text({ id: "name", name: "Name", value: "", required: true }),
  text({
    id: "metrics",
    name: "Metrics",
    value: "duration, earned",
    required: true,
    description: `Separated by commas, from: ${METRIC_NAMES.join(", ")}. ${totalOnly.join(" and ")} have a number only in the total lines, because Clockify reports none per group.`,
  }),
  dropdown({
    id: "by",
    name: "Group by",
    allowedValues: GROUPINGS.map(
      (dimensions) => dimensions.join(",") || "none",
    ),
    value: "project",
    required: true,
  }),
  dropdown({
    id: "range",
    name: "Period",
    allowedValues: ["last", "fixed"],
    value: "last",
    required: true,
    description: "last: the last N days up to today. fixed: from and through.",
  }),
  number({ id: "days", name: "Days", value: 30, required: true }),
  text({ id: "from", name: "From", value: "", placeholder: "YYYY-MM-DD" }),
  text({
    id: "through",
    name: "Through",
    value: "",
    placeholder: "YYYY-MM-DD",
  }),
  text({ id: "timeZone", name: "Time zone", value: "UTC", required: true }),
  text({ id: "projects", name: "Only these project IDs", value: "" }),
  text({ id: "clients", name: "Only these client IDs", value: "" }),
  text({ id: "users", name: "Only these user IDs", value: "" }),
  dropdown({
    id: "format",
    name: "Default format",
    allowedValues: ["json", "csv"],
    value: "csv",
    required: true,
    description:
      "Add format=json or format=csv to the URL to choose per request.",
  }),
];

export type DefinitionValues = FormValues<(typeof definitionFields)[number]>;
