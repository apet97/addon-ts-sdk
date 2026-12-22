// The specs and handlers of the recipes about records and people. scripts/agent-docs.mjs type-checks and prints
// them, and addon-sdk/tests/recipes.test.ts runs them against the emulator.

/** The spec fields of each recipe, without the ones that every recipe shares. */
export const recordSpecs = {
  webhook: {
    webhooks: {
      entries: {
        events: [
          "NEW_TIME_ENTRY",
          "TIMER_STOPPED",
          "TIME_ENTRY_UPDATED",
          "TIME_ENTRY_SPLIT",
          "TIME_ENTRY_DELETED",
          "TIME_ENTRY_RESTORED",
        ],
        uses: ["timeEntries.get", "timeEntries.listForUser"],
      },
    },
    migrations: [
      {
        version: 1,
        statements: [
          "CREATE TABLE seen_entries (workspace_id TEXT NOT NULL, entry_id TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT, PRIMARY KEY (workspace_id, entry_id))",
        ],
      },
    ],
  },
  sync: {
    jobs: {
      sync: {
        every: "hour",
        uses: [
          "timeEntries.listForUser",
          "timeEntries.get",
          "timeEntries.createForUser",
          "timeEntries.update",
          "timeEntries.delete",
        ],
      },
    },
    migrations: [
      {
        version: 1,
        statements: [
          "CREATE TABLE imported_pieces (workspace_id TEXT NOT NULL, piece_key TEXT NOT NULL, piece_day TEXT NOT NULL, entry_id TEXT NOT NULL, written TEXT NOT NULL, PRIMARY KEY (workspace_id, piece_key))",
        ],
      },
    ],
  },
  link: {
    links: {
      decide: { title: "Decision", submit: true },
    },
    components: {
      clients: {
        type: "sidebar",
        accessLevel: "ADMINS",
        actions: { renew: { body: { client: "string" } } },
      },
    },
  },
  managers: {
    webhooks: {
      timers: {
        events: ["NEW_TIMER_STARTED"],
        uses: ["timeEntries.get", "users.list", "users.findUserTeamManagers"],
      },
    },
    minimalSubscriptionPlan: "STANDARD",
  },
};

/** Written handlers, by recipe and file. Each replaces the generated stub. */
export const recordHandlers = {
  webhook: {
    "src/handlers/webhooks.entries.ts": `import { deliveredEntries } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { WebhookHandler } from "../generated/handlers.js";

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  if (!ctx.db) throw new Error("The add-on needs its SQL store.");
  // Each entry as Clockify has it now. For a split it is both parts, although the event names one.
  for (const { id, entry } of await deliveredEntries(ctx.clockify, ctx)) {
    const start = entry?.timeInterval.start;
    await ctx.db.run(
      start
        ? sql(
            "INSERT INTO seen_entries (workspace_id, entry_id, start_at, end_at) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, entry_id) DO UPDATE SET start_at = excluded.start_at, end_at = excluded.end_at",
            [ctx.workspaceId, id, start, entry.timeInterval.end ?? null],
          )
        : sql(
            "DELETE FROM seen_entries WHERE workspace_id = ? AND entry_id = ?",
            [ctx.workspaceId, id],
          ),
    );
  }
};
export default handler;
`,
  },
  sync: {
    "src/handlers/jobs.sync.ts": `import {
  currentRecord,
  dayWindow,
  planImport,
  timeEntriesIn,
  writeOnce,
} from "@apet97/clockify-addon-sdk/define";
import { sql, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { JobHandler } from "../generated/handlers.js";

/** One occurrence in the calendar, with instants in UTC. */
interface Occurrence {
  /** The event's own ID in the calendar. All occurrences of a series share it. */
  uid: string;
  /** The start that the series gave this occurrence. It stays when a person moves the occurrence. */
  originalStart: string;
  title: string;
  start: string;
  end: string;
}
interface Calendar {
  userId: string;
  timeZone: string;
  occurrences: Occurrence[];
}
interface Entry {
  start: string;
  end: string;
  description: string;
}

const DAY_MS = 86_400_000;
const DAYS_AHEAD = 13;
const fingerprint = ({ start, end, description }: Entry) =>
  JSON.stringify([Date.parse(start), Date.parse(end), description]);

/** One piece for each local day of an occurrence, cut at the local midnights. */
function pieces(event: Occurrence, timeZone: string) {
  const found = [];
  for (let from = event.start; Date.parse(from) < Date.parse(event.end); ) {
    const day = dayIn(Date.parse(from), timeZone);
    const midnight = dayWindow(day, day, timeZone).end;
    const end =
      Date.parse(midnight) < Date.parse(event.end) ? midnight : event.end;
    found.push({
      key: JSON.stringify([event.uid, event.originalStart, day]),
      day,
      entry: { start: from, end, description: event.title },
    });
    from = end;
  }
  return found;
}

const handler: JobHandler<"jobs.sync"> = async (ctx) => {
  // Read your source here, completely or not at all: a failed read must throw. An incomplete one removes entries.
  const calendar = (await ctx.storage.get<Calendar>("source", "calendar"))
    ?.value;
  if (!calendar) return { status: "no calendar" };
  const { userId, timeZone } = calendar;
  const from = dayIn(ctx.now(), timeZone);
  const to = dayIn(ctx.now() + DAYS_AHEAD * DAY_MS, timeZone);

  const current = new Map<string, Entry>();
  const window = dayWindow(from, to, timeZone);
  for await (const entry of timeEntriesIn(ctx.clockify, window, { userId, types: "all" })) {
    const { start, end } = entry.timeInterval;
    if (start && end)
      current.set(entry.id, {
        start,
        end,
        description: entry.description ?? "",
      });
  }
  const [rows = []] = await ctx.fencedAtomic([
    sql(
      "SELECT piece_key, piece_day, entry_id, written FROM imported_pieces WHERE workspace_id = ?",
      [ctx.workspaceId],
    ),
  ]);
  const stored = rows.map((row) => ({
    key: sqlText(row.piece_key, "piece_key"),
    day: sqlText(row.piece_day, "piece_day"),
    entryId: sqlText(row.entry_id, "entry_id"),
    written: sqlText(row.written, "written"),
  }));
  const plan = planImport({
    window: { from, to },
    source: calendar.occurrences
      .flatMap((event) => pieces(event, timeZone))
      .filter(({ day }) => day >= from && day <= to),
    stored,
    current,
    fingerprint,
  });

  const save = (
    piece: { key: string; day: string; entry: Entry },
    entryId: string,
  ) =>
    ctx.fencedAtomic([
      sql(
        "INSERT INTO imported_pieces (workspace_id, piece_key, piece_day, entry_id, written) VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_id, piece_key) DO UPDATE SET entry_id = excluded.entry_id, written = excluded.written",
        [
          ctx.workspaceId,
          piece.key,
          piece.day,
          entryId,
          fingerprint(piece.entry),
        ],
      ),
    ]);
  /** The entry as it is right before a write, or undefined when it is no longer what this job read. */
  const unchanged = async (entryId: string) => {
    const now = await currentRecord(() =>
      ctx.clockify.timeEntries.get({ timeEntryId: entryId }),
    );
    const { start, end } = now?.timeInterval ?? {};
    const read = current.get(entryId);
    if (!now || !read || !start || !end) return undefined;
    const same =
      fingerprint({ start, end, description: now.description ?? "" }) ===
      fingerprint(read);
    return same ? now : undefined;
  };

  let unresolved = 0;
  const linked = new Set(stored.map(({ entryId }) => entryId));
  for (const piece of plan.create) {
    // An earlier run can have stopped, or lost the answer, after Clockify made the entry. Take that entry.
    const made = [...current].find(
      ([id, entry]) =>
        !linked.has(id) && fingerprint(entry) === fingerprint(piece.entry),
    )?.[0];
    let entryId = made;
    if (!entryId) {
      const result = await writeOnce(() =>
        ctx.clockify.timeEntries.createForUser({ userId, ...piece.entry }),
      );
      if (result.status === "applied") entryId = result.value.id;
    }
    if (entryId) {
      linked.add(entryId);
      await save(piece, entryId);
    } else unresolved++;
  }
  for (const piece of plan.update) {
    const result = await writeOnce(
      (now) =>
        ctx.clockify.timeEntries.update({
          timeEntryId: piece.entryId,
          body: timeEntryUpdate.body(now, piece.entry),
        }),
      { read: () => unchanged(piece.entryId) },
    );
    if (result.status === "applied") await save(piece, piece.entryId);
    else if (result.status !== "not-needed") unresolved++;
  }
  for (const { key, entryId } of plan.remove) {
    const result = await writeOnce(
      () => ctx.clockify.timeEntries.delete({ timeEntryId: entryId }),
      { read: () => unchanged(entryId), extractId: false },
    );
    if (result.status === "not-needed") continue;
    if (result.status === "applied")
      await ctx.fencedAtomic([
        sql(
          "DELETE FROM imported_pieces WHERE workspace_id = ? AND piece_key = ?",
          [ctx.workspaceId, key],
        ),
      ]);
    else unresolved++;
  }
  // Show plan.left on a page: the entries that a person changed or deleted, which this job leaves alone.
  return {
    created: plan.create.length,
    updated: plan.update.length,
    removed: plan.remove.length,
    left: plan.left.length,
    unresolved,
  };
};
export default handler;
`,
  },
  link: {
    "src/handlers/components.clients.ts": `import { text } from "@apet97/clockify-addon-sdk/define";
import { form, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const client = text({ id: "client", name: "Client", value: "", required: true });

const handler: ComponentHandler<"components.clients"> = async (ctx) => {
  const links = await ctx.storage.list<{ endsAt: number }>("links");
  return defineComponent({
    ...page("components.clients"),
    body: [
      form({
        id: "renew",
        action: "/actions/renew",
        fields: [client],
        submit: "Make a link",
        values: {},
      }),
      table({
        caption: "Links",
        rows: links.items,
        key: ({ key }) => key,
        empty: "No link yet.",
        columns: [
          { label: "Client", value: ({ key }) => key, rowHeader: true },
          {
            label: "Works until",
            value: ({ value }) =>
              new Date(value.endsAt).toISOString().slice(0, 10),
          },
        ],
      }),
    ],
  })(ctx);
};
export default handler;
`,
    "src/handlers/components.clients.actions.renew.ts": `import { MAX_LINK_EXPIRY_SECONDS } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"components.clients.actions.renew"> = async (
  ctx,
) => {
  // The same subject opens the same page, so the client keeps their page under the new link.
  const subject = ctx.body.client;
  const url = await ctx.links.url("decide", {
    subject,
    expiresIn: MAX_LINK_EXPIRY_SECONDS,
  });
  const endsAt = ctx.now() + MAX_LINK_EXPIRY_SECONDS * 1000;
  // Keep the end, not the link: the link is a credential. The page can then show which links end soon.
  await ctx.storage.put("links", subject, { endsAt });
  return {
    message: \`Send this link to the client. It works until \${new Date(endsAt).toISOString().slice(0, 10)}: \${url}\`,
  };
};
export default handler;
`,
  },
  managers: {
    "src/handlers/webhooks.timers.ts": `import {
  currentRecord,
  projectManagers,
  teamManagers,
} from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";

const handler: WebhookHandler<"webhooks.timers"> = async (ctx) => {
  const entry = await currentRecord(() =>
    ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id }),
  );
  if (!entry) return;
  const managersOf = await projectManagers(ctx.clockify);
  const { people, standIn } = entry.projectId
    ? managersOf(entry.projectId)
    : await teamManagers(ctx.clockify, ctx.payload.userId);
  // Send the message to each person here. A project can have several managers.
  await ctx.storage.put("told", ctx.payload.id, {
    people: people.map(({ id }) => id),
    // The owner and the admins got it, because nobody manages this project or person. Say so in the message.
    standIn,
  });
};
export default handler;
`,
  },
};
