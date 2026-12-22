import { test } from "node:test";
import { invariants } from "../workflow/invariants.js";
import { broke, planted } from "./planted.js";

// Each planted bug must break an invariant. A rule that no bug can break checks nothing.
const listed = "the page lists exactly the entries that break the rule";
const changed = "each chosen entry has a text, and nothing else changes";
for (const [bug, file, original, replacement, invariant] of [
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
    changed,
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
] as const)
  test(`the invariants find an add-on that ${bug}`, async () => {
    broke(await planted(invariants, file, original, replacement), invariant);
  });
