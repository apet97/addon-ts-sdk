import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateFromSpec } from "create-clockify-addon";
import { expect, it, onTestFinished } from "vitest";

it("tells once that the values saved under the old ID of a setting are not read", async () => {
  const directory = await mkdtemp(join(tmpdir(), "renamed-setting-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const generate = async (settings: Record<string, object>) => {
    const { kept } = await generateFromSpec({
      directory,
      spec: {
        specVersion: 2,
        key: "renamed-setting",
        name: "Renamed setting",
        description: "Has a limit.",
        runtime: "node",
        store: "sqlite",
        settings: {
          kind: "managed",
          tabs: [
            {
              id: "general",
              name: "General",
              settings: Object.entries(settings).map(([id, field]) => ({ id, ...field })),
            },
          ],
        },
      } as never,
    });
    return kept;
  };
  const hours = { type: "NUMBER", name: "Daily hours", value: 8 };
  const note = { type: "TXT", name: "Note", value: "" };
  expect(await generate({ limit: hours })).toEqual([]);
  expect(await generate({ dailyLimit: hours })).toEqual([
    {
      item: "setting limit",
      message: expect.stringMatching(/starts with its default in every workspace.*keep the ID/),
    },
  ]);
  expect(await generate({ dailyLimit: hours })).toEqual([]);
  // A new name, a new setting, one of another type and a setting that goes are no rename.
  expect(await generate({ dailyLimit: { ...hours, name: "Hours" }, note })).toEqual([]);
  expect(await generate({ note })).toEqual([]);
  expect(await generate({ dailyLimit: hours })).toEqual([]);
});
