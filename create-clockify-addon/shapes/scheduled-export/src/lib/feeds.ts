import type { WorkspaceData } from "@apet97/clockify-addon-sdk/define";
import { stored } from "./stored.js";

/** The storage collection of the exports, by export ID. Uninstall deletes it. */
export const FEEDS = "feeds";
export const MAX_FEEDS = 100;
export const MAX_DAYS = 366;

/** What an admin defined. The export serves it with that admin's access, checked at every fetch. */
export interface FeedDefinition {
  readonly id: string;
  readonly name: string;
  /** The Clockify user ID of the admin who made the export. */
  readonly owner: string;
  readonly createdAt: number;
  /** How many full days the file holds. The last one is yesterday. */
  readonly days: number;
  readonly timeZone: string;
}

export const feeds = (storage: WorkspaceData) =>
  stored<FeedDefinition>(storage, FEEDS);
