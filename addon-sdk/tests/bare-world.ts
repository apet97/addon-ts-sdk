import { EVERYDAY_RECORDS, EVERYDAY_STEPS } from "../src/testing/everyday";
import { EVERYDAY_FAULTS } from "../src/testing/everyday-faults";
import { FIRST_REFUSED, SERVICE_FAULTS } from "../src/testing/messages";
import type { CheckInvariantsOptions, DefaultName } from "../src/testing";

const named = (items: readonly { readonly name: DefaultName }[]) => items.map(({ name }) => name);

/** For a test about one part of the harness: a run has the steps, records and faults of the test, and these defaults. */
export const worldWith = (
  ...names: readonly DefaultName[]
): Pick<CheckInvariantsOptions, "defaults"> => ({
  defaults: Object.fromEntries(
    [
      ...EVERYDAY_RECORDS,
      ...named([...EVERYDAY_STEPS, ...EVERYDAY_FAULTS, ...SERVICE_FAULTS, FIRST_REFUSED]),
    ]
      .filter((name) => !names.includes(name))
      .map((name) => [name, { leaveOut: "this test looks at another part of the harness" }]),
  ),
});

/** Without any default. */
export const bareWorld = worldWith();

/** Outside services that fail, and nothing else. */
export const failingWorld = worldWith(...named([...SERVICE_FAULTS, FIRST_REFUSED]));
