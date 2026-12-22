import { describe, test } from "node:test";
import { invariants } from "../workflow/invariants.js";
import { broke, planted } from "./planted.js";

// Each planted bug must break an invariant. A rule that no bug can break checks nothing. An import waits most of its
// time, so the tests run side by side.
const said = "the preview says what is wrong with a row";
const once = "each row of a started import is in Clockify exactly once";
describe("planted bugs", { concurrency: true }, () => {
  for (const [bug, file, original, replacement] of [
    [
      "does not look in Clockify again at the start",
      "handlers/jobs.import.ts",
      "    await markExisting(ctx, ref);\n",
      "",
    ],
    [
      "sends a row again when its answer is lost",
      "handlers/jobs.import.ts",
      'if (outcome.status !== "refused") return outcome;',
      'if (outcome.status === "possibly-committed") return runWrite(() => ctx.clockify.timeEntries.createForUser(body));\n  if (outcome.status !== "refused") return outcome;',
    ],
    ["imports a repeated row", "lib/rows.ts", "  seen.set(key, row);\n", ""],
    [
      "reads the times in UTC",
      "lib/rows.ts",
      'const timeZone = user?.timeZone ?? "UTC";',
      'const timeZone = "UTC";',
    ],
  ] as const)
    test(`the invariants find an add-on that ${bug}`, async () => {
      broke(await planted(invariants, file, original, replacement), once, said);
    });
});
