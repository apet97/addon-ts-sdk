import { test } from "node:test";
import { invariants } from "../workflow/invariants.js";
import { broke, planted } from "./planted.js";

// Each planted bug must break an invariant. A rule that no bug can break checks nothing.
const hours = "each line and the total are the hours that Clockify has";
for (const [bug, file, original, replacement, invariant] of [
  [
    "reads the days in UTC",
    "handlers/components.report.ts",
    "dayWindow(from, to, timeZone)",
    'dayWindow(from, to, "UTC")',
    hours,
  ],
  [
    "counts breaks",
    "lib/report.ts",
    'types: ["REGULAR"],',
    'types: "all",',
    hours,
  ],
  [
    "leaves out time without a project",
    "lib/report.ts",
    "    total += time;",
    "    if (!project) continue;\n    total += time;",
    hours,
  ],
  [
    "opens the page for everybody",
    "generated/addon.ts",
    'accessLevel: "ADMINS"',
    'accessLevel: "EVERYONE"',
    "a member does not see the team's hours",
  ],
] as const)
  test(`the invariants find an add-on that ${bug}`, async () => {
    broke(await planted(invariants, file, original, replacement), invariant);
  });
