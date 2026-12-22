import {
  dayOff,
  type DaysOff,
  type WorkingPerson,
} from "@apet97/clockify-addon-sdk/define";

/** Why a person does not work on a day, in the words of the tab. Undefined for a day on which they work. */
export function reasonOff(
  day: string,
  person: WorkingPerson,
  daysOff: DaysOff,
): string | undefined {
  const off = dayOff(day, person, daysOff);
  if (off?.kind === "timeOff") return "Time off";
  if (off?.kind === "holiday") return `Holiday: ${off.name}`;
  return off && "Day without work";
}
