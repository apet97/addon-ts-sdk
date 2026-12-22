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
          "CREATE TABLE imported_pieces (workspace_id TEXT NOT NULL, occurrence TEXT NOT NULL, piece_day TEXT NOT NULL, entry_id TEXT, written TEXT NOT NULL, PRIMARY KEY (workspace_id, occurrence, piece_day))",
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
} from "@apet97/clockify-addon-sdk/define";
import { sql, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import { timeEntryUpdate } from "@apet97/clockify115-sdk/updates";
import type { JobHandler } from "../generated/handlers.js";

/** One occurrence in the calendar, with instants in UTC. */
interface Occurrence {
  /** The event's own ID in the calendar. All occurrences of a series share it. */
  uid: string;
  /** Only for an event that repeats: the start that the series gave this occurrence. It stays when the occurrence moves. */
  originalStart?: string;
  title: string;
  start: string;
  end: string;
}
interface Calendar {
  userId: string;
  timeZone: string;
  occurrences: Occurrence[];
  /** An admin undid the import. The job then takes back its own entries, and creates none until this is gone. */
  undone?: boolean;
}
interface Entry {
  start: string;
  end: string;
  description: string;
}
interface Place {
  occurrence: string;
  day: string;
}

const DAY_MS = 86_400_000;
const DAYS_AHEAD = 13;
/** The series of an occurrence, or null for an event that does not repeat. */
const seriesOf = (occurrence: string) => {
  const [uid, start] = JSON.parse(occurrence) as [string, string | null];
  return start && uid;
};
const fingerprint = ({ start, end, description }: Entry) =>
  JSON.stringify([Date.parse(start), Date.parse(end), description]);

/** What this job compares. A running timer has no end, so it is never equal to an entry that the job wrote. */
const contentOf = ({
  timeInterval: { start, end },
  description,
}: {
  timeInterval: { start?: string | null; end?: string | null };
  description?: string | null;
}): Entry => ({
  start: start ?? "",
  end: end ?? "",
  description: description ?? "",
});

/** Clockify keeps whole seconds. A fraction would look like a change by the person in the next run. */
const wholeSecond = (instant: string) =>
  new Date(Math.floor(Date.parse(instant) / 1000) * 1000).toISOString();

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
  const { userId, timeZone, undone } = calendar;
  const [rows = []] = await ctx.fencedAtomic([
    sql(
      "SELECT occurrence, piece_day, entry_id, written FROM imported_pieces WHERE workspace_id = ? ORDER BY piece_day",
      [ctx.workspaceId],
    ),
  ]);
  const today = dayIn(ctx.now(), timeZone);
  let from = today;
  let to = dayIn(ctx.now() + DAYS_AHEAD * DAY_MS, timeZone);
  if (undone) {
    // An undo covers every day that has a stored piece, the past ones too.
    from = sqlText(rows.at(0)?.piece_day ?? today, "piece_day");
    to = sqlText(rows.at(-1)?.piece_day ?? today, "piece_day");
  }

  const current = new Map<string, Entry>();
  // A row without an entry ID is a create whose answer never came. Read its day too, also when that day is over.
  const days = rows
    .filter((row) => row.entry_id === null)
    .map((row) => sqlText(row.piece_day, "piece_day"));
  days.push(from, to);
  days.sort();
  const window = dayWindow(days.at(0) ?? from, days.at(-1) ?? to, timeZone);
  for await (const entry of timeEntriesIn(ctx.clockify, window, { userId, types: "all" }))
    current.set(entry.id, contentOf(entry));
  /** The entry as it is now, or undefined when Clockify does not find it. */
  const find = (entryId: string) =>
    recordOrGone(() => ctx.clockify.timeEntries.get({ timeEntryId: entryId }));
  const without = ({ occurrence, day }: Place) =>
    sql(
      "DELETE FROM imported_pieces WHERE workspace_id = ? AND occurrence = ? AND piece_day = ?",
      [ctx.workspaceId, occurrence, day],
    );
  const forget = (piece: Place) => ctx.fencedAtomic([without(piece)]);
  /** Store a piece, in place of the one before its move. No entry ID: this job is about to create the entry. */
  const save = (
    piece: Place & { written: string },
    entryId: string | null,
    was?: Place,
  ) =>
    ctx.fencedAtomic([
      ...(was ? [without(was)] : []),
      sql(
        "INSERT INTO imported_pieces (workspace_id, occurrence, piece_day, entry_id, written) VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_id, occurrence, piece_day) DO UPDATE SET entry_id = excluded.entry_id, written = excluded.written",
        [ctx.workspaceId, piece.occurrence, piece.day, entryId, piece.written],
      ),
    ]);

  const linked = new Set(rows.map((row) => row.entry_id));
  /** An entry with this content that no stored piece has. */
  const equalTo = (text: string) =>
    [...current].find(
      ([id, entry]) => !linked.has(id) && fingerprint(entry) === text,
    );
  const stored = [];
  for (const row of rows) {
    const piece = {
      occurrence: sqlText(row.occurrence, "occurrence"),
      day: sqlText(row.piece_day, "piece_day"),
      written: sqlText(row.written, "written"),
    };
    if (row.entry_id !== null) {
      stored.push({ ...piece, entryId: sqlText(row.entry_id, "entry_id") });
      continue;
    }
    // An earlier run was about to create this entry, and then it stopped or lost the answer. No equal entry was there
    // before, so an equal one now is its own.
    const [entryId] = equalTo(piece.written) ?? [];
    if (entryId) {
      linked.add(entryId);
      await save(piece, entryId);
      stored.push({ ...piece, entryId });
    } else await forget(piece);
  }
  // The list lacks an entry that a person moved to a day outside it, or whose timer runs again. Only an entry that
  // Clockify does not find was deleted.
  for (const { day, entryId } of stored) {
    if (day < from || day > to || current.has(entryId)) continue;
    const entry = await find(entryId);
    if (entry) current.set(entryId, contentOf(entry));
  }
  const plan = planImport({
    window: { from, to },
    // Every day of each event, also the days before the window: they show whether an event moved. An undo wants none.
    source: undone
      ? []
      : calendar.occurrences.flatMap((event) => pieces(event, timeZone)),
    stored,
    current,
    fingerprint,
    seriesOf,
  });

  /** The entry as it is right before a write, or undefined when it is no longer what this job read. */
  const unchanged = async (entryId: string) => {
    const now = await find(entryId);
    const read = current.get(entryId);
    if (!now || !read) return undefined;
    return fingerprint(contentOf(now)) === fingerprint(read) ? now : undefined;
  };

  let created = 0;
  let theirs = 0;
  let unresolved = 0;
  for (const { moved, entryId, written, ...was } of plan.left)
    // The person keeps their version. Store the row at the new place, or the next run books the event again.
    if (moved) await save({ ...moved, written }, entryId, was);
  for (const { entry, entryId, was, ...place } of plan.update) {
    const result = await writeOnce(
      (now) =>
        ctx.clockify.timeEntries.update({
          timeEntryId: entryId,
          body: timeEntryUpdate.body(now, entry),
        }),
      { read: () => unchanged(entryId) },
    );
    if (result.status === "applied")
      await save({ ...place, written: fingerprint(entry) }, entryId, was);
    else if (result.status !== "not-needed") unresolved++;
  }
  for (const piece of plan.remove) {
    const result = await writeOnce(
      () => ctx.clockify.timeEntries.delete({ timeEntryId: piece.entryId }),
      { read: () => unchanged(piece.entryId), extractId: false },
    );
    if (result.status === "not-needed") continue;
    if (result.status === "applied") await forget(piece);
    else unresolved++;
  }
  for (const { entry, ...place } of plan.create) {
    const piece = { ...place, written: fingerprint(entry) };
    const [same] = equalTo(piece.written) ?? [];
    if (same) {
      // The person made this entry. Add no second one, and store nothing: this job must never change or delete it.
      linked.add(same);
      theirs++;
      continue;
    }
    await save(piece, null);
    const result = await writeOnce(() =>
      ctx.clockify.timeEntries.createForUser({ userId, ...entry }),
    );
    if (result.status === "applied") {
      await save(piece, result.value.id);
      created++;
    } else {
      // An unresolved create can have made the entry, so its row stays for the next run.
      if (result.status !== "unresolved") await forget(piece);
      unresolved++;
    }
  }
  // Show plan.left and plan.held on a page: a person decides about them.
  return {
    created,
    updated: plan.update.length,
    removed: plan.remove.length,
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
