import { describe, expect, it, onTestFinished, vi } from "vitest";
import { checkbox, dropdown, dropdownMultiple, number, text } from "../src/define";
import { sql } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { installedVersions } from "./saved-settings";

const period = (...allowedValues: string[]) =>
  dropdown({ name: "Period", value: "week", allowedValues });
const days = number({ name: "Days", value: 7 });

function installation() {
  const db = createSqliteDatabase(":memory:");
  onTestFinished(() => db.close());
  return { db, ...installedVersions(db, "sqlite") };
}

describe("a saved value that an update of the add-on no longer takes", () => {
  it.each([
    {
      change: "an allowed value is gone",
      before: period("week", "year"),
      saved: "year",
      after: period("week", "month"),
      reads: "week",
      reason: "it is not one of the allowed values",
    },
    {
      change: "an item of a list is gone",
      before: dropdownMultiple({ name: "Parts", value: ["a"], allowedValues: ["a", "gone"] }),
      saved: ["a", "gone"],
      after: dropdownMultiple({ name: "Parts", value: ["a"], allowedValues: ["a", "b"] }),
      reads: ["a"],
      reason: "it holds an item that is not allowed",
    },
    {
      change: "a number is a text now",
      before: number({ name: "Limit", value: 1 }),
      saved: 98765,
      after: text({ name: "Limit", value: "none" }),
      reads: "none",
      reason: "it is not a text",
    },
    {
      change: "a text is a number now",
      before: text({ name: "Limit", value: "none" }),
      saved: "ana@example.com",
      after: number({ name: "Limit", value: 5 }),
      reads: 5,
      reason: "it is not a number",
    },
    {
      change: "a text is a checkbox now",
      before: text({ name: "Loud", value: "none" }),
      saved: "ana@example.com",
      after: checkbox({ name: "Loud", value: true }),
      reads: true,
      reason: "it is not true or false",
    },
    {
      change: "one choice is a list now",
      before: period("week", "year"),
      saved: "year",
      after: dropdownMultiple({
        name: "Periods",
        value: ["week"],
        allowedValues: ["week", "year"],
      }),
      reads: ["week"],
      reason: "it is not a list of texts",
    },
    {
      change: "fractions are gone",
      before: number({ name: "Hours", value: 8, fractions: true }),
      saved: 7.125,
      after: number({ name: "Hours", value: 8 }),
      reads: 8,
      reason: "it is not a whole number",
    },
  ])("reads the default, and the owner hears of it once: $change", async (row) => {
    const { start, workspaceId } = installation();
    const old = await start({ apiKey: row.before, days });
    expect((await old.save({ apiKey: row.saved, days: 3 })).status).toBe(204);
    expect(await old.read()).toEqual({ apiKey: row.saved, days: 3 });

    const added = text({ name: "Added", value: "new" });
    const update = await start({ apiKey: row.after, days, added });
    // The other setting keeps its value, and a new one has its default.
    expect(await update.read()).toEqual({ apiKey: row.reads, days: 3, added: "new" });
    expect(await update.read()).toEqual({ apiKey: row.reads, days: 3, added: "new" });
    expect(update.told()).toEqual([
      `The value of setting "apiKey" does not fit the manifest: ${row.reason}. Workspace ${workspaceId()} saved it. The add-on uses the default there until an admin saves another value, and it keeps the saved one.`,
    ]);
    // The report has the name of the setting, also one that looks like a secret, and not the value, which can be one.
    for (const value of [row.saved].flat().filter((item) => item !== "a"))
      expect(JSON.stringify([update.told(), update.onError.mock.calls])).not.toContain(
        String(value),
      );
  });

  it("reads the saved value again when the developer takes the change back", async () => {
    const { start } = installation();
    const old = await start({ period: period("week", "year") });
    await old.save({ period: "year" });
    const update = await start({ period: period("week", "month") });
    expect(await update.read()).toEqual({ period: "week" });
    const back = await start({ period: period("week", "year") });
    expect(await back.read()).toEqual({ period: "year" });
    expect(back.told()).toEqual([]);
  });

  it("tells the owner once, although two instances serve the add-on and one starts again", async () => {
    const { start } = installation();
    const old = await start({ period: period("week", "year") });
    await old.save({ period: "year" });
    const settings = { period: period("week", "month") };
    const [one, two] = [await start(settings), await start(settings)];
    expect(await Promise.all([one.read(), two.read()])).toEqual([
      { period: "week" },
      { period: "week" },
    ]);
    const restarted = await start(settings);
    expect(await restarted.read()).toEqual({ period: "week" });
    expect([...one.told(), ...two.told(), ...restarted.told()]).toHaveLength(1);
  });

  it.each([
    ["Clockify sends each setting", { period: "year", days: 3 }],
    ["Clockify sends the changed setting only", { days: 3 }],
  ])("stays stored when an admin saves another setting, and %s", async (_how, values) => {
    const { start } = installation();
    const old = await start({ period: period("week", "year"), days });
    await old.save({ period: "year" });
    const update = await start({ period: period("week", "month"), days });
    expect((await update.save(values)).status).toBe(204);
    expect(await update.read()).toEqual({ period: "week", days: 3 });
    expect(update.told()).toHaveLength(1);
    const back = await start({ period: period("week", "month", "year"), days });
    expect(await back.read()).toEqual({ period: "year", days: 3 });
  });

  it.each([
    ["an empty text is a number now", { field: number({ name: "Limit", value: 5 }) }, 5],
    ["the setting is gone", {}, undefined],
  ])("does not stop an admin who saves another setting: %s", async (_change, after, reads) => {
    const { start } = installation();
    const old = await start({ field: text({ name: "Limit" }), days });
    // Clockify has a space for an empty text, and sends each setting.
    await old.save({ field: " ", days: 3 });
    const update = await start({ ...after, days });
    for (const next of [4, 5]) {
      expect((await update.save({ field: " ", days: next })).status).toBe(204);
      const values = await update.read();
      expect(values).toEqual({ ...(reads && { field: reads }), days: next });
    }
    const back = await start({ field: text({ name: "Limit", value: "default" }), days });
    expect(await back.read()).toEqual({ field: "", days: 5 });
  });

  it("is told again when an update does not take a value that an admin saved later", async () => {
    const { start } = installation();
    const old = await start({ period: period("week", "year") });
    await old.save({ period: "year" });
    const update = await start({ period: period("week", "month") });
    await update.read();
    expect((await update.save({ period: "month" })).status).toBe(204);
    const next = await start({ period: period("week", "year") });
    expect(await next.read()).toEqual({ period: "week" });
    expect([update.told().length, next.told().length]).toEqual([1, 1]);
  });

  it("stays remembered for a new installation when a save of the installation before it ends late", async () => {
    const { db, start } = installation();
    const update = await start({ period: period("week", "month") });
    const { installations, settings } = update.stores;
    const remembered = () =>
      db.run(
        sql("SELECT item_key FROM clockify_addon_data WHERE collection = 'kit/unfit-settings'"),
      );
    const write = settings.save;
    vi.spyOn(settings, "save").mockImplementationOnce(async (input) => {
      const result = await write(input);
      const identity = { workspaceId: input.workspaceId, addonId: input.addonId };
      const installed = await installations.load(identity.workspaceId, identity.addonId);
      await installations.delete(identity);
      await installations.save(installed!);
      await db.run(
        sql(
          "INSERT INTO clockify_addon_data VALUES (?, ?, 'kit/unfit-settings', 'period', '1', 1, 0)",
          [identity.workspaceId, identity.addonId],
        ),
      );
      return result;
    });
    expect((await update.save({ period: "month" })).status).toBe(409);
    expect(await remembered()).toHaveLength(1);
  });
});

describe("a settings event that the add-on refuses", () => {
  const settings = { period: period("week", "month"), days, note: text({ name: "Note" }) };
  it.each([
    [{ period: "ana@example.com" }, ['"period"', "it is not one of the allowed values"]],
    [{ days: "ana@example.com" }, ['"days"', "it is not a number"]],
    [{ note: 98765, period: "ana@example.com" }, ['"period"', '"note"', "it is not a text"]],
    [{ days: 98765.5 }, ['"days"', "it is not a whole number"]],
    [{ days: 3, other: "ana@example.com" }, ['The manifest has no setting "other".']],
  ])("answers 400 and tells the owner, without the value: %j", async (values, texts) => {
    const { start, workspaceId } = installation();
    const app = await start(settings);
    const answer = await app.save(values);
    expect(answer.status).toBe(400);
    expect(app.told()).toHaveLength(1);
    for (const part of [`Workspace ${workspaceId()} sent settings`, ...texts])
      expect(app.told()[0]).toContain(part);
    const report = JSON.stringify([app.told(), app.onError.mock.calls]);
    for (const value of ["ana@example.com", "98765"]) expect(report).not.toContain(value);
    expect(await app.read()).toEqual({ period: "week", days: 7, note: "" });
  });
});
