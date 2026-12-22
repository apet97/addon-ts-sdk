import { test } from "node:test";
import { invariants as suite } from "../workflow/invariants.js";
import { broke, planted } from "./planted.js";

// Each planted bug must break an invariant. A rule that no bug can break checks nothing.
const once = "each threshold that is reached sends one message in a month";
const signed = "each message is signed and has its own ID";
const settled = "no message waits when the receiver works";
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
    "            period,\n",
    "            period: `${period} ${raisedAt}`,\n",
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
    "attempt: settings.length",
    "attempt: 1",
    settled,
  ],
  [
    "reads the month in UTC",
    "handlers/jobs.check.ts",
    "monthsAt(raisedAt, current.timeZone)",
    'monthsAt(raisedAt, "UTC")',
    once,
  ],
  [
    "counts the time of both months in the later one",
    "lib/usage.ts",
    "dayIn(entry.timeInterval.start, timeZone)",
    "months.at(-1)!.from",
    once,
  ],
  [
    "never looks at a month again when it has ended",
    "lib/usage.ts",
    "const LATE_MONTHS = 1;",
    "const LATE_MONTHS = 0;",
    once,
  ],
  [
    "compares a month that has ended with the limit of today",
    "handlers/jobs.check.ts",
    "limitsOf(limits.filter(inMonth))",
    "limitsOf(limits)",
    once,
  ],
  [
    "compares a month that has ended with the thresholds of today",
    "handlers/jobs.check.ts",
    "settings.filter(inMonth).at(-1)",
    "settings.at(-1)",
    once,
  ],
  [
    "ignores a limit that is set during the month",
    "handlers/jobs.check.ts",
    "const { from, end } of months",
    "const { from, start: end } of months",
    once,
  ],
  [
    "gives each project the time of all projects",
    "handlers/jobs.check.ts",
    "used.get(`${period} ${projectId}`) ?? 0",
    "[...used.values()].reduce((sum, time) => sum + time, 0)",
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
    "lib/config.ts",
    "if (hours) limits.set",
    "if (hours >= 0) limits.set",
    once,
    shown,
  ],
  [
    "rounds a limit to whole hours",
    "handlers/actions.limit.ts",
    "    hours,\n  } satisfies",
    "    hours: Math.round(hours),\n  } satisfies",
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
