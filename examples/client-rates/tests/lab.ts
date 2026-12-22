import type { TestContext } from "node:test";
import { startTwin, type TwinOptions } from "./twin.js";

interface Rate {
  amount: number;
  currency?: string;
}
export interface Member {
  userId: string;
  membershipStatus?: string;
  hourlyRate?: Rate | null;
  costRate?: Rate | null;
}
export interface Project {
  id: string;
  name: string;
  clientId: string;
  public: boolean;
  billable: boolean;
  archived: boolean;
  hourlyRate?: Rate | null;
  costRate?: Rate | null;
  memberships?: Member[];
  [field: string]: unknown;
}

export const NOON = "2026-12-16T12:00:00Z";
export const EVERYBODY = "everybody";

/** An admin deactivates the person. */
export function leaves(users: { id: string }[], person: string) {
  const user = users.find(({ id }) => id === person) as unknown as {
    memberships: { membershipStatus: string }[];
  };
  for (const membership of user.memberships)
    membership.membershipStatus = "INACTIVE";
}

/** The workspace with one client, and what an admin and other people do there. */
export async function startLab(t: TestContext, options: TwinOptions = {}) {
  const twin = await startTwin(t, { now: NOON, ...options });
  const { clock, user, call } = twin;
  const state = clock.state as unknown as {
    projects: Project[];
    clients: { id: string; name: string; currencyId?: string }[];
    users: { id: string; name: string }[];
    groups: { id: string; name: string; userIds: string[] }[];
  };
  const other = state.users.find(({ id }) => id !== clock.userId)!.id;
  const done = async () => {
    await clock.advance(0);
    await twin.finished("sync").catch(() => undefined);
  };
  const press = async (path: string, body: Record<string, unknown>) => {
    const answer = await call(path, { method: "POST", body });
    await done();
    return answer;
  };
  let names = 0;
  return {
    ...twin,
    state,
    owner: clock.userId,
    other,
    done,
    press,
    client: async (name = `Client ${++names}`) =>
      (await user("POST", "/clients", { name })).body.id as string,
    project: async (clientId: string, more: Record<string, unknown> = {}) => {
      const { status, body } = await user("POST", "/projects", {
        name: `Project ${++names}`,
        clientId,
        isPublic: false,
        billable: true,
        ...more,
      });
      if (status !== 201) throw new Error(JSON.stringify(body));
      await done();
      return body.id as string;
    },
    /** A change that a person makes on the project in Clockify. */
    edit: async (id: string, changes: Record<string, unknown>) => {
      const held = state.projects.find((project) => project.id === id)!;
      const { status, body } = await user("PUT", `/projects/${id}`, {
        name: held.name,
        isPublic: held.public,
        billable: held.billable,
        ...changes,
      });
      if (status !== 200) throw new Error(JSON.stringify(body));
      await done();
    },
    setRate: (id: string, person: string, amount: number) =>
      user("PUT", `/projects/${id}/users/${person}/hourly-rate`, { amount }),
    save: (
      client: string,
      rate: number,
      person = EVERYBODY,
      since = "2026-12-16",
    ) => press("/actions/save", { client, person, rate, since }),
    /** The rate of everybody, or of one person, as Clockify holds it. */
    rate: (id: string, person?: string) => {
      const project = state.projects.find((row) => row.id === id)!;
      const place = person
        ? project.memberships?.find(({ userId }) => userId === person)
        : project;
      return place?.hourlyRate?.amount ?? 0;
    },
    /** The rows of a table on the page, as an admin reads them. */
    rows: async (caption: string) => {
      const answer = await clock.sendComponent("/components/rates");
      const html = await answer.text();
      if (answer.status !== 200) throw new Error(html);
      const found = html
        .split("<table")
        .find((part) => part.includes(`<caption>${caption}</caption>`));
      return [...(found ?? "").matchAll(/<tr>(.*?)<\/tr>/gs)]
        .slice(1)
        .map(([, row]) =>
          [...row!.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gs)].map(([, cell]) =>
            cell!
              .replace(/<[^>]+>/g, " ")
              .replace(/&#39;/g, "'")
              .replace(/\s+/g, " ")
              .trim(),
          ),
        );
    },
    /** Press "Use the client's rate" in the row of a project, or below the list. */
    use: async (id: string) => {
      const html = await (
        await clock.sendComponent("/components/rates")
      ).text();
      const found = html
        .split("<form")
        .find((part) => part.includes(`id="${id}`));
      const choice = /value="([0-9a-f]{64})"/.exec(found ?? "")?.[1];
      if (!choice) throw new Error(`The page has no button ${id}.`);
      return { choice, press: () => press("/actions/use", { choice }) };
    },
    hour: async () => {
      await twin.runSchedules();
      await done();
    },
  };
}

export const HAND = "Rates set by hand";
export const FOUND = "Rates from before the first comparison";
export const MISSING = "Rates that are missing on a project";
export const LOG = "What the add-on changed in Clockify";
export const RATES = "Rates of the clients";
