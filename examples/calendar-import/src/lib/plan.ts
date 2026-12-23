import {
  planImport,
  recordOrGone,
  type ImportPiece,
} from "@apet97/clockify-addon-sdk/define";
import { entryLacks } from "@apet97/clockify115-sdk/timer";
import {
  contentOf,
  entriesOn,
  fetchCalendar,
  fingerprint,
  hash,
  LONGEST_TITLE,
  ruleFor,
  shownDays,
  timesOf,
  type Content,
  type Ctx,
  type Settings,
  type Shown,
} from "./events.js";
import { followSeries } from "./series.js";
import {
  addRow,
  addressOf,
  adopt,
  follow,
  isSending,
  ownerOf,
  readRows,
  readRules,
  settleRow,
  type Owner,
  type Place,
  type Row,
} from "./store.js";

/** One line of the page. The accept does each `write` that has no `problem`. */
export interface Line extends Place {
  readonly title: string;
  readonly write?: "create" | "update" | "delete";
  readonly entryId?: string;
  readonly before?: Content;
  readonly after?: Content;
  /** What happens, or why nothing happens. */
  readonly note: string;
  /** Why the accept leaves this write out. */
  readonly problem?: string;
  /** What the person can decide about the event: leave it out, or bring it in again. */
  readonly choice?: Place & { readonly to: "out" | "in" };
}
export interface Plan extends Shown {
  readonly lines: readonly Line[];
  /** Tells the calendars of the person apart. It is a hash, because the address of a calendar is a secret. */
  readonly origin: string;
  /** A digest of everything that the person sees in the plan. */
  readonly digest: string;
  /** Events that the reader cannot read. Their entries stay as they are. */
  readonly unread: readonly {
    readonly title: string;
    readonly reason: string;
  }[];
}

/** The storage of why Clockify refused the writes of the person's last accept. */
export const REFUSALS = "refusals";
/** A write that Clockify refused. Another write of the same event has another key, so an old refusal does not show there. */
export const refusalKey = ({ occurrence, day, write, after }: Line) =>
  hash([occurrence, day, write, after && fingerprint(after)]);

/** A stored row whose event has the key that the calendar gives it now. `key` is the stored one. */
type Known = Row & {
  readonly key: string;
  /** The person's own entry for this event is still there, as it was. */
  readonly equal?: boolean;
};

const NEEDED = {
  project: "a project",
  task: "a task",
  tag: "a tag",
  description: "a description",
} as const;
const placeOf = ({ occurrence, day }: Place) =>
  JSON.stringify([occurrence, day]);

/** The entries of the shown days, and the entry of each row, wherever a person moved it. */
async function readEntries(ctx: Ctx, shown: Shown, rows: readonly Row[]) {
  const entries = await entriesOn(ctx, shown);
  for (const { day, entryId, state } of rows) {
    // A create without an answer can have made an entry on a day that is not shown.
    if (entryId || state === "out" || (day >= shown.from && day <= shown.to))
      continue;
    for (const [id, entry] of await entriesOn(ctx, {
      ...shown,
      from: day,
      to: day,
    }))
      entries.set(id, entry);
  }
  for (const { entryId } of rows) {
    if (!entryId || entries.has(entryId)) continue;
    // Only an entry that Clockify does not find was deleted.
    const entry = await recordOrGone(() =>
      ctx.clockify.timeEntries.get({ timeEntryId: entryId }),
    );
    if (entry) entries.set(entryId, contentOf(entry));
  }
  return entries;
}

/** Find out what became of each write whose answer was lost, and store it. Each row belongs to this calendar from now on. */
async function settle(
  owner: Owner,
  origin: string,
  rows: readonly Known[],
  entries: ReadonlyMap<string, Content>,
  equalTo: (written: string) => string | undefined,
  moved: ReadonlyMap<string, string>,
): Promise<Known[]> {
  const settled = [];
  for (const row of rows) {
    const { key, day, state, next, entryId } = row;
    if (state === "out" && row.written) {
      settled.push({ ...row, equal: Boolean(equalTo(row.written)) });
      continue;
    }
    if (!entryId && state !== "out") {
      // No equal entry was there before the create, so an equal one now is the entry of this event.
      const made = equalTo(row.written);
      if (made)
        await settleRow(owner, { occurrence: key, day }, "written", made);
      settled.push(
        made ? { ...row, state: "written" as const, entryId: made } : row,
      );
      continue;
    }
    if (entryId && row.origin !== origin) await adopt(owner, entryId, origin);
    const entry = entries.get(entryId ?? "");
    if (entryId && entry && next && fingerprint(entry) === next.written) {
      await follow(owner, entryId, next);
      const occurrence = moved.get(next.occurrence) ?? next.occurrence;
      settled.push({ ...row, ...next, occurrence, key: next.occurrence });
    } else settled.push(row);
  }
  return settled;
}

/** Why Clockify would refuse the entry of an event, in words that help the person. */
function problemOf(
  { required, projects, tags }: Settings,
  content: Content,
  keyword: string | undefined,
) {
  const lacks = entryLacks(required, content).map((field) => NEEDED[field]);
  if (lacks.length)
    return `This workspace requires ${lacks.join(" and ")}. ${keyword === undefined ? "Add a rule that matches the title." : `Add the rule ${keyword} again with it.`}`;
  if (keyword === undefined) return undefined;
  const { projectId, tagIds } = content;
  return projects.has(projectId ?? "") && tagIds.every((id) => tags.has(id))
    ? undefined
    : `The project or a tag of the rule ${keyword} is archived or gone. Add the rule again with another one.`;
}

const EQUAL = "You have an equal entry already, so there is no second one.";

/** What the page says about an event that gets no entry because of its row. `written` is what the entry would be. */
function withheld(
  row: Known | undefined,
  written: string | undefined,
  now: number,
): Pick<Line, "note" | "choice"> {
  if (!row) return { note: "The event stays out." };
  if (row.equal && row.written === written) return { note: EQUAL };
  if (isSending(row, now))
    return {
      note: "The entry is being written now. Open the page again in two minutes.",
    };
  const note =
    row.state === "out"
      ? row.written
        ? "You had an entry of your own for this event, so it gets no second one."
        : "You left it out."
      : row.state === "written"
        ? "You deleted its entry in Clockify, so it gets no new one."
        : "Clockify did not say whether it made this entry. Look for it in Clockify. Bring the event in only when it is not there.";
  return { note, choice: { to: "in", occurrence: row.key, day: row.day } };
}

/**
 * Compare the calendar, the stored rows and Clockify for the shown days. It writes nothing to Clockify. Undefined when
 * the person has no calendar. Throws a CalendarProblem when the calendar cannot be read as a whole.
 */
export async function loadPlan(
  ctx: Ctx,
  settings: Settings,
  shown: Shown,
): Promise<Plan | undefined> {
  const address = await ctx.secrets.get(addressOf(ctx.userId));
  if (!address) return undefined;
  const owner = ownerOf(ctx);
  const calendar = await fetchCalendar(ctx, address, settings.timeZone);
  const [rules, all] = await Promise.all([readRules(owner), readRows(owner)]);
  const origin = hash([owner.workspaceId, owner.userId, address]);
  const eventOf = ({ occurrence }: Place) =>
    (JSON.parse(occurrence) as [string])[0];
  const listed = new Set(
    [...calendar.series, ...calendar.unread].map(({ event }) => event),
  );
  // An event that is missing was deleted only when it came from this calendar. Another one leaves its entry alone.
  const own = all.filter(
    (row) => row.origin === origin || listed.has(eventOf(row)),
  );
  // Nobody knows what an unread event says now, so its entries stay.
  const unread = new Set(calendar.unread.map(({ event }) => event));
  const readable = own.filter((row) => !unread.has(eventOf(row)));
  const { occurrences, moved } = followSeries(
    calendar,
    readable,
    shown,
    (day) => shownDays(day, "week", settings).from,
  );
  const inside = (day: string) => day >= shown.from && day <= shown.to;
  const known = readable.map((row) => ({
    ...row,
    key: row.occurrence,
    occurrence: moved.get(row.occurrence) ?? row.occurrence,
  }));
  const events = [...occurrences].map(([key, event]) => ({
    key,
    title: event.title,
    ...timesOf(event, settings),
  }));
  // An event counts when it is on a shown day now, or when a row says that it was.
  const relevant = new Set([
    ...events
      .filter(({ times, none }) =>
        [...times, ...none].some(({ day }) => inside(day)),
      )
      .map(({ key }) => key),
    ...known
      .filter(({ day }) => inside(day))
      .map(({ occurrence }) => occurrence),
  ]);
  const waiting = new Set(
    events.filter(({ waits }) => waits).map(({ key }) => key),
  );
  const near = known.filter(
    ({ occurrence }) => relevant.has(occurrence) && !waiting.has(occurrence),
  );
  const entries = await readEntries(ctx, shown, near);
  const linked = new Set(own.map(({ entryId }) => entryId));
  /** Take an entry with this content that belongs to no event yet. */
  const takeEqual = (written: string) => {
    const [id] =
      [...entries].find(
        ([entryId, entry]) =>
          !linked.has(entryId) && fingerprint(entry) === written,
      ) ?? [];
    linked.add(id);
    return id;
  };
  const rows = await settle(owner, origin, near, entries, takeEqual, moved);

  const lines: Line[] = [];
  const problems = new Map<string, string>();
  const source: ImportPiece<Content>[] = [];
  /** Why an event that is still in the calendar needs no entry on a day any more. */
  const off = new Map<string, string>();
  for (const { key, title, times, none } of events) {
    if (!relevant.has(key)) continue;
    const without = (day: string, note: string) => {
      if (inside(day)) lines.push({ occurrence: key, day, title, note });
    };
    const mine = new Map(
      rows
        .filter(({ occurrence }) => occurrence === key)
        .map((row) => [row.day, entries.get(row.entryId ?? "")]),
    );
    for (const { day, note, why } of none) {
      if (why) off.set(placeOf({ occurrence: key, day }), why);
      if (!why || !mine.get(day)) without(day, note);
    }
    const rule = ruleFor(rules, title);
    // An event that no rule matches any more keeps the project and the tags of its entry.
    let kept = [...mine.values()].find((entry) => entry !== undefined);
    for (const { day, start, end } of times) {
      if (!rule && !kept && !mine.has(day)) {
        without(day, "No rule matches, so it stays out of Clockify.");
        continue;
      }
      // Each day has its own entry. A new day takes the project of the day before.
      kept = mine.get(day) ?? kept;
      const entry = {
        start,
        end,
        description: title.slice(0, LONGEST_TITLE),
        projectId: (rule ?? kept)?.projectId ?? null,
        taskId: rule ? (rule.task?.id ?? null) : (kept?.taskId ?? null),
        tagIds: (rule ?? kept)?.tagIds ?? [],
      };
      const problem = problemOf(settings, entry, rule?.keyword);
      if (problem) problems.set(key, problem);
      source.push({ occurrence: key, day, entry });
    }
  }

  const compare = (
    pieces: readonly ImportPiece<Content>[],
    stored: readonly Known[],
  ) =>
    planImport({
      // Every day of each event, so that an event that leaves the shown days keeps its one entry.
      window: { from: "0000-01-01", to: "9999-12-31" },
      source: pieces,
      stored: stored.map(({ occurrence, day, entryId, written }) => ({
        occurrence,
        day,
        entryId: entryId ?? "",
        written,
      })),
      current: entries,
      fingerprint,
      // The rows name the event that they belong to now: `followSeries` found the new one of a series that moved.
      seriesOf: () => null,
    });
  const plan = compare(
    source,
    rows.filter((row) => !off.has(placeOf(row))),
  );
  // Compared apart from the rest, because the event did not move from such a day to another one.
  const ended = compare(
    [],
    rows.filter((row) => off.has(placeOf(row))),
  );
  /** Why an entry has no event on its day any more. */
  const whyOf = (place: Place) =>
    off.get(placeOf(place)) ??
    "The calendar does not have the event on this day.";
  const add = (line: Omit<Line, "title">, otherDay = line.day) => {
    if (!inside(line.day) && !inside(otherDay)) return;
    const problem = line.after && problems.get(line.occurrence);
    lines.push({
      title:
        occurrences.get(line.occurrence)?.title ??
        line.before?.description ??
        "",
      ...line,
      ...(line.write && problem && { problem }),
    });
  };
  for (const { occurrence, day, entry } of plan.create) {
    const written = fingerprint(entry);
    if (inside(day) && takeEqual(written)) {
      // Stored, so that the event gets no second entry when it moves or when the person corrects theirs.
      await addRow(owner, {
        occurrence,
        day,
        state: "out",
        origin,
        written,
        changedAt: ctx.now(),
      });
      add({ occurrence, day, note: EQUAL });
    } else
      add({
        occurrence,
        day,
        write: "create",
        after: entry,
        note: "New entry.",
        choice: { to: "out", occurrence, day },
      });
  }
  for (const { occurrence, day, entryId } of [...plan.remove, ...ended.remove])
    add({
      occurrence,
      day,
      write: "delete",
      entryId,
      before: entries.get(entryId),
      note: `${whyOf({ occurrence, day })} The entry is deleted.`,
    });
  for (const { occurrence, day, entry, entryId, was } of plan.update) {
    const before = entries.get(entryId);
    const written = fingerprint(entry);
    if (before && fingerprint(before) === written) {
      // A person made the same change in Clockify.
      await follow(owner, entryId, { occurrence, day, written });
      add({ occurrence, day, after: entry, note: "In step." });
    } else
      add(
        {
          occurrence,
          day,
          write: "update",
          entryId,
          before,
          after: entry,
          note:
            was.day === day
              ? "The entry changes."
              : `The entry moves from ${was.day} to ${day}.`,
        },
        was.day,
      );
  }
  const wanted = new Map(
    source.map((piece) => [placeOf(piece), fingerprint(piece.entry)]),
  );
  for (const { occurrence, day, entryId, by, moved: to } of [
    ...plan.left,
    ...ended.left,
  ]) {
    const place = { occurrence, day };
    const there = wanted.has(placeOf(place));
    // The row stays at its old place. The next plan finds the new place again, also after another move.
    if (by === "changed") {
      add({
        ...place,
        before: entries.get(entryId),
        note: there
          ? "You changed this entry in Clockify, so it stays as it is."
          : `${whyOf(place)} You changed the entry in Clockify, so it stays.`,
      });
      if (to)
        add({
          occurrence,
          day: to.day,
          note: `You changed the entry of this event in Clockify, and it stays on ${day}. There is no second one.`,
        });
    } else if (there || to)
      add({
        occurrence,
        day: to?.day ?? day,
        ...withheld(
          rows.find((row) => placeOf(row) === placeOf(place)),
          wanted.get(placeOf(to ?? place)),
          ctx.now(),
        ),
      });
  }
  const told = new Set(
    [
      ...plan.create,
      ...plan.update,
      ...plan.left.map((row) => row.moved ?? row),
    ].map(placeOf),
  );
  for (const { occurrence, day, entry } of source)
    if (!told.has(placeOf({ occurrence, day })))
      add({ occurrence, day, after: entry, note: "In step." });
  const sortKey = ({ day, after, before, title, occurrence }: Line) =>
    [day, (after ?? before)?.start ?? "", title, occurrence].join("\n");
  lines.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
  return {
    ...shown,
    lines,
    origin,
    digest: hash([shown, lines]),
    unread: calendar.unread.map(({ title, reason }) => ({ title, reason })),
  };
}
