import {
  dropdown,
  link,
  number,
  text,
  type WorkspaceData,
} from "@apet97/clockify-addon-sdk/define";
import { secret } from "@apet97/clockify-addon-sdk/ui/blocks";

/** The storage collections of the settings and of the limits, by project ID. Uninstall deletes them. */
export const SETTINGS = "settings";
export const LIMITS = "limits";
/** The key of the one value in SETTINGS. */
export const ALERTS = "alerts";
/** The key of what the last check saw, in SETTINGS too. */
export const CHECKED = "checked";
/** The name of the signing secret in `ctx.secrets`. */
export const SIGNING_SECRET = "signing";
export const MIN_SECRET_LENGTH = 32;

const MAX_PERCENT = 1000;
const MAX_THRESHOLDS = 10;

export interface Limit {
  readonly projectId: string;
  readonly hours: number;
  readonly savedAt: number;
}

/** Without a destination the add-on lists the alerts and sends none. */
export interface Config {
  readonly percents: readonly number[];
  readonly destination: string | null;
  readonly timeZone: string;
  readonly savedAt: number;
  /** How often an admin has saved the settings. */
  readonly saves: number;
}

/** When the last check ran, and the time of each project with a limit in each month that it read, in milliseconds. */
export interface Checked {
  readonly at: number;
  readonly used: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/** The saved settings, or undefined before an admin saves them. */
export const configOf = async (storage: WorkspaceData) =>
  (await storage.get<Config>(SETTINGS, ALERTS))?.value;

/** What the last check saw, or undefined before the first one. */
export const lastCheck = async (storage: WorkspaceData) =>
  (await storage.get<Checked>(SETTINGS, CHECKED))?.value;

/** Read "80, 100" as whole percentages in order, or undefined when it is not such a list. */
export function percentsOf(text: string): readonly number[] | undefined {
  const percents = text.split(",").map((part) => Number(part.trim()));
  return percents.length <= MAX_THRESHOLDS &&
    percents.every(
      (value) => Number.isInteger(value) && value >= 1 && value <= MAX_PERCENT,
    )
    ? [...new Set(percents)].sort((a, b) => a - b)
    : undefined;
}

/** The fields of the form for a limit, with the name of each project by its ID. */
export const limitFields = (names: ReadonlyMap<string, string>) => [
  {
    ...dropdown({
      id: "project",
      name: "Project",
      allowedValues: [...names.keys()],
      value: "",
      required: true,
    }),
    labels: Object.fromEntries(names),
  },
  number({
    id: "hours",
    name: "Hours for each month",
    value: 0,
    required: true,
    fractions: true,
    description: "0 removes the limit.",
  }),
];

/** The fields of the settings form. `signed` says whether a signing secret is saved. */
export const settingsFields = (signed: boolean) => [
  text({
    id: "percents",
    name: "Thresholds",
    value: "80, 100",
    required: true,
    description: "Percentages of the limit, separated by commas.",
  }),
  link({
    id: "destination",
    name: "Address",
    value: "",
    description:
      "Each alert goes to this https address once. Leave it empty to list the alerts only. A message that waits is sent again after you save.",
  }),
  secret({
    id: "secret",
    name: "Signing secret",
    set: signed,
    description: `At least ${MIN_SECRET_LENGTH} characters. The receiver checks each message with it.`,
  }),
  text({
    id: "timeZone",
    name: "Time zone",
    value: "UTC",
    required: true,
  }),
];
