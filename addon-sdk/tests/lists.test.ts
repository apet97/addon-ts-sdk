import { describe, expect, it } from "vitest";
import { listAll, projectNames, timeEntriesIn, workspaceCurrency } from "../src/define/reports.js";

type Request = { page?: number; "page-size"?: number };
const range = (length: number, from = 0) => Array.from({ length }, (_, index) => index + from);

describe("a read of a whole Clockify list", () => {
  it("reads page after page and stops after a short one", async () => {
    const asked: Request[] = [];
    const list = async (request: Request) => {
      asked.push(request);
      const { page = 1, "page-size": size = 50 } = request;
      return range(Math.min(size, 450 - (page - 1) * size), (page - 1) * size);
    };
    expect(await listAll(list)).toEqual(range(450));
    expect(asked.map(({ page, "page-size": size }) => [page, size])).toEqual([
      [1, 200],
      [2, 200],
      [3, 200],
    ]);
  });

  it("throws instead of returning a list that it had to cut", async () => {
    let pages = 0;
    const list = async (request: Request) => {
      pages += 1;
      return range(request["page-size"]!);
    };
    await expect(listAll(list)).rejects.toThrow("The list has more than 200000 rows.");
    expect(pages).toBeGreaterThanOrEqual(1000);
  });

  it("throws for a page with more rows than it asked for", async () => {
    const list = async (request: Request) => range(request["page-size"]! + 1);
    await expect(listAll(list)).rejects.toThrow("Page 1 of the list came back incomplete.");
  });

  it("asks for the users operation when no person is named", async () => {
    const clockify = { timeEntries: { listForUser: async () => [] } };
    const day = { start: "2026-12-01T00:00:00Z", end: "2026-12-02T00:00:00Z" };
    const entries = timeEntriesIn(clockify as never, day as never, { types: "all" } as never);
    await expect(entries.next()).rejects.toThrow("Add users.list to uses");
  });
});

describe("the entries of many people", () => {
  const window = { start: "2026-12-01T00:00:00Z", end: "2026-12-08T00:00:00Z" };
  type Asked = { userId: string; page: number; "page-size": number };
  const entry = (userId: string, index = 0) => ({
    id: `${userId}-${index}`,
    userId,
    timeInterval: { start: "2026-12-02T09:00:00Z", end: "2026-12-02T10:00:00Z" },
  });
  const crowd = (count: number, listForUser: (request: Asked) => Promise<object[]>) => ({
    users: { list: async () => range(count).map((index) => ({ id: `p${index}` })) },
    timeEntries: { listForUser },
  });
  const read = async (clockify: object, options: object = { types: ["REGULAR"] }) => {
    const found: string[] = [];
    const entries = timeEntriesIn(clockify as never, window, options as never);
    const failed = await (async () => {
      for await (const { id } of entries as AsyncIterable<{ id: string }>) found.push(id);
    })().catch((error: unknown) => error);
    return { found, failed };
  };

  it("come in the order of the people, from at most 8 reads at the same time", async () => {
    let open = 0;
    let most = 0;
    const clockify = crowd(20, async ({ userId }) => {
      most = Math.max(most, ++open);
      // Each second answer is late, so the next person's comes before it.
      for (const _ of range(Number(userId.slice(1)) % 2 ? 1 : 5)) await Promise.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      open--;
      return [entry(userId)];
    });
    expect((await read(clockify)).found).toEqual(range(20).map((index) => `p${index}-0`));
    expect(most).toBe(8);
  });

  it("end with the first failed read, and nobody after it is asked for much longer", async () => {
    const asked = new Set<string>();
    const clockify = crowd(40, async ({ userId }) => {
      asked.add(userId);
      if (userId === "p3") throw new Error("Clockify did not answer.");
      return [entry(userId)];
    });
    const { found, failed } = await read(clockify);
    expect(found).toEqual(["p0-0", "p1-0", "p2-0"]);
    expect(failed).toMatchObject({ message: "Clockify did not answer." });
    expect(asked.size).toBeLessThanOrEqual(3 + 8);
  });

  it("come page by page for one person, so that a reader who stops asks for no page too many", async () => {
    const pages: number[] = [];
    const clockify = crowd(1, async ({ userId, page, "page-size": size }) => {
      pages.push(page);
      return range(size, page * size).map((index) => entry(userId, index));
    });
    const options = { userId: "p0", types: "all" } as const;
    for await (const _ of timeEntriesIn(clockify as never, window, options)) break;
    expect(pages).toEqual([1]);
  });

  it("stop at an entry of a type that the kit does not know, unless the reader wants every type", async () => {
    const clockify = crowd(1, async ({ userId }) => [{ ...entry(userId), type: "OVERTIME" }]);
    const { found, failed } = await read(clockify);
    expect(found).toEqual([]);
    expect(failed).toMatchObject({
      message:
        "Time entry p0-0 has the type OVERTIME. The kit knows REGULAR, BREAK, HOLIDAY, TIME_OFF.",
    });
    expect(await read(clockify, { types: "all" })).toEqual({ found: ["p0-0"], failed: undefined });
  });
});

describe("the names and the currency of a workspace", () => {
  it("maps each project to its name, also one without a name", async () => {
    const projects = { list: async () => [{ id: "p1", name: "Website" }, { id: "p2" }] };
    expect([...(await projectNames({ projects }))]).toEqual([
      ["p1", "Website"],
      ["p2", ""],
    ]);
  });

  it("adds the client to a name that two projects have, so that a table shows two different rows", async () => {
    const rows = [
      { id: "p1", name: "Website", clientName: "Acme" },
      { id: "p2", name: "Website", clientName: "Globex" },
      { id: "p3", name: "Website", clientName: "" },
      { id: "p4", name: "Shop", clientName: "Acme" },
    ];
    const names = await projectNames({ projects: { list: async () => rows } });
    expect([...names.values()]).toEqual([
      "Website (Acme)",
      "Website (Globex)",
      "Website (no client)",
      "Shop",
    ]);
  });

  it.each([
    [
      "the default currency",
      {
        currencies: [{ code: "EUR" }, { code: "CHF", isDefault: true }],
        hourlyRate: { currency: "USD" },
      },
      "CHF",
    ],
    [
      "the currency of the workspace rate",
      { currencies: [{ code: "EUR" }], hourlyRate: { currency: "USD" } },
      "USD",
    ],
    ["the first currency", { currencies: [{ code: "EUR" }, { code: "CHF" }] }, "EUR"],
    ["an empty text when the workspace names no currency", {}, ""],
  ])("takes %s", async (_, workspace, code) => {
    expect(await workspaceCurrency({ workspaces: { get: async () => workspace } })).toBe(code);
  });
});
