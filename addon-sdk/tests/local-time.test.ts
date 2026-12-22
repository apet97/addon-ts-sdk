import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { entriesStartingIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import { describe, expect, it, onTestFinished } from "vitest";
import { createClockifyAesGcmTokenCodec } from "../src/clockify/clockify-installation-store";
import { component, defineAddon, json, view, type ComponentContext } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";

const base = "https://local-time.example";
const parentOrigin = "https://app.clockify.me";
const finished = (start: string, hours: number) => ({
  start,
  end: new Date(Date.parse(start) + hours * 3_600_000).toISOString().replace(".000Z", "Z"),
});

// The viewer works in New York and starts weeks on Sunday. Entries sit around local midnights.
const entries = (
  [
    ["saturday-night", finished("2026-11-08T04:30:00Z", 1)], // Sat Nov 7, 23:30: the week before
    ["sunday-early", finished("2026-11-08T06:00:00Z", 2)], // Sun Nov 8, 01:00: first day
    ["wednesday", finished("2026-11-11T15:00:00Z", 3)],
    ["saturday-late", finished("2026-11-15T04:00:00Z", 0.5)], // Sat Nov 14, 23:00: last day
    ["next-sunday", finished("2026-11-15T06:00:00Z", 1)], // Sun Nov 15, 01:00: the next week
  ] as const
).map(([description, timeInterval], index) => ({
  id: `5eed0000000000000000${String(index + 1).padStart(4, "0")}`,
  description,
  timeInterval,
}));

function weekAddon() {
  type Context = ComponentContext<"users.getCurrentUser" | "timeEntries.listForUser">;
  const total = async (ctx: Context, read: "helper" | "instants") => {
    const { settings } = await ctx.clockify.users.getCurrentUser();
    if (!settings) throw new Error("No user settings.");
    const week = localPeriod(ctx.request.query?.get("date") ?? "", {
      timeZone: settings.timeZone,
      period: "week",
      weekStart: settings.weekStart,
    });
    const found: string[] = [];
    if (read === "helper") {
      for await (const entry of entriesStartingIn(ctx.clockify.timeEntries, ctx.userId, week))
        found.push(String(entry.description));
    } else {
      // The mistake: the window's own instants as list bounds. Clockify reads them as wall-clock time in the zone
      // of the user who installed the add-on, since its token calls as that user.
      const rows = await ctx.clockify.timeEntries.listForUser({
        userId: ctx.userId,
        start: week.start,
        end: week.end,
        "page-size": 50,
      });
      found.push(...rows.map((entry) => String(entry.description)));
    }
    return json({ from: week.from, found: found.sort() });
  };
  return defineAddon({
    key: "local-time",
    name: "Local time",
    baseUrl: base,
    store: "sqlite",
    components: {
      week: component.sidebar({
        handler: () => "Week",
        views: {
          helper: view({
            path: "/api/helper",
            uses: ["users.getCurrentUser", "timeEntries.listForUser"],
            handler: (ctx) => total(ctx, "helper"),
          }),
          instants: view({
            path: "/api/instants",
            uses: ["users.getCurrentUser", "timeEntries.listForUser"],
            handler: (ctx) => total(ctx, "instants"),
          }),
        },
      }),
    },
  });
}

async function installed() {
  const addon = weekAddon();
  const { manifest } = await addon.compile();
  const emulator = emulateAddon({
    manifest,
    timeZone: "America/New_York",
    seed: { entries },
    handler: (request) => app.fetchHandler(request),
  });
  const viewer = emulator.state.users.find((user) => user.id === emulator.userId);
  if (!viewer) throw new Error("The emulator has no viewer.");
  viewer.settings = { ...(viewer.settings as object), weekStart: "SUNDAY" };
  const db = createSqliteDatabase(":memory:");
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const app = await addon.ready({
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    fetch: emulator.fetch,
    db,
    codec: createClockifyAesGcmTokenCodec(key),
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
    await db.close();
  });
  expect((await emulator.sendLifecycle("INSTALLED")).status).toBe(204);
  return emulator;
}

// The first request loads the twin's behaviour model, which takes seconds under load.
describe("a view of the viewer's local week", () => {
  it("counts exactly the entries that start in the week, by the installing user's zone and week start", async () => {
    const emulator = await installed();
    const reply = await emulator.sendFromComponent("/api/helper?date=2026-11-11");
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({
      from: "2026-11-08",
      found: ["saturday-late", "sunday-early", "wednesday"],
    });
  }, 30_000);

  it("shows in the twin that the window's own instants select a shifted week", async () => {
    const emulator = await installed();
    const reply = await emulator.sendFromComponent("/api/instants?date=2026-11-11");
    expect(reply.status).toBe(200);
    const { found } = (await reply.json()) as { found: string[] };
    expect(found).not.toContain("sunday-early");
    expect(found).toContain("next-sunday");
  }, 30_000);
});
