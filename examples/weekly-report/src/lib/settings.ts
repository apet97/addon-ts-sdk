import {
  dropdown,
  link,
  number,
  text,
} from "@apet97/clockify-addon-sdk/define";
import type { FormValues } from "@apet97/clockify-addon-sdk/ui/blocks";
import { DAYS_OF_WEEK } from "@apet97/clockify115-sdk/requests";
import type { Weekday } from "./weeks.js";

/** The most projects that the settings can name. */
export const MAX_PROJECTS = 50;

/** The name of a day of the week, such as Monday. */
export const dayName = (day: Weekday) =>
  day.charAt(0) + day.slice(1).toLowerCase();

/** The day of the week with this name. The form allows only the names that dayName gives. */
export function dayNamed(name: string): Weekday {
  const day = DAYS_OF_WEEK.find((item) => dayName(item) === name);
  if (!day) throw new TypeError("The form sent an unknown day.");
  return day;
}

/** The fields of the settings form. */
export const settingsFields = [
  link({
    id: "destination",
    name: "Webhook URL",
    value: "",
    description:
      "The add-on sends each new report here once, as JSON signed with the secret. Use an https address on a public host. Leave it empty to keep the reports only on the page.",
  }),
  dropdown({
    id: "day",
    name: "Day",
    allowedValues: DAYS_OF_WEEK.map(dayName),
    value: "Monday",
    required: true,
    description:
      "The add-on builds the report of the last full week on this day.",
  }),
  number({
    id: "hour",
    name: "Hour",
    value: 9,
    required: true,
    description: "A whole hour from 0 to 23, in the time zone below.",
  }),
  text({
    id: "timeZone",
    name: "Time zone",
    value: "UTC",
    required: true,
    description:
      "An IANA time zone, such as Europe/Berlin. Each week starts and ends at midnight in this time zone.",
  }),
  {
    ...text({
      id: "projects",
      name: "Projects",
      value: "",
      description: `One project name or project ID on each line, at most ${MAX_PROJECTS}. Leave it empty to include all projects.`,
    }),
    multiline: true,
  },
];

/** The checked values of the settings form. */
export type SettingsValues = FormValues<(typeof settingsFields)[number]>;

/** The read-only field that shows the signing secret. */
export const secretField = text({
  id: "secret",
  name: "Signing secret",
  value: "",
  readOnly: true,
  copyable: true,
  description:
    "Check the x-weekly-report-signature header of each report with this secret: t=<unix seconds>,v1=<hex HMAC-SHA256 of '<t>.<body>'>.",
});
