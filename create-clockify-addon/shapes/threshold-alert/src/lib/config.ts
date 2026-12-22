import {
  dropdown,
  link,
  number,
  text,
} from "@apet97/clockify-addon-sdk/define";
import { secret } from "@apet97/clockify-addon-sdk/ui/blocks";

/**
 * The storage collections of the settings and of the limits. A save adds a value and replaces none, so a check compares
 * a month that has ended with the limit and the thresholds that it had. Uninstall deletes them.
 */
export const SETTINGS = "settings";
export const LIMITS = "limits";
/** The name of the signing secret in `ctx.secrets`. */
export const SIGNING_SECRET = "signing";
export const MIN_SECRET_LENGTH = 32;

const MAX_PERCENT = 1000;
const MAX_THRESHOLDS = 10;

export interface Settings {
  readonly savedAt: number;
  readonly percents: readonly number[];
  /** Without an address the add-on lists the alerts and sends none. */
  readonly destination: string | null;
  readonly timeZone: string;
}

export interface Limit {
  readonly savedAt: number;
  readonly projectId: string;
  /** 0 removes the limit. */
  readonly hours: number;
}

/** The limit of each project, in hours by project ID, after some saves. The last one of a project counts. */
export function limitsOf(saves: readonly Limit[]): Map<string, number> {
  const limits = new Map<string, number>();
  for (const { projectId, hours } of saves)
    if (hours) limits.set(projectId, hours);
    else limits.delete(projectId);
  return limits;
}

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
