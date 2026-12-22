import { EVERYDAY_RECORDS, EVERYDAY_STEPS } from "../src/testing/everyday";
import { EVERYDAY_FAULTS } from "../src/testing/everyday-faults";
import type { CheckInvariantsOptions } from "../src/testing";

/** For a test about one part of the harness: a run has the steps, records and faults of the test and no others. */
export const bareWorld: Pick<CheckInvariantsOptions, "defaults"> = {
  defaults: Object.fromEntries(
    [
      ...EVERYDAY_RECORDS,
      ...EVERYDAY_STEPS.map(({ name }) => name),
      ...EVERYDAY_FAULTS.map(({ name }) => name),
    ].map((name) => [name, { leaveOut: "this test looks at another part of the harness" }]),
  ),
};
