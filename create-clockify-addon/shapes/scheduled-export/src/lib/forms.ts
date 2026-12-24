import { dropdown, number, text } from "@apet97/clockify-addon-sdk/define";
import type { FeedDefinition } from "./feeds.js";

/** The field that names one export. */
export const feedFields = [
  text({ id: "feed", name: "Export ID", value: "", required: true }),
];

/** The same field as a choice by name, for the page. Two exports can have one name, so the start of the ID tells them apart. */
export const feedChoice = (saved: readonly FeedDefinition[]) => ({
  ...dropdown({
    id: "feed",
    name: "Export",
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

/** The fields of the form that makes an export. */
export const definitionFields = [
  text({ id: "name", name: "Name", value: "", required: true }),
  number({
    id: "days",
    name: "Days",
    value: 30,
    required: true,
    description:
      "The file holds this many full days, up to yesterday. Choose at least one day more than the time between two fetches: work that still runs at a fetch, such as a night shift, comes in the next file. The other tool must then replace the days that it already has.",
  }),
  text({ id: "timeZone", name: "Time zone", value: "UTC", required: true }),
];
