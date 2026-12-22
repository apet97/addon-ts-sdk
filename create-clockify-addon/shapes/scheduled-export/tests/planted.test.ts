import { test } from "node:test";
import { invariants } from "../workflow/invariants.js";
import { broke, planted } from "./planted.js";

// Each planted bug must break an invariant. A rule that no bug can break checks nothing.
const same = "the file has exactly the finished entries of its days";
const closed = "only the current address of an admin's export gives data";
for (const [bug, file, original, replacement, invariant] of [
  [
    "serves an export after its admin lost the role",
    "handlers/links.feed.ts",
    "!(await ownerHasAccess(",
    "false && !(await ownerHasAccess(",
    closed,
  ],
  [
    "reads the days in UTC",
    "lib/rows.ts",
    "addDays(today, -1), timeZone)",
    'addDays(today, -1), "UTC")',
    same,
  ],
  [
    "includes the day that is not over",
    "lib/rows.ts",
    "addDays(today, -1)",
    "today",
    same,
  ],
  [
    "gives a spreadsheet a text that it runs",
    "lib/rows.ts",
    "line.map(csvCell)",
    'line.map((cell) => `"${cell.replaceAll(\'"\', \'""\')}"`)',
    same,
  ],
  [
    "counts breaks",
    "lib/rows.ts",
    'types: ["REGULAR"],',
    'types: "all",',
    same,
  ],
] as const)
  test(`the invariants find an add-on that ${bug}`, async () => {
    broke(await planted(invariants, file, original, replacement), invariant);
  });
