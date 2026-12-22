import { test } from "node:test";
import { invariants } from "../workflow/invariants.js";
import { broke, planted } from "./planted.js";

// Each planted bug must break an invariant. A rule that no bug can break checks nothing.
const listed = "the page lists exactly the entries that break the rule";
const changed = "each chosen entry has a text, and nothing else changes";
const outcome = "the page gives the outcome of each entry of the last fix";
const kept = "an update keeps the fields that it does not name";
for (const [bug, file, original, replacement, ...expected] of [
  [
    "changes an entry that a person described since the preview",
    "handlers/jobs.fix.ts",
    "return entry && wrong(entry) ? entry : undefined;",
    "return entry;",
    changed,
  ],
  [
    "drops the other fields of an entry",
    "handlers/jobs.fix.ts",
    "timeEntryUpdate.body(entry, change(text))",
    "{ start: entry.timeInterval.start, end: entry.timeInterval.end ?? undefined, ...change(text) }",
    kept,
  ],
  [
    "skips the last entry",
    "handlers/jobs.fix.ts",
    "Object.entries(outcomes))",
    "Object.entries(outcomes).slice(0, -1))",
    changed,
  ],
  [
    "lists entries that are right",
    "handlers/components.fix.ts",
    "if (wrong(entry))",
    "if (entry.id)",
    listed,
  ],
  [
    "opens with every entry chosen",
    "handlers/components.fix.ts",
    "value: [],",
    "value: shown,",
    listed,
  ],
  [
    "calls each entry fixed",
    "handlers/jobs.fix.ts",
    'return deleted ? "deleted" : "already right";',
    'return "fixed";',
    outcome,
  ],
  [
    "stops at an entry that Clockify does not give",
    "handlers/jobs.fix.ts",
    "if (!classifyClockifyError(error)) throw error;",
    "throw error;",
    outcome,
    changed,
  ],
  [
    "never goes on with a fix that stopped",
    "handlers/jobs.resume.ts",
    "if (!run) return",
    "if (run) return",
    outcome,
    changed,
  ],
  [
    "does not say that a fix stopped",
    "handlers/components.fix.ts",
    '", which stopped. ',
    '". ',
    "the run completes",
  ],
] as const)
  test(`the invariants find an add-on that ${bug}`, async () => {
    broke(await planted(invariants, file, original, replacement), ...expected);
  });
