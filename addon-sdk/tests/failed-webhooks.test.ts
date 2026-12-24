import { describe, expect, it, onTestFinished } from "vitest";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { DAY, repairable, workspaceOf } from "./failed-webhooks";

const parentOrigin = "https://app.clockify.me";
const [W1, W2] = ["0000000000000000000000a1", "0000000000000000000000b2"];

/** Two workspaces of one add-on. `start` starts it anew on the same database, as an update does. */
async function open() {
  const db = createSqliteDatabase(":memory:");
  const clock = { now: 1_800_000_000_000 };
  const own = repairable("sqlite");
  let app: Awaited<ReturnType<typeof own.addon.instantiate>>;
  const handler = (request: Request) => app.fetchHandler(request);
  const first = await workspaceOf(own, W1, handler);
  const second = await workspaceOf(own, W2, handler);
  const start = async () =>
    (app = await own.addon.instantiate({
      parentOrigin,
      publicKey: first.emulator.publicKeyPem,
      db,
      now: () => clock.now,
      onError: () => undefined,
    }));
  await start();
  onTestFinished(async () => {
    await app.shutdown();
    await Promise.all([first.emulator.close(), second.emulator.close()]);
    await db.close();
  });
  await first.install();
  await second.install();
  const failed = async (workspace: typeof first) =>
    (await app.failedWebhooks(workspace.ids)).map(
      ({ payload }) => (payload as { payload: { name: string } }).payload.name,
    );
  return { ...own, clock, failed, first, second, start };
}

describe("a failed webhook", () => {
  it("runs again four days later with the repaired handler, and its job goes to waitUntil", async () => {
    const { clock, failed, first, second, start, state } = await open();
    expect([await first.send("late"), await second.send("other")]).toEqual([500, 500]);
    clock.now += 4 * DAY;
    state.broken = false;
    const app = await start();
    const tasks: Promise<unknown>[] = [];
    const waitUntil = (task: Promise<unknown>) => void tasks.push(task);
    expect(await app.replayWebhooks(first.ids, { waitUntil })).toMatchObject([
      { outcome: "done", status: 204 },
    ]);
    expect(tasks).not.toEqual([]);
    await Promise.all(tasks);
    expect(state).toMatchObject({ seen: [`${W1} late`], ran: [W1] });
    expect(await app.replayWebhooks(first.ids)).toEqual([]);
    expect([await failed(first), await failed(second)]).toEqual([[], ["other"]]);
  });

  it("goes after 30 days, at a start and when another one fails", async () => {
    const { clock, failed, first, second, start, state } = await open();
    await first.send("a");
    clock.now += 2 * DAY;
    await first.send("b");
    clock.now += 28 * DAY;
    await start();
    expect(await failed(first)).toEqual(["a", "b"]);
    clock.now += DAY;
    await start();
    expect(await failed(first)).toEqual(["b"]);
    await second.send("c");
    expect(await failed(first)).toEqual(["b"]);
    state.broken = false;
    // The delivery of 29 days ago still runs.
    expect(await (await start()).replayWebhooks(first.ids)).toMatchObject([{ outcome: "done" }]);
    expect(state.seen).toEqual([`${W1} b`]);
    clock.now += 28 * DAY;
    state.broken = true;
    await first.send("d");
    clock.now += 3 * DAY;
    await first.send("e");
    expect([await failed(first), await failed(second)]).toEqual([["d", "e"], []]);
  });
});
