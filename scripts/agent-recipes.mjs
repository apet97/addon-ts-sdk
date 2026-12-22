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
          "TIME_ENTRY_DELETED",
        ],
        uses: ["timeEntries.get"],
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
          "CREATE TABLE imported_pieces (workspace_id TEXT NOT NULL, occurrence TEXT NOT NULL, piece_day TEXT NOT NULL, entry_id TEXT NOT NULL, written TEXT NOT NULL, sending TEXT, PRIMARY KEY (workspace_id, occurrence, piece_day))",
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
  },
  team: {
    components: {
      team: {
        type: "sidebar",
        views: {
          people: {
            path: "/api/team",
            accessLevel: "EVERYONE",
            uses: ["users.list"],
          },
        },
      },
    },
  },
};

/** Written handlers, by recipe and file. Each replaces the generated stub. */
export const recordHandlers = {
  webhook: {
    "src/handlers/webhooks.entries.ts": `import { deliveredEntry } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { WebhookHandler } from "../generated/handlers.js";

const handler: WebhookHandler<"webhooks.entries"> = async (ctx) => {
  if (!ctx.db) throw new Error("The add-on needs its SQL store.");
  const { id } = ctx.payload;
  // The entry as Clockify has it now, or undefined when it is gone.
  const entry = await deliveredEntry(ctx.clockify, ctx);
  await ctx.db.run(
    entry
      ? sql(
          // An entry that still runs has no end. An entry that is back after an undo has the ID that it had before.
          "INSERT INTO seen_entries (workspace_id, entry_id, start_at, end_at) VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, entry_id) DO UPDATE SET start_at = excluded.start_at, end_at = excluded.end_at",
          [
            ctx.workspaceId,
            id,
            entry.timeInterval.start,
            entry.timeInterval.end ?? null,
          ],
        )
      : sql(
          "DELETE FROM seen_entries WHERE workspace_id = ? AND entry_id = ?",
          [ctx.workspaceId, id],
        ),
  );
};
export default handler;
`,
  },
  sync: {
    "src/handlers/jobs.sync.ts": `import {
  dayWindow,
  planImport,
  recordOrGone,
  timeEntriesIn,
  writeOnce,
  type ImportedPiece,
} from "@apet97/clockify-addon-sdk/define";
import { sql, sqlOptionalText, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { JobHandler } from "../generated/handlers.js";

/** One occurrence in the calendar, with instants in UTC. */
interface Occurrence {
  /** The event's own ID in the calendar. All occurrences of a series share it. */
  uid: string;
  /** Only for an event that repeats: its start in the series, which stays when the occurrence moves. */
  originalStart?: string;
  title: string;
  start: string;
  end: string;
}
interface Calendar {
  userId: string;
  timeZone: string;
  occurrences: Occurrence[];
  /** An admin undid the import. The job takes back its own entries, and creates none until this is gone. */
  undone?: boolean;
}
interface Entry {
  start: string;
  end: string;
  description: string;
}

const DAY_MS = 86_400_000;
const DAYS_AHEAD = 13;
/** The series of an occurrence, or null for an event that does not repeat. */
const seriesOf = (occurrence: string) => {
  const [uid, start] = JSON.parse(occurrence) as [string, string | null];
  return start && uid;
};

/** Clockify keeps whole seconds. A fraction would look like a change by the person in the next run. */
const wholeSecond = (instant: string) =>
  new Date(Math.floor(Date.parse(instant) / 1000) * 1000).toISOString();

/** What this job writes, compares and stores. A running timer has no end, so it never equals a written entry. */
const contentOf = ({
  timeInterval: { start, end },
  description,
}: {
  timeInterval: { start?: string | null; end?: string | null };
  description?: string | null;
}) =>
  JSON.stringify({
    start: start && wholeSecond(start),
    end: end && wholeSecond(end),
    description: description ?? "",
  });

/** One piece for each local day of an occurrence, cut at the local midnights. */
function pieces(event: Occurrence, timeZone: string) {
  const found = [];
  const last = wholeSecond(event.end);
  for (let from = wholeSecond(event.start); from < last; ) {
    const day = dayIn(Date.parse(from), timeZone);
    const midnight = wholeSecond(dayWindow(day, day, timeZone).end);
    const end = midnight < last ? midnight : last;
    found.push({
      occurrence: JSON.stringify([event.uid, event.originalStart ?? null]),
      day,
      entry: contentOf({
        timeInterval: { start: from, end },
        description: event.title,
      }),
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
  const { userId, timeZone, undone } = calendar;
  const [stored = []] = await ctx.fencedAtomic([
    sql(
      "SELECT occurrence, piece_day, entry_id, written, sending FROM imported_pieces WHERE workspace_id = ? ORDER BY piece_day",
      [ctx.workspaceId],
    ),
  ]);
  const rows = stored.map((row) => ({
    occurrence: sqlText(row.occurrence, "occurrence"),
    day: sqlText(row.piece_day, "piece_day"),
    entryId: sqlText(row.entry_id, "entry_id"),
    written: sqlText(row.written, "written"),
    // What a write leaves behind, as long as its outcome is not known.
    sending: sqlOptionalText(row.sending, "sending"),
  }));
  const today = dayIn(ctx.now(), timeZone);
  let from = today;
  let to = dayIn(ctx.now() + DAYS_AHEAD * DAY_MS, timeZone);
  if (undone) {
    // An undo covers every day with a stored piece, the past ones too.
    from = rows.at(0)?.day ?? today;
    to = rows.at(-1)?.day ?? today;
  }

  const current = new Map<string, string>();
  // A row without an entry ID is a create that got no answer. Read its day too, also when that day is over.
  const days = rows.filter((row) => !row.entryId).map((row) => row.day);
  days.push(from, to);
  days.sort();
  const window = dayWindow(days.at(0) ?? from, days.at(-1) ?? to, timeZone);
  for await (const entry of timeEntriesIn(ctx.clockify, window, { userId, types: "all" }))
    current.set(entry.id, contentOf(entry));
  /** The entry as it is now, or undefined when Clockify does not find it. */
  const find = (entryId: string) =>
    recordOrGone(() => ctx.clockify.timeEntries.get({ timeEntryId: entryId }));
  /** Store a piece in place of the one before its move. A piece without an entry needs no row. */
  const save = (
    piece: ImportedPiece & { sending?: string },
    was: ImportedPiece = piece,
  ) => {
    const { occurrence, day, entryId, written, sending = null } = piece;
    const statements = [
      sql(
        "DELETE FROM imported_pieces WHERE workspace_id = ? AND occurrence = ? AND piece_day = ?",
        [ctx.workspaceId, was.occurrence, was.day],
      ),
    ];
    if (written || sending)
      statements.push(
        sql(
          "INSERT INTO imported_pieces (workspace_id, occurrence, piece_day, entry_id, written, sending) VALUES (?, ?, ?, ?, ?, ?)",
          [ctx.workspaceId, occurrence, day, entryId, written, sending],
        ),
      );
    return ctx.fencedAtomic(statements);
  };

  const linked = new Set(rows.map((row) => row.entryId));
  /** The ID of an entry with this content that no stored piece has. */
  const equalTo = (content?: string) =>
    [...current].find(
      ([id, now]) => !linked.has(id) && now === content,
    )?.[0] ?? "";
  const known = [];
  for (const { sending, ...piece } of rows) {
    // No equal entry was there before a create, so an equal one now is its own.
    const entryId = (piece.entryId ||= equalTo(sending));
    const open = sending !== undefined;
    const due = open || (piece.day >= from && piece.day <= to);
    if (due && entryId && !current.has(entryId)) {
      // The list lacks an entry that a person moved outside it, or whose timer runs again. Only an entry that Clockify
      // does not find was deleted.
      const entry = await find(entryId);
      if (entry) current.set(entryId, contentOf(entry));
    }
    if (open) {
      // An earlier run sent a write, and then it stopped or lost the answer. What the write left behind is no change by
      // the person.
      if (sending === (current.get(entryId) ?? "")) piece.written = sending;
      await save(piece);
      if (!piece.written) continue;
      linked.add(entryId);
    }
    known.push(piece);
  }
  const plan = planImport({
    window: { from, to },
    // Every day of each event, also before the window: they show whether it moved. An undo wants none.
    source: undone
      ? []
      : calendar.occurrences.flatMap((event) => pieces(event, timeZone)),
    stored: known,
    current,
    fingerprint: (content) => content,
    seriesOf,
  });

  /** The entry right before a write, or undefined when it is no longer what this job read. */
  const unchanged = async (entryId: string) => {
    const now = await find(entryId);
    return now && contentOf(now) === current.get(entryId) ? now : undefined;
  };

  let created = 0;
  let updated = 0;
  let removed = 0;
  let theirs = 0;
  let unresolved = 0;
  /** Write what the source wants, or delete the entry. Returns how many changes were applied. */
  const change = async (
    piece: ImportedPiece,
    was: ImportedPiece,
    sending = "",
  ) => {
    await save({ ...piece, sending }, was);
    const { status } = await writeOnce(
      async (now) =>
        sending
          ? ctx.clockify.timeEntries.update({
              timeEntryId: piece.entryId,
              body: timeEntryUpdate.body(now, JSON.parse(sending) as Entry),
            })
          : ctx.clockify.timeEntries.delete({ timeEntryId: piece.entryId }),
      { read: () => unchanged(piece.entryId), extractId: false },
    );
    if (status === "applied") {
      await save({ ...piece, written: sending });
      return 1;
    }
    // An unresolved write can have arrived, so its row keeps "sending" for the next run.
    if (status !== "unresolved") await save(piece);
    if (status !== "not-needed") unresolved++;
    return 0;
  };
  for (const row of plan.left)
    // The person keeps their version. Store the row at the new place, or the next run books the event again.
    if (row.moved) await save({ ...row, ...row.moved }, row);
  for (const { entry, was, ...place } of plan.update)
    updated += await change({ ...was, ...place }, was, entry);
  for (const piece of plan.remove) removed += await change(piece, piece);
  for (const { entry: sending, ...place } of plan.create) {
    const same = equalTo(sending);
    if (same) {
      // The person made this entry. Add no second one, and store nothing: this job never changes or deletes it.
      linked.add(same);
      theirs++;
      continue;
    }
    const piece = { ...place, entryId: "", written: "" };
    await save({ ...piece, sending });
    const result = await writeOnce(() =>
      ctx.clockify.timeEntries.createForUser({
        userId,
        ...(JSON.parse(sending) as Entry),
      }),
    );
    if (result.status === "applied") {
      await save({ ...piece, entryId: result.value.id, written: sending });
      created++;
    } else {
      if (result.status !== "unresolved") await save(piece);
      unresolved++;
    }
  }
  // Show plan.left and plan.held on a page: a person decides about them.
  return {
    created,
    updated,
    removed,
    left: plan.left.length,
    deleted: plan.left.filter(({ by }) => by === "deleted").length,
    held: plan.held.length,
    theirs,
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
  const links = [];
  let after: string | undefined;
  do {
    const found = await ctx.storage.list<{ endsAt: number }>("links", {
      after,
    });
    links.push(...found.items);
    after = found.next;
  } while (after);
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
        rows: links,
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
  deliveredEntry,
  projectManagers,
  teamManagers,
} from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";

const handler: WebhookHandler<"webhooks.timers"> = async (ctx) => {
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry) return;
  // Both read the people once. Then ask managersOf for as many projects or people as you like.
  const managersOf = entry.projectId
    ? await projectManagers(ctx.clockify)
    : await teamManagers(ctx.clockify);
  const { people, standIn } = await managersOf(entry.projectId ?? ctx.payload.userId);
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
  team: {
    "src/handlers/components.team.views.people.ts": `import {
  HttpError,
  isAdmin,
  json,
  listAll,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"components.team.views.people"> = async (ctx) => {
  const users = await listAll(ctx.clockify.users.list, {
    status: "ACTIVE",
    "include-roles": true,
  });
  const people = users.map(({ id, name }) => ({ id, name }));
  if (isAdmin(ctx)) return json({ people });
  const viewer = users.find(({ id }) => id === ctx.userId);
  const team = viewer?.roles?.find(
    ({ role }) => role === "TEAM_MANAGER",
  )?.entities;
  if (!Array.isArray(team))
    throw new HttpError(403, "This list is for team managers.");
  const ids = new Set(team.map(({ id }) => id));
  return json({ people: people.filter(({ id }) => ids.has(id)) });
};
export default handler;
`,
  },
};
