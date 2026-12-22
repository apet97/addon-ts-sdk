import type { WorkspaceData } from "@apet97/clockify-addon-sdk/define";

/** The storage collections of the settings and of the limits, by project ID. Uninstall deletes them. */
export const SETTINGS = "settings";
export const LIMITS = "limits";
/** The key of the one value in SETTINGS. */
export const ALERTS = "alerts";
/** The key of what the last check saw, in SETTINGS too. */
export const CHECKED = "checked";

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
