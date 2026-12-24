import {
  forEachRecord,
  listAll,
  recordOrGone,
  workspaceCurrency,
  writeOnce,
} from "@apet97/clockify-addon-sdk/define";
import { sql, type SqlStatement } from "@apet97/clockify-addon-sdk/stores/sql";
import { projectUpdate } from "@apet97/clockify115-sdk/updates";
import type { Context } from "../generated/context.js";
import {
  EVERYBODY,
  isLost,
  isOld,
  mustWrite,
  permission,
  settle,
  wantedRate,
  type ClientRate,
  type Wanted,
} from "./rules.js";
import {
  changeArrived,
  clientRates,
  dropChange,
  dropPermission,
  forgetProject,
  keptProject,
  keptProjects,
  lastRun,
  markCompared,
  noteChange,
  saveField,
  saveGaps,
  saveKnown,
  type Kept,
  type KnownProject,
  type Reason,
} from "./store.js";

type Ctx = Context["jobs.sync"];
type Project = Awaited<ReturnType<Ctx["clockify"]["projects"]["get"]>>;

/** The people, groups and currencies of the workspace, read once for each run. */
interface Workspace {
  readonly clients: ReadonlySet<string>;
  readonly people: ReadonlySet<string>;
  readonly groups: ReadonlyMap<string, readonly string[]>;
  readonly currency: (clientId: string) => string;
}

interface Write {
  readonly wanted: Wanted;
  readonly value: number;
  /** The person is not a member of the project yet. */
  readonly joins: boolean;
}

/** What the state of a project means: what to store, where to write, and which rate cannot stand where it belongs. */
interface View {
  readonly statements: readonly SqlStatement[];
  readonly writes: ReadonlyMap<string, Write>;
  readonly gaps: ReadonlyMap<string, Reason>;
}

const memberOf = (project: Project, userId: string) =>
  project.memberships?.find((member) => member.userId === userId);

const valueOf = (project: Project, userId: string) =>
  (userId === EVERYBODY ? project : memberOf(project, userId))?.hourlyRate
    ?.amount ?? 0;

/**
 * The project as it is now, and when it last left a client. Hours without a client were nobody else's, so a project that
 * gets its first client gives them to this one.
 */
function knownNow(
  project: Project,
  before: KnownProject | undefined,
  now: number,
): KnownProject {
  const clientId = project.clientId ?? "";
  return {
    name: project.name,
    clientId,
    archived: project.archived,
    movedAt:
      !before?.clientId || before.clientId === clientId
        ? (before?.movedAt ?? 0)
        : now,
  };
}

/** Everybody, and each person who is a member. Clockify lists the user groups of a project among its members. */
const placesOf = ({ memberships = [] }: Project, { groups }: Workspace) => [
  EVERYBODY,
  ...memberships.flatMap(({ userId }) =>
    userId && !groups.has(userId) ? [userId] : [],
  ),
];

const sameKnown = (a: KnownProject | undefined, b: KnownProject) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Read what stands on the project against what the add-on keeps. It changes nothing itself. */
function look(
  { workspaceId, now }: Ctx,
  workspace: Workspace,
  allRates: readonly ClientRate[],
  project: Project,
  kept: Kept,
): View {
  const known = knownNow(project, kept.known, now());
  const statements: SqlStatement[] = [];
  const writes = new Map<string, Write>();
  const gaps = new Map<string, Reason>();
  if (!sameKnown(kept.known, known))
    statements.push(saveKnown(workspaceId, project.id, known));
  for (const [userId, sent] of kept.sent)
    if (isLost(valueOf(project, userId), sent, now()))
      statements.push(dropChange(workspaceId, sent.id));
  for (const [userId, sent] of kept.joins)
    if (memberOf(project, userId))
      statements.push(changeArrived(workspaceId, sent.id));
    else if (isOld(sent, now()))
      statements.push(dropChange(workspaceId, sent.id));
  if (project.archived) {
    // A permission is for the project as the admin saw it. It must not wait until the project is active again.
    for (const [userId, { allowed }] of kept.fields)
      if (allowed !== null)
        statements.push(
          dropPermission(workspaceId, project.id, userId, allowed),
        );
    return { statements, writes, gaps };
  }
  const rates = allRates.filter(({ clientId }) => clientId === known.clientId);
  for (const userId of new Set([
    ...placesOf(project, workspace),
    ...rates.map((rate) => rate.userId),
    ...kept.fields.keys(),
    ...kept.sent.keys(),
  ])) {
    const wanted = wantedRate(rates, userId, known.movedAt, now());
    const value = valueOf(project, userId);
    const before = kept.fields.get(userId);
    const sent = kept.sent.get(userId);
    const { field, arrived } = settle(value, before, sent, wanted);
    if (
      field?.owner !== before?.owner ||
      field?.amount !== before?.amount ||
      field?.since !== before?.since
    )
      statements.push(
        saveField(
          workspaceId,
          project.id,
          userId,
          field,
          workspace.currency(known.clientId),
        ),
      );
    if (arrived) statements.push(changeArrived(workspaceId, sent!.id));
    const allowed =
      before?.allowed === permission(known.clientId, value, wanted);
    if (before?.allowed && (!allowed || field?.owner === "addon"))
      statements.push(
        dropPermission(workspaceId, project.id, userId, before.allowed),
      );
    if (!mustWrite(value, field, wanted, allowed)) continue;
    const joins = userId !== EVERYBODY && !memberOf(project, userId);
    if (joins || wanted.amount > 0) {
      if (userId !== EVERYBODY && !workspace.people.has(userId)) continue;
    }
    if (joins && !project.public) {
      const reached = project.memberships?.some((member) =>
        workspace.groups.get(member.userId ?? "")?.includes(userId),
      );
      if (reached) gaps.set(userId, "group");
      continue;
    }
    writes.set(userId, { wanted, value, joins });
  }
  return { statements, writes, gaps };
}

/** Send one rate. Everything else on the project goes back as it was read. */
function send(
  { clockify }: Ctx,
  project: Project,
  userId: string,
  { amount, since: from }: Pick<Wanted, "amount" | "since">,
) {
  const projectId = project.id;
  const since = new Date(from).toISOString().replace(/\.\d+Z$/, "Z");
  return userId === EVERYBODY
    ? clockify.projects.update({
        projectId,
        body: projectUpdate.body(project, { hourlyRate: { amount, since } }),
      })
    : clockify.projects.updateUserHourlyRate({
        projectId,
        userId,
        body: { amount, since },
      });
}

/** How far the add-on's clock may be ahead of Clockify's when an answer has no date. */
const MARGIN_MS = 60_000;

/** Whether Clockify refused to show the project, and not only failed to answer. */
const isRefusal = (status: number | undefined) =>
  status !== undefined &&
  status >= 400 &&
  status < 500 &&
  status !== 408 &&
  status !== 429;

/**
 * Make the person a member, so that they can have a rate. The rate follows in a request of its own: Clockify changes no
 * logged time for a rate that comes with the list of members.
 */
async function join(
  ctx: Ctx,
  workspace: Workspace,
  projectId: string,
  userId: string,
): Promise<Reason | undefined> {
  const { workspaceId, db, clockify } = ctx;
  let id = "";
  const result = await writeOnce(
    () =>
      clockify.projects.setMembers({
        projectId,
        body: { userIds: [userId], remove: false },
      }),
    {
      read: async () => {
        const project = await clockify.projects.get({ projectId });
        const kept = await keptProject(db, workspaceId, projectId);
        const rates = await clientRates(db, workspaceId);
        const write = look(ctx, workspace, rates, project, kept).writes.get(
          userId,
        );
        if (!write?.joins) return undefined;
        id = crypto.randomUUID();
        const currency = workspace.currency(project.clientId ?? "");
        await ctx.fencedAtomic(
          noteChange(workspaceId, project, userId, {
            id,
            at: ctx.now(),
            before: 0,
            beforeCurrency: currency,
            amount: 0,
            since: write.wanted.since,
            currency,
            joins: true,
          }),
        );
        return project;
      },
      readBack: async () => {
        const project = await clockify.projects.get({ projectId });
        return memberOf(project, userId) ? project : undefined;
      },
    },
  );
  if (result.status === "not-needed") return undefined;
  if (result.status === "unresolved") return "unanswered";
  const applied = result.status === "applied";
  await ctx.fencedAtomic([
    applied ? changeArrived(workspaceId, id) : dropChange(workspaceId, id),
  ]);
  if (applied) return undefined;
  return result.status === "refused" ? "refused" : "unanswered";
}

/**
 * Put one rate on the project. It reads the project directly before each send, and notes the write before it goes out,
 * so that the next run knows its own rate also when the answer gets lost. The rate counts as the add-on's only when
 * Clockify shows it.
 */
async function put(
  ctx: Ctx,
  workspace: Workspace,
  projectId: string,
  userId: string,
): Promise<Reason | undefined> {
  const { workspaceId, db, clockify } = ctx;
  let changeId = "";
  let currency = "";
  let write: Write | undefined;
  let clockifyNow = 0;
  const result = await writeOnce(
    (project: Project) => {
      const { amount, since } = write!.wanted;
      // Clockify refuses a rate that counts from the future, and the add-on's own clock may be ahead.
      return send(ctx, project, userId, {
        amount,
        since: Math.min(since, clockifyNow),
      });
    },
    {
      read: async () => {
        const { data: project, rawResponse } = await clockify.projects
          .get({ projectId })
          .withRawResponse();
        clockifyNow =
          Date.parse(rawResponse.headers.get("date") ?? "") ||
          ctx.now() - MARGIN_MS;
        const kept = await keptProject(db, workspaceId, projectId);
        const rates = await clientRates(db, workspaceId);
        const view = look(ctx, workspace, rates, project, kept);
        write = view.writes.get(userId);
        // Somebody took the person out again. The next run makes them a member once more.
        if (write?.joins) write = undefined;
        currency = workspace.currency(project.clientId ?? "");
        const statements = [...view.statements];
        if (write) {
          changeId = crypto.randomUUID();
          statements.push(
            ...noteChange(workspaceId, project, userId, {
              id: changeId,
              at: ctx.now(),
              before: write.value,
              beforeCurrency: kept.fields.get(userId)?.currency ?? currency,
              amount: write.wanted.amount,
              since: write.wanted.since,
              currency,
              joins: false,
            }),
          );
        }
        if (statements.length) await ctx.fencedAtomic(statements);
        return write && project;
      },
      readBack: async () => {
        const project = await clockify.projects.get({ projectId });
        // When only the day changes, the project does not tell whether the write arrived.
        return write!.value !== write!.wanted.amount &&
          valueOf(project, userId) === write!.wanted.amount
          ? project
          : undefined;
      },
    },
  );
  if (result.status === "not-needed") return undefined;
  const { amount, since } = write!.wanted;
  if (result.status === "applied") {
    if (valueOf(result.value, userId) !== amount) return "unanswered";
    await ctx.fencedAtomic([
      saveField(
        workspaceId,
        projectId,
        userId,
        amount ? { owner: "addon", amount, since } : undefined,
        currency,
      ),
      sql(
        "UPDATE fields SET allowed = NULL WHERE workspace_id = ? AND project_id = ? AND user_id = ?",
        [workspaceId, projectId, userId],
      ),
      changeArrived(workspaceId, changeId),
    ]);
    return undefined;
  }
  // Only a write without an answer can still arrive.
  if (result.status !== "unresolved")
    await ctx.fencedAtomic([dropChange(workspaceId, changeId)]);
  return result.status === "refused" ? "refused" : "unanswered";
}

async function readWorkspace(ctx: Ctx): Promise<Workspace> {
  const { clockify } = ctx;
  const [clients, users, groups, standard] = await Promise.all([
    listAll(clockify.clients.list),
    listAll(clockify.users.list, { status: "ACTIVE", "include-roles": false }),
    listAll(clockify.userGroups.list),
    workspaceCurrency(clockify),
  ]);
  const currencies = new Map(
    clients.map((client) => [client.id, client.currencyCode]),
  );
  return {
    clients: new Set(clients.map(({ id }) => id)),
    people: new Set(users.map(({ id }) => id)),
    groups: new Map(groups.map(({ id, userIds }) => [id ?? "", userIds ?? []])),
    currency: (clientId) => currencies.get(clientId) ?? standard,
  };
}

const sameGaps = (
  a: ReadonlyMap<string, Reason>,
  b: ReadonlyMap<string, Reason>,
) => a.size === b.size && [...b].every(([id, reason]) => a.get(id) === reason);

/** Forget the rates of a client that is deleted. */
async function forgetClient(ctx: Ctx, clientId: string) {
  if (await recordOrGone(() => ctx.clockify.clients.get({ clientId }))) return;
  await ctx.fencedAtomic([
    sql("DELETE FROM client_rates WHERE workspace_id = ? AND client_id = ?", [
      ctx.workspaceId,
      clientId,
    ]),
  ]);
}

/** Compare each project with the rates of its client, and write what is missing. Safe to repeat. */
export async function syncProjects(ctx: Ctx): Promise<void> {
  const { workspaceId, db, clockify } = ctx;
  const startedAt = ctx.now();
  const rates = await clientRates(db, workspaceId);
  const kept = await keptProjects(db, workspaceId);
  if (!rates.length && !kept.size) return;
  const { compared } = await lastRun(db, workspaceId);
  const workspace = await readWorkspace(ctx);
  const projects = await listAll(clockify.projects.list);

  const visit = async (projectId: string, name: string) => {
    try {
      const project = await recordOrGone(() =>
        clockify.projects.get({ projectId }),
      );
      if (!project)
        return await ctx.fencedAtomic(forgetProject(workspaceId, projectId));
      const view = look(
        ctx,
        workspace,
        await clientRates(db, workspaceId),
        project,
        await keptProject(db, workspaceId, projectId),
      );
      if (view.statements.length) await ctx.fencedAtomic(view.statements);
      const gaps = new Map(view.gaps);
      for (const [userId, { joins }] of view.writes) {
        const reason =
          (joins && (await join(ctx, workspace, projectId, userId))) ||
          (await put(ctx, workspace, projectId, userId));
        if (reason) gaps.set(userId, reason);
      }
      return await ctx.fencedAtomic(
        saveGaps(workspaceId, projectId, project.name, gaps),
      );
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      await ctx.fencedAtomic(
        saveGaps(
          workspaceId,
          projectId,
          name,
          new Map([[EVERYBODY, isRefusal(status) ? "refused" : "unanswered"]]),
        ),
      );
      throw error;
    }
  };

  // Keep the client of every project first, so that a move shows also when its project fails below. The first comparison
  // also keeps the rates that stand there. A project that comes later has no rate but one that a person set.
  const known = projects.flatMap((project) => {
    const before = kept.get(project.id)?.known;
    const now = knownNow(project, before, startedAt);
    if (sameKnown(before, now)) return [];
    const places = compared ? [] : placesOf(project, workspace);
    return [
      saveKnown(workspaceId, project.id, now),
      ...places.flatMap((userId) => {
        const amount = valueOf(project, userId);
        return amount
          ? [
              saveField(
                workspaceId,
                project.id,
                userId,
                { owner: "found", amount, since: null },
                workspace.currency(now.clientId),
              ),
            ]
          : [];
      }),
    ];
  });
  if (!compared) known.push(markCompared(workspaceId));
  if (known.length) await ctx.fencedAtomic(known);
  const current = await keptProjects(db, workspaceId);
  const listed = new Set(projects.map(({ id }) => id));
  const due = projects.filter((project) => {
    const own = current.get(project.id)!;
    const view = look(ctx, workspace, rates, project, own);
    return (
      view.statements.length > 0 ||
      view.writes.size > 0 ||
      !sameGaps(own.gaps, view.gaps)
    );
  });
  // What a list does not hold is deleted, or the list moved while it was read. So ask for each one.
  const unlisted = [...current].filter(([id]) => !listed.has(id));
  const lost = new Set(rates.map(({ clientId }) => clientId));
  for (const id of workspace.clients) lost.delete(id);
  await forEachRecord(
    [
      ...due.map(
        ({ id, name }) =>
          () =>
            visit(id, name),
      ),
      ...unlisted.map(
        ([id, { known: before }]) =>
          () =>
            visit(id, before?.name ?? id),
      ),
      ...[...lost].map((clientId) => () => forgetClient(ctx, clientId)),
    ],
    (work: () => Promise<unknown>) => work(),
  );
}
