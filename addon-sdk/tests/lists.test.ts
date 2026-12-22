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

describe("the names and the currency of a workspace", () => {
  it("maps each project to its name, also one without a name", async () => {
    const projects = { list: async () => [{ id: "p1", name: "Website" }, { id: "p2" }] };
    expect([...(await projectNames({ projects }))]).toEqual([
      ["p1", "Website"],
      ["p2", ""],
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
  ])("takes %s", async (_, workspace, code) => {
    expect(await workspaceCurrency({ workspaces: { get: async () => workspace } })).toBe(code);
  });
});
