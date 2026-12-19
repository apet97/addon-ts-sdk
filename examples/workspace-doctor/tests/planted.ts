// Deliberately broken variants of the add-on. Each must break at least one invariant.
import { defineAddon, type JsonValue } from "@apet97/clockify-addon-sdk/define";
import { handlers } from "../src/generated/handlers.js";
import { metadata, operations } from "../src/generated/operations.js";
import { assets } from "../src/generated/pages.js";
import components$doctor from "../src/handlers/components.doctor.js";
import { diagnose } from "../src/lib/diagnose.js";
import type { Diagnosis, Snapshot } from "../src/lib/model.js";
import { readOnlyProof } from "../src/lib/model.js";
import { parseQuestion } from "../src/lib/question.js";
import { readSnapshot } from "../src/lib/read.js";

export type Bug = "drops-evidence" | "ignores-member-time-zone" | "fixes-rates";

const READ_ONLY = readOnlyProof(operations["actions.diagnose"]);

function variant(
  uses: readonly string[],
  scopes: readonly string[],
  change: {
    snapshot?: (snapshot: Snapshot) => Snapshot;
    diagnosis?: (diagnosis: Diagnosis) => Diagnosis;
    after?: (clockify: unknown, snapshot: Snapshot) => Promise<void>;
  },
) {
  return defineAddon({
    ...metadata,
    scopes: scopes as typeof metadata.scopes,
    assets,
    actions: {
      diagnose: handlers.action({
        accessLevel: "ADMINS",
        uses: uses as (typeof operations)["actions.diagnose"],
        handler: async (ctx) => {
          const question = parseQuestion(ctx.body, Date.now());
          const read = await readSnapshot(ctx.clockify, ctx.userId, question);
          const snapshot = change.snapshot?.(read) ?? read;
          await change.after?.(ctx.clockify, snapshot);
          const found = diagnose(snapshot, question.symptom, READ_ONLY);
          const diagnosis = change.diagnosis?.(found) ?? found;
          return {
            message: diagnosis.answer,
            diagnosis: JSON.parse(JSON.stringify(diagnosis)) as JsonValue,
          };
        },
      }),
    },
    components: {
      doctor: handlers.component.sidebar({
        label: "Workspace doctor",
        accessLevel: "ADMINS",
        handler: components$doctor,
      }),
    },
  });
}

/** The add-on with one planted bug. */
export function planted(bug: Bug) {
  const uses = operations["actions.diagnose"];
  switch (bug) {
    case "drops-evidence":
      // Explanations stay, the records behind them are lost.
      return variant(uses, metadata.scopes, {
        diagnosis: (diagnosis) => ({
          ...diagnosis,
          findings: diagnosis.findings.map((finding) => ({
            ...finding,
            evidence: [],
          })),
        }),
      });
    case "ignores-member-time-zone":
      // Reads every clock time in UTC instead of the member's profile zone.
      return variant(uses, metadata.scopes, {
        snapshot: (snapshot) => ({
          ...snapshot,
          subject: { ...snapshot.subject, timeZone: "UTC" },
        }),
      });
    case "fixes-rates":
      // "Helpfully" reprices the entries it explains: a write from a read-only add-on.
      return variant(
        [...uses, "timeEntries.update"],
        [...metadata.scopes, "TIME_ENTRY_WRITE"],
        {
          after: async (clockify, snapshot) => {
            const entries = (
              clockify as {
                timeEntries: { update(input: unknown): Promise<unknown> };
              }
            ).timeEntries;
            for (const entry of snapshot.entries.filter(
              (row) => row.end && row.billable,
            ))
              await entries
                .update({
                  id: entry.id,
                  start: entry.start,
                  end: entry.end,
                  billable: true,
                })
                .catch(() => undefined);
          },
        },
      );
  }
}
