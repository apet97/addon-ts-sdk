import { test } from "node:test";
import { invariants } from "../workflow/invariants.js";
import { broke, planted } from "./planted.js";

// Each planted bug must break an invariant. A rule that no bug can break checks nothing.
const once = "each threshold that is reached sends one message in a month";
for (const [bug, file, original, replacement, invariant] of [
  [
    "waits until a threshold is passed",
    "lib/usage.ts",
    "usedMs * 100 >= limitMs",
    "usedMs * 100 > limitMs",
    once,
  ],
  [
    "sends a message again after a server error",
    "lib/signed-post.ts",
    "  await answer.body?.cancel();",
    '  if (answer.status >= 500) await service.fetch(url, { method: "POST", headers: { [idHeader]: id }, body });\n  await answer.body?.cancel();',
    once,
  ],
  [
    "sends the message at each check",
    "handlers/jobs.check.ts",
    "period: month.from.slice(0, 7),",
    "period: `${month.from.slice(0, 7)} ${now}`,",
    once,
  ],
  [
    "reads the month in UTC",
    "handlers/jobs.check.ts",
    "const { timeZone, percents, destination } = config;",
    'const { percents, destination } = config;\n    const timeZone = "UTC";',
    once,
  ],
  [
    "counts all time of the month before",
    "lib/usage.ts",
    "timeEntriesIn(clockify, window, {",
    "timeEntriesIn(clockify, { ...window, start: new Date(Date.parse(window.start) - 864e5 * 9).toISOString() }, {",
    once,
  ],
] as const)
  test(`the invariants find an add-on that ${bug}`, async () => {
    broke(await planted(invariants, file, original, replacement), invariant);
  });
