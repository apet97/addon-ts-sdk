type Row = Record<string, unknown> & { readonly id: string };

export interface NewPerson {
  readonly name?: string;
  /** `admin` for an admin of the workspace. A plain member without it. */
  readonly role?: "admin" | "member";
  /** The IDs of the people and the projects that this person manages. */
  readonly manages?: readonly string[];
  /** The person left the workspace: Clockify keeps the account, and the membership is over. */
  readonly left?: boolean;
}

/** The parts of the emulator that hold its people. */
interface Workspace {
  readonly workspaceId: string;
  readonly userId: string;
  readonly state: object;
}

/** The highest number of a person that each workspace had. A removed person leaves the list, and the ID stays theirs. */
const numbers = new WeakMap<object, number>();

/** Add a person to the emulator's workspace, like its second person but with a role of their own. Returns the ID. */
export function addPerson(
  { workspaceId, userId, state }: Workspace,
  { name, role, manages = [], left = false }: NewPerson = {},
): string {
  const { users, projects = [] } = state as {
    readonly users: Row[];
    readonly projects?: readonly Row[];
  };
  const unknown = manages.find((id) => ![...users, ...projects].some((row) => row.id === id));
  if (unknown !== undefined)
    throw new TypeError(
      `addPerson: no person and no project of this workspace has the ID ${JSON.stringify(unknown)}.`,
    );
  /** The role over those of the rows that this person manages, or nothing. */
  const over = (code: string, rows: readonly Row[]) => {
    const entities = rows.filter((row) => manages.includes(row.id));
    if (!entities.length) return [];
    return [{ role: code, entities: entities.map((row) => ({ id: row.id, name: row.name })) }];
  };
  const number = Math.max(users.length, numbers.get(state) ?? 0) + 1;
  numbers.set(state, number);
  // A prefix of its own, because tests give their own records IDs such as 5eed…03.
  const id = "5eed9e" + number.toString(16).padStart(18, "0");
  const roles = [
    ...(role === "admin" ? [{ role: "WORKSPACE_ADMIN" }] : []),
    ...over("PROJECT_MANAGER", projects),
    ...over("TEAM_MANAGER", users),
  ];
  users.push({
    ...structuredClone(users.find((row) => row.id !== userId) ?? users[0]),
    id,
    name: name ?? `Person ${number}`,
    email: `person-${number}@example.invalid`,
    roles,
    memberships: [
      {
        userId: id,
        targetId: workspaceId,
        membershipType: "WORKSPACE",
        membershipStatus: left ? "INACTIVE" : "ACTIVE",
        hourlyRate: null,
        costRate: null,
      },
    ],
  });
  return id;
}
