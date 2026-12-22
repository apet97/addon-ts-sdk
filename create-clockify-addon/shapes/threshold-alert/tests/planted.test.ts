import { test } from "node:test";
import { invariants as suite } from "../workflow/invariants.js";
import { broke, planted } from "./planted.js";

// Each planted bug must break an invariant. A rule that no bug can break checks nothing.
const once = "each threshold that is reached sends one message in a month";
const signed = "each message is signed and has its own ID";
const shown = "the page shows each limit as the admin set it";
for (const [bug, file, original, replacement, ...invariants] of [
  [
    "waits until a threshold is passed",
    "lib/usage.ts",
    "usedMs * 100 >= limitMs",
    "usedMs * 100 > limitMs",
    once,
  ],
  [
    "sends a message again after a lost answer",
    "generated/addon.ts",
    'lostAnswer: "leave"',
    'lostAnswer: "send-again"',
    once,
  ],
  [
    "sends the message at each check",
    "handlers/jobs.check.ts",
    "              period,\n",
    "              period: `${period} ${now}`,\n",
    once,
  ],
  [
    "drops a message that has to wait",
    "lib/alerts.ts",
    "[status, reason ?? null",
    '[status === "waiting" ? "refused" : status, reason ?? null',
    once,
  ],
  [
    "sends no message again after the address is saved",
    "handlers/jobs.check.ts",
    "attempt: config.saves",
    "attempt: 1",
    once,
  ],
  [
    "reads the month in UTC",
    "handlers/jobs.check.ts",
    "const { timeZone, percents, destination } = config;",
    'const { percents, destination } = config;\n  const timeZone = "UTC";',
    once,
  ],
  [
    "counts time of the month before",
    "lib/usage.ts",
    "timeEntriesIn(clockify, window, {",
    "timeEntriesIn(clockify, { ...window, start: new Date(Date.parse(window.start) - 864e5 * 9).toISOString() }, {",
    once,
  ],
  [
    "never looks at a month again when it has ended",
    "lib/usage.ts",
    "? [month] : [before, month]",
    "? [month] : [month]",
    once,
  ],
  [
    "forgets a month on the second day after its end",
    "lib/usage.ts",
    "const LATE_DAYS = 7;",
    "const LATE_DAYS = 1;",
    once,
  ],
  [
    "sends messages for an ended month when only the limit changes",
    "handlers/jobs.check.ts",
    "if (now >= end && !moreTime && !savedSince) continue;",
    "",
    once,
  ],
  [
    "ignores a limit that is set after the last check of a month",
    "handlers/jobs.check.ts",
    "!moreTime && !savedSince",
    "!moreTime",
    once,
  ],
  [
    "gives each project the time of all projects",
    "handlers/jobs.check.ts",
    "total.get(projectId) ?? 0",
    "[...total.values()].reduce((sum, time) => sum + time, 0)",
    once,
  ],
  [
    "sends the limit as the hours",
    "lib/alerts.ts",
    "hours: alert.usedMs / 3_600_000",
    "hours: alert.limitMs / 3_600_000",
    once,
  ],
  [
    "keeps a limit of 0 hours",
    "handlers/actions.limit.ts",
    "if (hours === 0)",
    "if (hours < 0)",
    once,
    shown,
  ],
  [
    "rounds a limit to whole hours",
    "handlers/actions.limit.ts",
    "    hours,\n    savedAt",
    "    hours: Math.round(hours),\n    savedAt",
    once,
    shown,
  ],
  [
    "sends a message without its signature",
    "lib/alerts.ts",
    '  sign: { header: "x-alert-signature", secret },\n',
    "",
    signed,
  ],
] as const)
  test(`the invariants find an add-on that ${bug}`, async () => {
    broke(await planted(suite, file, original, replacement), ...invariants);
  });
