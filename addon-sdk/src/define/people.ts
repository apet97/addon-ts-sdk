import { listAll } from "./reports";

/** A person of the workspace, with the fields that a message to them needs. */
export interface Person {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

/** Who manages a project or a person. */
export interface Managers {
  /** Never empty: without a manager it holds the owner and the admins of the workspace. */
  readonly people: readonly Person[];
  /** Whether the owner and the admins stand in, because Clockify names no active manager. */
  readonly standIn: boolean;
}

type UserRow = {
  readonly id: string;
  readonly name?: string | null;
  readonly email?: string | null;
  readonly status?: string;
  readonly roles?: unknown;
};
type UserLister = { readonly users: { list(request: never): PromiseLike<readonly UserRow[]> } };
type ManagerReader = UserLister & {
  readonly users: { findUserTeamManagers(request: never): PromiseLike<readonly UserRow[]> };
};
type Role = { readonly role?: unknown; readonly entities?: unknown };

/** Clockify's codes for the owner and an admin in a user's `roles`. */
const ADMIN_ROLES: ReadonlySet<unknown> = new Set(["WORKSPACE_OWN", "WORKSPACE_ADMIN"]);

function rolesOf({ roles }: { readonly roles?: unknown }): readonly Role[] {
  // Clockify's list gives everybody a list of roles, empty for most, and leaves `roles` out when nobody asked for it.
  if (!Array.isArray(roles))
    throw new Error('A person without `roles`: read users.list with "include-roles": true.');
  return roles as Role[];
}

/**
 * Whether a person of `users.list` is the owner or an admin of the workspace. The list calls the owner WORKSPACE_OWN,
 * while the claims of a viewer say OWNER: for the person who uses the page, ask `isAdmin(ctx)`. Read the list with
 * `"include-roles": true`. A person without `roles` throws, because "no admin" would be a guess.
 */
export const isWorkspaceAdmin = (user: { readonly roles?: unknown }): boolean =>
  rolesOf(user).some(({ role }) => ADMIN_ROLES.has(role));

/**
 * Who holds a role for a project or a person, by its ID. Undefined when the list has this role in another form than
 * `entities: [{ id, source: null }]`: then it does not say for whom somebody holds it.
 */
function holders(
  everyone: readonly UserRow[],
  code: "PROJECT_MANAGER" | "TEAM_MANAGER",
): ReadonlyMap<string, readonly UserRow[]> | undefined {
  const found = new Map<string, UserRow[]>();
  for (const user of everyone)
    for (const { role, entities } of rolesOf(user)) {
      if (role !== code) continue;
      if (!Array.isArray(entities)) return undefined;
      for (const entity of entities as ({ id?: unknown; source?: unknown } | null)[]) {
        if (typeof entity?.id !== "string" || entity.source) return undefined;
        const holding = found.get(entity.id) ?? [];
        if (!holding.includes(user)) found.set(entity.id, [...holding, user]);
      }
    }
  return found;
}
const active = (user: UserRow) => user.status !== "INACTIVE";

function person({ id, name, email }: UserRow): Person {
  return { id, name: name || email || id, email: email ?? "" };
}

function managers(found: readonly UserRow[], everyone: readonly UserRow[]): Managers {
  if (found.length) return { people: found.map(person), standIn: false };
  const admins = everyone.filter(isWorkspaceAdmin);
  if (!admins.length) throw new Error("Clockify named no owner or admin of the workspace.");
  return { people: admins.map(person), standIn: true };
}

/** The people who are active in the workspace now, with their roles. */
const activeUsers = async (clockify: UserLister) =>
  (
    await listAll(
      clockify.users.list as (request: {
        status: string;
        "include-roles": boolean;
      }) => PromiseLike<readonly UserRow[]>,
      { status: "ACTIVE", "include-roles": true },
    )
  ).filter(active);

/**
 * Who manages each project (`users.list` in `uses`): `const managersOf = await projectManagers(ctx.clockify)`, then
 * `managersOf(projectId)`. It reads the people once, so ask for as many projects as you like. The managers are the
 * active people whose role "project manager" names the project. For a project without one, and for a project ID that
 * nobody manages, the owner and the admins stand in and `standIn` is true, so a message always has a receiver.
 *
 * No recording shows the projects of the role: the official API text says that the list has them, and the emulator gives
 * them as `entities: [{ id, name }]`. A role in another form throws, because "nobody manages it" would be a guess.
 */
export async function projectManagers(
  clockify: UserLister,
): Promise<(projectId: string) => Managers> {
  const everyone = await activeUsers(clockify);
  const projects = holders(everyone, "PROJECT_MANAGER");
  if (!projects)
    throw new Error(
      "Clockify's user list has a project manager without the projects of the role, so it does not say who manages a project.",
    );
  return (projectId) => managers(projects.get(projectId) ?? [], everyone);
}

/**
 * Who manages a person (`users.list` and `users.findUserTeamManagers` in `uses`):
 * `const managersOf = await teamManagers(ctx.clockify)`, then `await managersOf(userId)`. It reads the people once, so ask
 * for as many people as you like. The managers are the active people whose role "team manager" names the person; a person
 * can have several. For a person without one the owner and the admins stand in and `standIn` is true.
 *
 * The list names the people of each team manager (measured). No recording shows it after somebody got the role for a user
 * group: when a team comes in another form, each call asks Clockify who manages this person.
 */
export async function teamManagers(
  clockify: ManagerReader,
): Promise<(userId: string) => Promise<Managers>> {
  const everyone = await activeUsers(clockify);
  const teams = holders(everyone, "TEAM_MANAGER");
  const present = new Set(everyone.map((user) => user.id));
  return async (userId) => {
    if (teams) return managers(teams.get(userId) ?? [], everyone);
    const found = await listAll(
      clockify.users.findUserTeamManagers as (request: {
        userId: string;
      }) => PromiseLike<readonly UserRow[]>,
      { userId },
    );
    return managers(
      found.filter((user) => present.has(user.id)),
      everyone,
    );
  };
}

/**
 * A name for each person that no other person of the list has. Two people called Ana Lee become
 * "Ana Lee (ana@a.example)" and "Ana Lee (ana@b.example)", so a table grouped by name never adds up two people.
 * For a list of people that a handler has read already. `userNames(ctx.clockify)` reads the list itself.
 */
export function distinctNames(users: readonly UserRow[]): Map<string, string> {
  const count = (labels: readonly string[]) => {
    const seen = new Map<string, number>();
    for (const label of labels) seen.set(label, (seen.get(label) ?? 0) + 1);
    return (label: string) => (seen.get(label) ?? 0) > 1;
  };
  const plain = users.map((user) => person(user).name);
  const shared = count(plain);
  const named = users.map(({ id, email }, index) => {
    const name = plain[index] ?? id;
    return shared(name) ? `${name} (${email || id})` : name;
  });
  const still = count(named);
  return new Map(
    users.map(({ id }, index) => {
      const name = named[index] ?? id;
      return [id, still(name) ? `${plain[index] ?? id} (${id})` : name];
    }),
  );
}
