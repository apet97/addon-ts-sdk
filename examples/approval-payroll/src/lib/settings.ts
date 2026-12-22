import {
  checkbox,
  listAll,
  text,
  userNames,
  type TypedOutsideService,
} from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";
import { nameOf, type People } from "./people.js";

type Roster = readonly {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
}[];

/**
 * The people on the settings page: everyone who is active in the workspace, and everyone else who has a duty, so that a
 * save keeps each duty that the admin did not take away.
 */
export async function rosterOf(
  { users }: Pick<Context["settings"]["clockify"], "users">,
  config: People,
): Promise<Roster> {
  const [names, active] = await Promise.all([
    userNames({ users }),
    listAll(users.list, { status: "ACTIVE", "include-roles": false }),
  ]);
  const here = new Set(active.map(({ id }) => id));
  return [...new Set([...here, ...config.managers, ...config.payroll])].map(
    (id) => ({
      id,
      name: names.get(id) ?? nameOf(config, id),
      active: here.has(id),
    }),
  );
}

/** A checkbox per person for each duty, and the export address. */
export function settingsFields(roster: Roster) {
  return [
    ...roster.flatMap(({ id, name, active }) => {
      const person = active ? name : `${name} (not active)`;
      return [
        checkbox({
          id: `manager-${id}`,
          name: `${person}: manager`,
          value: false,
        }),
        checkbox({
          id: `payroll-${id}`,
          name: `${person}: payroll`,
          value: false,
        }),
      ];
    }),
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
export function fromForm(
  values: Readonly<Record<string, unknown>>,
  service: TypedOutsideService,
): People | { readonly error: string } {
  const destination = String(values.destination ?? "").trim();
  const problem = destination ? service.problem(destination) : undefined;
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
