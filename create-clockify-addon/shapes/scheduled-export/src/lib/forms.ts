import { number, text } from "@apet97/clockify-addon-sdk/define";

/** The field that names one export. */
export const feedFields = [
  text({ id: "feed", name: "Export ID", value: "", required: true }),
];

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
