import { teamManagers } from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";

type Remind = Pick<Context["jobs.remind"], "clockify" | "storage">;

/** The managers that Clockify named one person at a time on this Wednesday, by the ID of the person. */
type Asked = {
  readonly wednesday: string;
  readonly managers: Readonly<Record<string, readonly string[]>>;
};

/** One run stays below the 1,000 database queries that Cloudflare allows, and each request to Clockify is one. */
const PEOPLE = 300;

/**
 * The team managers of a person. Where Clockify's list of people does not say whom a manager has, the kit asks for one
 * person at a time. A run then asks for some of them and keeps the answers, so the next runs of this Wednesday ask for
 * the others. `of` gives undefined for a person who waits for a later run.
 */
export async function teams({ clockify, storage }: Remind, wednesday: string) {
  const kept = (await storage.get<Asked>("job", "managers"))?.value;
  const managers = new Map(
    kept?.wednesday === wednesday ? Object.entries(kept.managers) : [],
  );
  const before = managers.size;
  let requests = 0;
  const { list, findUserTeamManagers } = clockify.users;
  const managersOf = await teamManagers({
    users: {
      list,
      findUserTeamManagers: (
        ...request: Parameters<typeof findUserTeamManagers>
      ) => {
        requests++;
        return findUserTeamManagers(...request);
      },
    },
  });
  return {
    async of(userId: string): Promise<readonly string[] | undefined> {
      const known = managers.get(userId);
      if (known) return known;
      if (requests >= PEOPLE) return undefined;
      const already = requests;
      const { people, standIn } = await managersOf(userId);
      const ids = standIn ? [] : people.map(({ id }) => id);
      if (requests > already) managers.set(userId, ids);
      return ids;
    },
    async keep(): Promise<void> {
      if (managers.size > before)
        await storage.put<Asked>("job", "managers", {
          wednesday,
          managers: Object.fromEntries(managers),
        });
    },
  };
}
