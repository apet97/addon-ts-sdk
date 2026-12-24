import type { WorkspaceData } from "@apet97/clockify-addon-sdk/define";
import { CONFIG, PEOPLE, SYSTEM } from "./periods.js";

/** Who may do what, and where confirmed periods go. Only an admin changes it, on the settings page. */
export interface People {
  readonly managers: readonly string[];
  readonly payroll: readonly string[];
  readonly destination: string;
  /**
   * The names of everyone who has or had a duty, by user ID, from the last save that found them. Everyone may open the
   * page, and not everyone may list the people of the workspace. Settings of an older version have no names.
   */
  readonly names?: Readonly<Record<string, string>>;
}

/** The name of a person with a duty, or of the add-on itself. An ID in its place would tell the reader nothing. */
export function nameOf({ names }: People, userId: string): string {
  if (userId === SYSTEM) return SYSTEM;
  return names?.[userId] ?? "Someone without a stored name";
}

const NOBODY: People = { managers: [], payroll: [], destination: "" };

export async function people(storage: WorkspaceData): Promise<People> {
  return (await storage.get<People>(CONFIG, PEOPLE))?.value ?? NOBODY;
}

export type Duty = "prepare" | "approve" | "confirm" | "retry";

/**
 * Why this person may not do this, or undefined when they may. Managers prepare and approve. Payroll officers
 * confirm and retry an export. The person who approved a period may not also confirm it.
 */
export function refusal(
  config: People,
  userId: string,
  duty: Duty,
  approvedBy?: string,
): string | undefined {
  switch (duty) {
    case "prepare":
    case "approve":
      return config.managers.includes(userId)
        ? undefined
        : "Only a manager named in the settings can do this.";
    case "confirm":
      if (!config.payroll.includes(userId))
        return "Only a payroll officer named in the settings can do this.";
      return userId === approvedBy
        ? "The person who approved a period cannot also confirm it."
        : undefined;
    case "retry":
      return config.payroll.includes(userId)
        ? undefined
        : "Only a payroll officer named in the settings can do this.";
  }
}
