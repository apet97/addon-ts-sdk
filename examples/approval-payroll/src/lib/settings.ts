import { checkbox, text } from "@apet97/clockify-addon-sdk/define";
import { destinationProblem } from "./destination.js";
import type { People } from "./people.js";

/** The largest roster that the settings page lists. */
export const MAX_PEOPLE = 200;

/** A checkbox per person for each duty, and the export address. */
export function settingsFields(
  roster: readonly { readonly id: string; readonly name: string }[],
) {
  return [
    ...roster.slice(0, MAX_PEOPLE).flatMap(({ id, name }) => [
      checkbox({
        id: `manager-${id}`,
        name: `${name}: manager`,
        value: false,
      }),
      checkbox({
        id: `payroll-${id}`,
        name: `${name}: payroll`,
        value: false,
      }),
    ]),
    text({
      id: "destination",
      name: "Payroll system address",
      value: "",
      placeholder: "https://payroll.example.com/clockify/batches",
      description:
        "The add-on posts each confirmed week here as JSON, and reads a batch back with GET <address>/<batch ID>.",
    }),
  ];
}

export function settingsValues(config: People) {
  const ticked: Record<`manager-${string}` | `payroll-${string}`, boolean> = {};
  for (const id of config.managers) ticked[`manager-${id}`] = true;
  for (const id of config.payroll) ticked[`payroll-${id}`] = true;
  return { ...ticked, destination: config.destination };
}

/** The saved settings from a submitted form, or the error of the address field. */
export async function fromForm(
  values: Readonly<Record<string, unknown>>,
): Promise<People | { readonly error: string }> {
  const destination = String(values.destination ?? "").trim();
  const problem = destination
    ? await destinationProblem(destination)
    : undefined;
  if (problem) return { error: problem };
  const ticked = (prefix: string) =>
    Object.entries(values)
      .filter(([key, value]) => key.startsWith(prefix) && value === true)
      .map(([key]) => key.slice(prefix.length))
      .sort();
  return {
    managers: ticked("manager-"),
    payroll: ticked("payroll-"),
    destination,
  };
}
