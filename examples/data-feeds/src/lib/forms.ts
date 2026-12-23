import {
  dropdown,
  dropdownMultiple,
  number,
  text,
} from "@apet97/clockify-addon-sdk/define";
import { date, type FormValues } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { Choices } from "./choices.js";
import type { FeedDefinition } from "./feeds.js";
import {
  GROUPINGS,
  METRIC_NAMES,
  METRICS,
  type DimensionName,
  type MetricName,
} from "./measure.js";

/** The field that names one feed. */
export const feedFields = [
  text({ id: "feed", name: "Feed ID", value: "", required: true }),
];

/** The same field as a choice by name, for the page. Two feeds can have one name, so the start of the ID tells them apart. */
export const feedChoice = (saved: readonly FeedDefinition[]) => ({
  ...dropdown({
    id: "feed",
    name: "Feed",
    allowedValues: saved.map(({ id }) => id),
    value: "",
    required: true,
  }),
  labels: Object.fromEntries(
    saved.map(({ id, name }) => [
      id,
      saved.filter((one) => one.name === name).length > 1
        ? `${name} (ID ${id.slice(0, 8)}…)`
        : name,
    ]),
  ),
});

/** The words of the page for the values that a feed uses. */
export const METRIC_LABELS: Readonly<Record<MetricName, string>> = {
  entries: "Number of entries",
  duration: "Time",
  billableDuration: "Billable time",
  earned: "Billable amount",
  cost: "Cost",
  profit: "Profit",
};
const DIMENSION_LABELS: Readonly<Record<DimensionName, string>> = {
  project: "project",
  user: "person",
  client: "client",
};
export const groupLabel = (by: readonly DimensionName[]) =>
  by.map((name) => DIMENSION_LABELS[name]).join(" and ") || "one total";

/** The metrics that Clockify's summary report gives for the whole feed, but not for a group. */
const totalOnly = METRIC_NAMES.filter(
  (name) => METRICS[name].summary.groupInstead !== null,
);

/** A list of records by name. The form sends their IDs. Without a choice the feed has the data of all. */
const only = <const Id extends keyof Choices>(
  id: Id,
  name: string,
  records: Choices,
) => ({
  ...dropdownMultiple({
    id,
    name,
    allowedValues: [...records[id].keys()],
    value: [],
    ...(!records[id].size && { description: "The workspace has none." }),
  }),
  labels: Object.fromEntries(records[id]),
});

/** The fields of the form that defines a feed. */
export const definitionFields = (records: Choices) => [
  text({ id: "name", name: "Name", value: "", required: true }),
  {
    ...dropdownMultiple({
      id: "metrics",
      name: "Columns",
      allowedValues: [...METRIC_NAMES],
      value: ["duration", "earned"],
      required: true,
      description: `${totalOnly.map((name) => METRIC_LABELS[name]).join(" and ")} have a number only in the total lines, because Clockify reports none per group. Money is in hundredths: 20000 with the currency USD is 200.00 USD. Time is in seconds.`,
    }),
    labels: METRIC_LABELS,
  },
  {
    ...dropdown({
      id: "by",
      name: "Group by",
      allowedValues: GROUPINGS.map(
        (dimensions) => dimensions.join(",") || "none",
      ),
      value: "project",
      required: true,
    }),
    labels: Object.fromEntries(
      GROUPINGS.map((by) => [by.join(",") || "none", groupLabel(by)]),
    ),
  },
  {
    ...dropdown({
      id: "range",
      name: "Period",
      allowedValues: ["last", "fixed"],
      value: "last",
      required: true,
    }),
    labels: {
      last: "The last days, up to today",
      fixed: "From one day to another",
    },
  },
  number({
    id: "days",
    name: "Number of last days",
    value: 30,
    required: true,
    description: "Counts only for the last days.",
  }),
  date({
    id: "from",
    name: "From",
    description: "Counts only from one day to another.",
  }),
  date({
    id: "through",
    name: "Through",
    description: "Counts only from one day to another.",
  }),
  text({ id: "timeZone", name: "Time zone", value: "UTC", required: true }),
  only("projects", "Only these projects", records),
  only("clients", "Only these clients", records),
  only("users", "Only these people", records),
  {
    ...dropdown({
      id: "format",
      name: "Default format",
      allowedValues: ["json", "csv"],
      value: "csv",
      required: true,
      description:
        "Add format=json or format=csv to the URL to choose per request.",
    }),
    labels: { json: "JSON", csv: "CSV" },
  },
];

export type DefinitionValues = FormValues<
  ReturnType<typeof definitionFields>[number]
>;
