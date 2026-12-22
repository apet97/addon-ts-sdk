import { listAll, userNames } from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";

/** What a feed can be limited to: a label for each project, client and person, by the ID and in the order of the labels. */
export interface Choices {
  readonly projects: ReadonlyMap<string, string>;
  readonly clients: ReadonlyMap<string, string>;
  readonly users: ReadonlyMap<string, string>;
}

const sorted = (labels: Iterable<readonly [id: string, label: string]>) =>
  new Map([...labels].sort(([, a], [, b]) => a.localeCompare(b)));

/**
 * Read the projects, clients and people of the workspace. Archived projects and people who left are among them, because
 * their time is in the reports.
 */
export async function choices(
  clockify: Pick<
    Context["actions.create"]["clockify"],
    "projects" | "clients" | "users"
  >,
): Promise<Choices> {
  const [projects, clients, users] = await Promise.all([
    listAll(clockify.projects.list),
    listAll(clockify.clients.list),
    userNames(clockify),
  ]);
  const clientNames = new Map(clients.map(({ id, name }) => [id, name]));
  const byName = Map.groupBy(projects, ({ name }) => name);
  return {
    // Clockify has no two projects with one name and one client, so the client tells two with one name apart.
    projects: sorted(
      projects.map(({ id, name, clientId }) => [
        id,
        byName.get(name)?.length === 1
          ? name
          : `${name} (${clientNames.get(clientId ?? "") ?? "no client"})`,
      ]),
    ),
    clients: sorted(clientNames),
    users: sorted(users),
  };
}
