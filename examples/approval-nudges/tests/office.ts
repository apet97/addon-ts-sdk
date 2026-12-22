import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type {
  OutsideAnswer,
  OutsideCall,
} from "@apet97/clockify-addon-sdk/testing";
import { startTwin, type TwinOptions } from "./twin.js";

const WORKSPACE = "000000000000000000000001";
/** The owner of the emulated workspace. */
export const OWNER = "000000000000000000000002";
/** The other user of it. The timesheet of the last week is open there from the start. */
export const OTHER = "0000000000000000000000b2";
export const POLICY = "000000000000000000000f01";
export const id = (number: number) => `${number}`.padStart(24, "a");

/** An active person of the seed: the name alone, or more fields. */
export const person = (number: number, fields: object = {}) => ({
  id: id(number),
  name: `Person ${number}`,
  email: `person${number}@example.com`,
  status: "ACTIVE",
  settings: { timeZone: "UTC", weekStart: "MONDAY" },
  roles: [],
  memberships: [
    {
      targetId: WORKSPACE,
      membershipType: "WORKSPACE",
      membershipStatus: "ACTIVE",
    },
  ],
  ...fields,
});

/**
 * The role of a team manager who got the team through a user group. No recording shows it in the list of people, so the
 * kit then asks Clockify for the managers of each person.
 */
export const managerByGroup = (...team: string[]) => ({
  role: "TEAM_MANAGER",
  entities: team.map((userId) => ({
    id: userId,
    source: { id: "000000000000000000000d01", type: "USER_GROUP" },
  })),
});

/** An approved day off, or more days, in UTC. */
export const timeOff = (
  number: number,
  userId: string,
  from: string,
  through = from,
  statusType = "APPROVED",
) => ({
  id: `${number}`.padStart(24, "d"),
  policyId: POLICY,
  timeUnit: "DAYS",
  userId,
  status: { statusType },
  timeOffPeriod: {
    period: { start: `${from}T00:00:00Z`, end: `${through}T23:59:59Z` },
    halfDay: false,
  },
});

/** An open request for the approval of a week in UTC. */
export const timesheet = (
  number: number,
  userId: string,
  from: string,
  through: string,
) => ({
  id: `${number}`.padStart(24, "e"),
  dateRange: { start: `${from}T00:00:00Z`, end: `${through}T23:59:59Z` },
  owner: { userId, timeZone: "UTC", startOfWeek: "MONDAY" },
  status: { state: "PENDING" },
  type: "TIMESHEET",
});

/**
 * A Slack that has an account for the email address of each person of the emulated workspace, but for none at
 * nowhere.example. It keeps each message, and takes only its own token.
 */
export function openSlack({ state }: { readonly state: object }) {
  const { users, entries } = state as {
    users: readonly { readonly id: string; readonly email: string }[];
    entries: unknown[];
  };
  // The emulator lists a request for approval only when each entry of its week has a project and no tag.
  entries.length = 0;
  /** The people whom Slack got a message for, in this order, with the text. */
  const messages: { readonly to: string; readonly text: string }[] = [];
  const slack = {
    messages,
    token: "xoxb-1",
    /** What Slack answers to a message. A test replaces it. */
    answer: (() => Response.json({ ok: true })) as (
      to: string,
    ) => OutsideAnswer | Promise<OutsideAnswer>,
    receive({ path, headers, body }: OutsideCall) {
      const { pathname, searchParams } = new URL(path, "https://slack.com");
      if (headers.get("authorization") !== `Bearer ${slack.token}`)
        return Response.json({ ok: false, error: "invalid_auth" });
      if (pathname.endsWith("/auth.test")) return Response.json({ ok: true });
      if (pathname.endsWith("/users.lookupByEmail")) {
        const user = users.find(
          ({ email }) =>
            email === searchParams.get("email") &&
            !email.endsWith("@nowhere.example"),
        );
        return Response.json(
          user
            ? { ok: true, user: { id: user.id } }
            : { ok: false, error: "users_not_found" },
        );
      }
      const { channel, text } = JSON.parse(body) as {
        channel: string;
        text: string;
      };
      messages.push({ to: channel, text });
      return slack.answer(channel);
    },
  };
  return slack;
}

/** Start the add-on with a saved token. */
export async function startOffice(
  t: TestContext,
  options: TwinOptions & { token?: boolean },
) {
  const { token = true, ...rest } = options;
  const twin = await startTwin(t, { now: "2026-12-21T08:50:00Z", ...rest });
  const slack = openSlack(twin.clock);
  twin.outside.answer = slack.receive;
  if (token) {
    const saved = await twin.call("/actions/connect", {
      method: "POST",
      body: { token: slack.token },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
  }
  return {
    ...twin,
    slack,
    /** Run the job at some instants, and give the results. */
    async runs(...times: string[]) {
      const results = [];
      for (const at of times)
        results.push(...(await twin.runSchedules({ at })));
      return results;
    },
    /** The reasons in the tab by "day person", and the whole text. */
    async tab() {
      const { status, body } = await twin.call("/components/reminders");
      assert.equal(status, 200, String(body));
      const plain = (markup: string) =>
        markup
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      const cells = (row: string) =>
        [...row.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gs)].map((cell) =>
          plain(cell[1]!),
        );
      const rows = [...String(body).matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map(
        (row) => cells(row[1]!),
      );
      return {
        markup: String(body),
        text: plain(String(body)),
        reasons: Object.fromEntries(
          rows
            .slice(1)
            .map(([day, name, reason]) => [`${day} ${name}`, reason]),
        ),
      };
    },
  };
}
