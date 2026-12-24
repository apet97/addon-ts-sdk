import type { DestProject, DestUser } from "./clockify.js";
import { ratesFrom } from "./rates.js";
import {
  digest,
  fold,
  payloadHash,
  type SourceEntry,
  type SourcePerson,
  type SourceProject,
} from "./source.js";
import type { Receipt } from "./rows.js";
import type { Blocker, Mapping, MemberRates } from "./store.js";

export const SKIP = "skip";
export const CREATE = "create";
/** The most rows that a blocker names. */
const ROWS_NAMED = 5;

/** A source row the import writes. */
export interface PlannedRow {
  readonly entry: SourceEntry;
  readonly hash: string;
  readonly userId: string;
  /** The Clockify project: an existing ID, or the source project to create. */
  readonly project?:
    | { readonly id: string }
    | { readonly create: string; readonly name: string };
}

/** Rows of one rate period of one person on one project. */
export interface Segment {
  readonly billableCents: number;
  readonly costCents: number;
  readonly rows: readonly PlannedRow[];
}

/** The rows of one source person on one source project, grouped into rate periods. */
export interface RateStream {
  readonly projectSourceId: string;
  readonly userId: string;
  /** The person and the project, as the source names them. */
  readonly who: string;
  readonly segments: readonly Segment[];
  readonly latestHourlyCents: number | null;
  readonly latestCostCents: number;
  readonly lastDate: string;
}

export interface Plan {
  /** Rows without a project, written without rate periods. */
  readonly plain: readonly PlannedRow[];
  /** Rows on projects, grouped by person and project. */
  readonly streams: readonly RateStream[];
  /** Whether the import writes cost rates: only when a source row has a cost. */
  readonly costRates: boolean;
  readonly writtenEarlier: number;
  readonly changedSinceImport: number;
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
  readonly blockers: readonly Blocker[];
  /** Source projects the import creates, by source ID. */
  readonly createProjects: ReadonlyMap<string, string>;
}

export function rows(plan: Plan): PlannedRow[] {
  return [
    ...plan.plain,
    ...plan.streams.flatMap((stream) =>
      stream.segments.flatMap((segment) => segment.rows),
    ),
  ];
}

/** Whether a stream needs project member rates: a billable row with a rate, or cost rates at all. */
function needsRates(stream: RateStream, costRates: boolean): boolean {
  return (
    costRates ||
    stream.segments.some((segment) =>
      segment.rows.some(
        (row) => row.entry.billable && (row.entry.billableRateCents ?? 0) > 0,
      ),
    )
  );
}

interface Group {
  billed: boolean;
  hourly: number;
  readonly cost: number;
}

/**
 * Group rows into rate periods as the Harvest migrator's RateSegments.Grouper does: one period per distinct pair of
 * rates, whatever the rows' order, so a project billed by task switches the member's rate once per rate. A non-billable
 * row joins the first period of its cost.
 */
export class Grouper {
  readonly groups: Group[] = [];

  add(billable: boolean, hourly: number, cost: number): number {
    let open = -1;
    for (const [index, group] of this.groups.entries()) {
      if (group.cost !== cost) continue;
      if (!billable) return index;
      if (group.billed && group.hourly === hourly) return index;
      if (!group.billed && open < 0) open = index;
    }
    if (billable && open >= 0) {
      this.groups[open] = { billed: true, hourly, cost };
      return open;
    }
    this.groups.push({ billed: billable, hourly: billable ? hourly : 0, cost });
    return this.groups.length - 1;
  }
}

/** Suggest a mapping: a member only when exactly one email matches, else exactly one name; projects by name. */
export function suggest(
  people: readonly SourcePerson[],
  projects: readonly SourceProject[],
  users: readonly DestUser[],
  destProjects: readonly DestProject[],
): Mapping {
  const unique = <T>(found: T[]) => (found.length === 1 ? found[0] : undefined);
  const mappedPeople: Record<string, string> = {};
  for (const person of people) {
    const user =
      (person.email &&
        unique(users.filter((u) => fold(u.email) === fold(person.email!)))) ||
      unique(users.filter((u) => fold(u.name) === fold(person.name)));
    if (user) mappedPeople[person.id] = user.id;
  }
  const mappedProjects: Record<string, string> = {};
  for (const project of projects) {
    const same = destProjects.filter(
      (p) => !p.archived && fold(p.name) === fold(project.name),
    );
    mappedProjects[project.id] = unique(same)?.id ?? CREATE;
  }
  return { revision: 0, people: mappedPeople, projects: mappedProjects };
}

/** The digest of everything a plan depends on. A start with another digest is refused as stale. */
export function planDigest(
  snapshotHash: string,
  mapping: Mapping,
  users: readonly DestUser[],
  projects: readonly DestProject[],
): string {
  return digest({
    snapshotHash,
    people: mapping.people,
    projects: mapping.projects,
    users: users.map(({ id, status }) => [id, status]).sort(),
    destination: projects
      .map(({ id, name, archived, members }) => [
        id,
        fold(name),
        archived,
        members.map(({ userId, active }) => [userId, active]).sort(),
      ])
      .sort(),
  });
}

/** Build the import plan from a snapshot, a mapping, the workspace as it is now and the receipts of earlier writes. */
export function buildPlan(input: {
  readonly entries: readonly SourceEntry[];
  readonly people: readonly SourcePerson[];
  readonly projects: readonly SourceProject[];
  readonly mapping: Mapping;
  readonly users: readonly DestUser[];
  readonly destProjects: readonly DestProject[];
  readonly receipts: ReadonlyMap<string, Receipt>;
  /** The outcomes of the projects that the imports of this source account created, by source ID. */
  readonly projectReceipts: ReadonlyMap<string, Receipt>;
  readonly migrationId: string;
  /** When the source was read. */
  readonly readAt: number;
  /** Plan for the final check: a project that was archived or deleted and a person who left since the import still count. */
  readonly finalCheck?: boolean;
}): Plan {
  const { mapping, users, destProjects, receipts } = input;
  const blockers = new Map<string, Blocker>();
  const block = (code: string, message: string) =>
    blockers.set(code + message, { code, message });
  const personName = new Map(input.people.map((p) => [p.id, p.name]));
  const projectName = new Map(input.projects.map((p) => [p.id, p.name]));
  const userIds = new Set(users.map((user) => user.id));
  const byId = new Map(destProjects.map((project) => [project.id, project]));
  const skipped: { id: string; reason: string }[] = [];
  const createProjects = new Map<string, string>();
  const planned: PlannedRow[] = [];
  let writtenEarlier = 0;
  let changedSinceImport = 0;
  const writtenBefore = (entry: SourceEntry) => {
    const receipt = receipts.get(entry.id);
    return receipt?.state === "created" &&
      receipt.migrationId !== input.migrationId
      ? receipt
      : undefined;
  };
  /** Rows with the same key make entries that a read-back cannot tell apart. */
  const entryKey = ({
    personId,
    projectId,
    start,
    end,
    notes,
  }: SourceEntry) => {
    const choice = projectId && mapping.projects[projectId];
    return digest([
      mapping.people[personId],
      start,
      end,
      notes ?? null,
      projectId
        ? choice === CREATE
          ? { create: projectId }
          : { choice }
        : null,
    ]);
  };
  // A row that an earlier import wrote has its entry in Clockify, wherever the row stands in this file.
  const seen = new Set(
    input.entries
      .filter((entry) => writtenBefore(entry)?.hash === payloadHash(entry))
      .map(entryKey),
  );
  const ordered = [...input.entries].sort(
    (a, b) =>
      a.start.localeCompare(b.start) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const entry of ordered) {
    // Each rate that the import sets for the member would reach such an entry too.
    if (entry.start >= ratesFrom(input.readAt)) {
      skipped.push({ id: entry.id, reason: "STARTS_LATER" });
      continue;
    }
    const target = mapping.people[entry.personId];
    const person = personName.get(entry.personId) ?? entry.personId;
    if (target === SKIP) {
      skipped.push({ id: entry.id, reason: "PERSON_SKIPPED" });
      continue;
    }
    if (!target) {
      block("PERSON_UNMAPPED", `Choose a member for ${person} or skip them.`);
      continue;
    }
    if (!input.finalCheck && !userIds.has(target)) {
      block(
        "MEMBER_UNKNOWN",
        `The member chosen for ${person} is not in the workspace. Choose again.`,
      );
      continue;
    }
    const hash = payloadHash(entry);
    const receipt = writtenBefore(entry);
    if (receipt) {
      if (receipt.hash === hash) writtenEarlier++;
      else changedSinceImport++;
      skipped.push({
        id: entry.id,
        reason:
          receipt.hash === hash ? "WRITTEN_EARLIER" : "CHANGED_SINCE_IMPORT",
      });
      continue;
    }
    let project: PlannedRow["project"];
    if (entry.projectId) {
      const own = input.projectReceipts.get(entry.projectId);
      const mapped = mapping.projects[entry.projectId];
      // An import that stopped goes on in the project that it created.
      const choice =
        mapped === CREATE && own?.targetId && byId.has(own.targetId)
          ? own.targetId
          : mapped;
      const name = projectName.get(entry.projectId) ?? entry.projectId;
      if (!choice) {
        block("PROJECT_UNMAPPED", `Choose a project for ${name}.`);
        continue;
      }
      if (choice === CREATE) {
        const taken = destProjects.some((p) => fold(p.name) === fold(name));
        // A create without an answer can have made the project of this name. The import looks for it first.
        const unanswered =
          own?.state === "pending" || own?.state === "possibly-committed";
        if (taken && !unanswered)
          block(
            "PROJECT_NAME_TAKEN",
            `Clockify has a project named ${name}. Map ${name} to it.`,
          );
        createProjects.set(entry.projectId, name);
        project = { create: entry.projectId, name };
      } else {
        const found = byId.get(choice);
        if (!input.finalCheck && (!found || found.archived)) {
          block(
            "PROJECT_UNKNOWN",
            `The project chosen for ${name} is not an active Clockify project.`,
          );
          continue;
        }
        project = { id: choice };
      }
    }
    const key = entryKey(entry);
    if (seen.has(key)) {
      skipped.push({ id: entry.id, reason: "DUPLICATE_IN_SOURCE" });
      continue;
    }
    seen.add(key);
    planned.push({ entry, hash, userId: target, ...(project && { project }) });
  }
  const unplaced = planned.filter(
    ({ entry, project }) => entry.billable && !project,
  );
  if (unplaced.length) {
    const more = unplaced.length - ROWS_NAMED;
    const named = unplaced.slice(0, ROWS_NAMED).map(({ entry }) => entry.id);
    block(
      "RATE_PROJECT",
      `These rows are billable at a rate and have no project: ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}. The import can set a rate only for a member of a project. Give the rows a project or make them not billable, then read the source again.`,
    );
  }
  const costRates = planned.some((row) => (row.entry.costRateCents ?? 0) > 0);
  const plain = planned.filter((row) => !row.project);
  const states = new Map<
    string,
    {
      projectSourceId: string;
      userId: string;
      who: string;
      grouper: Grouper;
      rows: PlannedRow[][];
      latestHourly: number | null;
      latestCost: number;
      lastDate: string;
    }
  >();
  for (const row of planned) {
    if (!row.project || !row.entry.projectId) continue;
    const key = `${row.entry.projectId}|${row.entry.personId}`;
    let state = states.get(key);
    if (!state) {
      state = {
        projectSourceId: row.entry.projectId,
        userId: row.userId,
        who: `${personName.get(row.entry.personId) ?? row.entry.personId} in ${projectName.get(row.entry.projectId) ?? row.entry.projectId}`,
        grouper: new Grouper(),
        rows: [],
        latestHourly: null,
        latestCost: 0,
        lastDate: "",
      };
      states.set(key, state);
    }
    const hourly = row.entry.billable ? (row.entry.billableRateCents ?? 0) : 0;
    const cost = row.entry.costRateCents ?? 0;
    const group = state.grouper.add(row.entry.billable, hourly, cost);
    (state.rows[group] ??= []).push(row);
    if (row.entry.billable) state.latestHourly = hourly;
    state.latestCost = cost;
    if (row.entry.date > state.lastDate) state.lastDate = row.entry.date;
  }
  const streams: RateStream[] = [...states.values()]
    .sort((a, b) =>
      a.projectSourceId === b.projectSourceId
        ? a.userId.localeCompare(b.userId)
        : a.projectSourceId.localeCompare(b.projectSourceId),
    )
    .map((state) => ({
      projectSourceId: state.projectSourceId,
      userId: state.userId,
      who: state.who,
      segments: state.grouper.groups.map((group, index) => ({
        billableCents: group.hourly,
        costCents: group.cost,
        rows: state.rows[index] ?? [],
      })),
      latestHourlyCents: state.latestHourly,
      latestCostCents: state.latestCost,
      lastDate: state.lastDate,
    }));
  for (const stream of streams) {
    if (!needsRates(stream, costRates)) continue;
    const row = stream.segments.at(0)?.rows.at(0);
    const name = projectName.get(stream.projectSourceId) ?? "";
    if (row?.project && "create" in row.project)
      block(
        "RATE_MEMBER",
        `${name} has rates. Create it in Clockify, add its members, map it and preview again.`,
      );
    else if (
      row?.project &&
      "id" in row.project &&
      !byId
        .get(row.project.id)
        ?.members.some((m) => m.userId === stream.userId && m.active)
    )
      block(
        "RATE_MEMBER",
        `Add the member chosen for ${personName.get(row.entry.personId) ?? ""} to ${name} in Clockify, then preview again.`,
      );
  }
  return {
    plain,
    streams,
    costRates,
    writtenEarlier,
    changedSinceImport,
    skipped,
    blockers: [...blockers.values()],
    createProjects,
  };
}

/** The key of a project member's rates: the source project and the Clockify member. */
export function pairKey(
  stream: Pick<RateStream, "projectSourceId" | "userId">,
): string {
  return `${stream.projectSourceId}|${stream.userId}`;
}

/**
 * The source rates that a member without an own rate keeps after the import: the latest ones. When several source
 * people map to one member, the stream with the latest work wins.
 */
export function latestRates(plan: Plan): ReadonlyMap<string, MemberRates> {
  const latest = new Map<string, RateStream>();
  for (const stream of plan.streams) {
    if (!needsRates(stream, plan.costRates)) continue;
    const kept = latest.get(pairKey(stream));
    if (!kept || stream.lastDate >= kept.lastDate)
      latest.set(pairKey(stream), stream);
  }
  return new Map(
    [...latest].map(([key, stream]) => [
      key,
      {
        hourlyCents: stream.latestHourlyCents,
        costCents: stream.latestCostCents,
      },
    ]),
  );
}
