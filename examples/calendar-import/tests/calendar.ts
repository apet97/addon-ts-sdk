import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { startTwin } from "./twin.js";

/** 2 December 2026 is a Wednesday. The week of the tests is Monday 7 to Sunday 13 December. */
export const NOW = "2026-12-02T08:00:00Z";
export const ADDRESS = "https://calendar.example.com/private-token/basic.ics";
const PAGE = "/components/calendar";

/** The lines of an event as a calendar program writes them. A time has no zone: the clock of the person shows it. */
export const event = (
  uid: string,
  title: string,
  start: string,
  end: string,
  ...more: string[]
) =>
  [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `SUMMARY:${title}`,
    `DTSTART${start.length === 8 ? ";VALUE=DATE" : ""}:${start}`,
    `DTEND${end.length === 8 ? ";VALUE=DATE" : ""}:${end}`,
    ...more,
    "END:VEVENT",
  ].join("\r\n");
export const file = (...parts: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...parts, "END:VCALENDAR", ""].join(
    "\r\n",
  );

const text = (cell: string) =>
  cell
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();

interface Entry {
  id: string;
  userId: string;
  description: string | null;
  projectId: string | null;
  taskId: string | null;
  tagIds: string[] | null;
  billable: boolean;
  timeInterval: { start: string; end: string | null };
}

/** Start the add-on for a person with a calendar, and act as this person. */
export async function open(
  t: TestContext,
  options: Parameters<typeof startTwin>[1] & { calendar?: string[] } = {},
) {
  const { calendar = [], ...rest } = options;
  const twin = await startTwin(t, { now: NOW, timeZone: "UTC", ...rest });
  const seeded = new Set(
    (twin.clock.state.entries as unknown as Entry[]).map(({ id }) => id),
  );
  const world = {
    twin,
    /** What the calendar service answers. */
    answer: (): Response | number | "no-answer" | "broken-body" =>
      new Response(file(...world.events), {
        headers: { "content-type": "text/calendar" },
      }),
    events: calendar,
    project: "",
    async page(query = "day=2026-12-09&span=week", user?: string) {
      const response = await twin.clock.sendComponent(`${PAGE}?${query}`, {
        ...(user && { user }),
      });
      const html = await response.text();
      assert.equal(response.status, 200, html);
      const [, plan = ""] =
        /<caption>Plan from[^<]*<\/caption>(.*?)<\/table>/s.exec(html) ?? [];
      const rows = [...plan.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].slice(1);
      const lines = rows.map(([, row = ""]) => {
        const [day = "", title = "", now = "", after = "", note = ""] = [
          ...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/gs),
        ].map(([, cell = ""]) => text(cell));
        const [event = "", of = "", choice = ""] = [
          "event",
          "day",
          "choice",
        ].map((name) =>
          text(
            new RegExp(`name="${name}"[^>]*value="([^"]*)"`).exec(row)?.[1] ??
              "",
          ),
        );
        /** What the button of the line sends: Leave out or Bring in. */
        const button = event ? { event, day: of, choice } : undefined;
        return { day, title, now, after, note, button };
      });
      const [, digest = ""] =
        /name="plan"[^>]*value="([^"]*)"/.exec(html) ?? [];
      return { html, text: text(html), lines, digest, query };
    },
    async press(path: string, body: object | undefined, user?: string) {
      const { status, body: answer } = await twin.call(`/actions/${path}`, {
        method: "POST",
        body: { ...body },
        ...(user && { user }),
      });
      assert.equal(status, 200, JSON.stringify(answer));
      return (answer as { message: string }).message;
    },
    /** Open the page and accept what it shows. */
    async accept(day = "2026-12-09", span = "week", user?: string) {
      const { digest } = await world.page(`day=${day}&span=${span}`, user);
      return world.press("accept", { day, span, plan: digest || "none" }, user);
    },
    /** What the person has now, without the entries that the workspace starts with. */
    entries: () =>
      (twin.clock.state.entries as unknown as Entry[]).filter(
        ({ id }) => !seeded.has(id),
      ),
    times: () =>
      world
        .entries()
        .map(
          ({ timeInterval: { start, end }, description }) =>
            `${start.slice(0, 16)} ${end?.slice(11, 16)} ${description}`,
        )
        .sort(),
    /** Change the one entry, or the first one of a day. */
    async edit(change: object, day = "") {
      const entry = world
        .entries()
        .find(({ timeInterval: { start } }) => start.startsWith(day));
      assert.ok(entry);
      const { status, body } = await twin.user(
        "PUT",
        `/time-entries/${entry.id}`,
        {
          start: entry.timeInterval.start,
          end: entry.timeInterval.end,
          description: entry.description,
          projectId: entry.projectId,
          tagIds: entry.tagIds,
          billable: entry.billable,
          ...change,
        },
      );
      assert.equal(status, 200, JSON.stringify(body));
    },
  };
  twin.outside.answer = () => world.answer();
  await world.press("connect", { address: ADDRESS });
  await twin.finished(`workdays-${twin.clock.userId}`);
  const projects = twin.clock.state.projects as unknown as {
    id: string;
    name: string;
  }[];
  world.project = projects.find(({ name }) => name === "Public Project")!.id;
  await world.press("addRule", { keyword: "Acme", project: world.project });
  return world;
}
