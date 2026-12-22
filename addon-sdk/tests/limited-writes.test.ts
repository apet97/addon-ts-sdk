import { describe, expect, it } from "vitest";
import { limitedSettings } from "../src/testing";

const settings = {
  tabs: [
    {
      id: "general",
      name: "General",
      settings: [
        { id: "text", name: "Text", type: "TXT", value: " " },
        { id: "link", name: "Link", type: "LINK", value: "https://a.example" },
        { id: "hours", name: "Hours", type: "NUMBER", value: 8 },
        { id: "on", name: "On", type: "CHECKBOX", value: true },
      ],
      groups: [
        {
          id: "more",
          title: "More",
          settings: [
            {
              id: "one",
              name: "One",
              type: "DROPDOWN_SINGLE",
              value: "a",
              allowedValues: ["a", "b"],
            },
            {
              id: "many",
              name: "Many",
              type: "DROPDOWN_MULTIPLE",
              value: ["b"],
              allowedValues: ["a", "b"],
            },
            { id: "person", name: "Person", type: "USER_DROPDOWN_SINGLE", value: "installer" },
            { id: "fixed", name: "Fixed", type: "TXT", value: "x", readOnly: true },
          ],
        },
      ],
    },
  ],
};
const url = "https://api.clockify.me/api/v1/workspaces/5eed/tags";
const write = { method: "POST", headers: { "X-Addon-Token": "token" } };

/** An emulator whose add-on does `work` when it hears of saved settings, and answers what `work` returns. */
function emulator(work: (send: typeof fetch, event: number) => Promise<number>) {
  const events: Record<string, unknown>[] = [];
  const clock = {
    fetch: (() => Promise.resolve(Response.json({}))) as typeof fetch,
    async sendLifecycle(_type: string, data: { settings: { id: string; value: unknown }[] }) {
      events.push(Object.fromEntries(data.settings.map(({ id, value }) => [id, value])));
      return new Response(null, { status: await work(clock.fetch, events.length) });
    },
  };
  return { events, limited: limitedSettings(clock as never, settings) };
}

describe("limitedSettings", () => {
  it("saves two other values of each setting that needs no person, and then the declared ones", async () => {
    const { events, limited } = emulator(() => Promise.resolve(204));
    expect(await limited.lost()).toEqual([]);
    expect(events).toEqual([
      {
        text: "Sample 1",
        link: "https://example.com/1",
        hours: 9,
        on: false,
        one: "b",
        many: ["a"],
      },
      {
        text: "Sample 2",
        link: "https://example.com/2",
        hours: 10,
        on: true,
        one: "a",
        many: ["b"],
      },
      { text: " ", link: "https://a.example", hours: 8, on: true, one: "a", many: ["b"] },
    ]);
    expect(limited.refused).toBe(false);
  });

  it("refuses the first write of each kind in the second event, and names the one that does not come again", async () => {
    const answers: number[] = [];
    const [first, second] = ["5eed0000000000000000000a", "5eed0000000000000000000b"];
    const { limited } = emulator(async (send, event) => {
      const answer = async (path = "", method = "POST") =>
        answers.push((await send(url + path, { ...write, method })).status);
      await answer();
      if (event !== 2) return 204;
      for (const id of [first, first, second]) await answer(`/${id}`, "PUT");
      return 204;
    });
    expect(await limited.lost()).toEqual([
      "The handler of SETTINGS_UPDATED never sent POST /tags again after Clockify refused it once for its rate limit " +
        "(HTTP 429). Let it start a job with ctx.jobs.start, and send each write there with writeOnce, which waits and " +
        "sends it again.",
    ]);
    // The first event, the four requests of the second one, and the third event.
    expect(answers).toEqual([200, 429, 429, 200, 200, 200]);
    expect(limited.refused).toBe(true);
  });

  it("names a new record that never came, although another one on the same path did", async () => {
    for (const again of [false, true]) {
      const { limited } = emulator(async (send, event) => {
        for (const name of again ? ["first", "first", "second"] : ["first", "second"])
          await send(url, {
            method: "POST",
            headers: { ...write.headers, "Content-Type": "application/json" },
            body: JSON.stringify({ name: `${name} ${event}` }),
          });
        return 204;
      });
      expect(await limited.lost(), String(again)).toHaveLength(again ? 0 : 1);
    }
  });

  it("lets a scheduled job repair a write, but not one of an event that failed", async () => {
    for (const status of [204, 500]) {
      let send!: typeof fetch;
      const { limited } = emulator(async (fetch, event) => {
        send = fetch;
        if (event !== 2) return 204;
        await fetch(url, write);
        return status;
      });
      const lost = await limited.lost({ later: () => send(url, write) });
      expect(lost, String(status)).toHaveLength(status === 204 ? 0 : 1);
    }
  });

  it("does not limit a read, a report or a person, nor an add-on that takes none of the values", async () => {
    const statuses: number[] = [];
    const { limited } = emulator(async (send) => {
      statuses.push(
        (await send(url, { ...write, method: "GET" })).status,
        (await send("https://reports.api.clockify.me/v1/workspaces/5eed/reports/summary", write))
          .status,
        (await send(url, { method: "POST" })).status,
      );
      return 204;
    });
    expect(await limited.lost()).toEqual([]);
    expect(new Set(statuses)).toEqual(new Set([200]));
    const refusing = emulator(() => Promise.resolve(500));
    expect(await refusing.limited.lost()).toEqual([]);
    // It gets the declared values back all the same.
    expect(refusing.events.map(({ hours }) => hours)).toEqual([9, 8]);
  });
});
