import { readFileSync } from "node:fs";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { expect, it } from "vitest";
import { defineAddon } from "../src/define";

// The tests of an add-on meet these records. A new version of the testkit can change them.
it("offline-test.md lists the records that the emulated workspace starts with", async () => {
  const page = readFileSync(
    new URL("../../create-clockify-addon/skill/references/offline-test.md", import.meta.url),
    "utf8",
  );
  const addon = defineAddon({
    key: "default-world",
    name: "Default world",
    baseUrl: "https://world.example",
  });
  const { manifest } = await addon.compile();
  const clock = emulateAddon({
    manifest,
    role: "owner",
    decisions: "model",
    handler: async () => new Response(null, { status: 204 }),
  });
  const lists = Object.entries(clock.state).filter(
    (list): list is [string, { name?: string }[]] => Array.isArray(list[1]) && list[1].length > 0,
  );
  expect(lists.map(([name]) => name)).toContain("timeOffRequests");
  for (const [name, records] of lists)
    for (const text of [name, ...records.flatMap((record) => record.name ?? [])])
      expect(page, name).toContain("`" + text + "`");

  // One day waits for a decision, and it counts already.
  const other = clock.state.users.find(({ name }) => name === "Other User")!;
  const path = `/workspaces/${clock.workspaceId}/time-off/balance/user/${other.id}`;
  const answer = await clock.fetch(
    new Request(clock.url + path, { headers: { "x-api-key": "local" } }),
  );
  expect(await answer.json()).toMatchObject({
    balances: [{ policyName: "Mock Vacation", balance: 0, used: 1 }],
  });
  expect(page).toContain("the balance of `Other User` is 0 with 1 day used");
});
