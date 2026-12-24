import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { expect, it, onTestFinished } from "vitest";
import { exampleDeliveries, fillWorkspace, watchUpdates } from "../src/testing";

const manifest = {
  key: "workspace-test",
  baseUrl: "https://addon.example",
  scopes: [
    "USER_READ",
    "TIME_ENTRY_READ",
    "PROJECT_READ",
    "CLIENT_READ",
    "TAG_READ",
    "TASK_READ",
    "GROUP_READ",
    "APPROVAL_READ",
    "REPORTS_READ",
    "WORKSPACE_READ",
    "INVOICE_READ",
    "TIME_OFF_READ",
    "EXPENSE_READ",
    ...["TIME_ENTRY", "PROJECT", "CLIENT", "TASK", "EXPENSE", "INVOICE"].map(
      (group) => `${group}_WRITE`,
    ),
  ],
};

function workspace(uses: readonly string[], now = "2026-12-22T01:11:00Z") {
  const clock = emulateAddon({
    manifest,
    now,
    decisions: "model",
    rateLimit: false,
    handler: () => new Response(),
  });
  onTestFinished(() => clock.close());
  fillWorkspace(clock, uses);
  const send = async (url: string, init?: RequestInit) => {
    const response = await clock.fetch(url, {
      ...init,
      headers: { "x-addon-token": clock.authToken, "content-type": "application/json" },
    });
    return { status: response.status, body: (await response.json()) as { length: number } };
  };
  const at = "/workspaces/" + clock.workspaceId;
  return {
    clock,
    get: (path: string) => send(clock.backendUrl + at + path),
    report: (body: object) =>
      send(clock.reportsUrl + at + "/reports/detailed", {
        method: "POST",
        body: JSON.stringify(body),
      }),
  };
}

it.each([
  ["users.list", "/users", 50],
  ["clients.list", "/clients", 50],
  ["projects.list", "/projects", 50],
  ["tags.list", "/tags", 50],
  ["tasks.list", "/projects/000000000000000000000a01/tasks", 50],
  ["userGroups.list", "/user-groups", 50],
  ["approvals.list", "/approval-requests", 50],
  ["approvals.list", "/approval-requests?status=APPROVED", 50],
  ["timeEntries.listForUser", "/user/000000000000000000000002/time-entries", 50],
  ["timeEntries.listInProgress", "/time-entries/status/in-progress", 10],
  ["timeOffPolicies.list", "/time-off/policies", 50],
])("gives %s a second page at %s", async (operation, path, size) => {
  const { get } = workspace([operation]);
  const pages = await Promise.all(
    [1, 2].map((page) =>
      get(`${path}${path.includes("?") ? "&" : "?"}page=${page}&page-size=${size}`),
    ),
  );
  expect(pages.map(({ status }) => status)).toEqual([200, 200]);
  expect(pages[0]!.body.length).toBe(size);
  expect(pages[1]!.body.length).toBeGreaterThan(0);
});

it.each([
  ["invoices.list", "/invoices", "invoices"],
  ["balances.getForUser", "/time-off/balance/user/0000000000000000000000b2", "balances"],
  ["balances.listForPolicy", "/time-off/balance/policy/000000000000000000000f01", "balances"],
])("gives %s, which answers an object, a second page", async (operation, path, rows) => {
  const { get } = workspace([operation]);
  const [first, second] = await Promise.all(
    [1, 2].map(async (page) => {
      const { status, body } = await get(`${path}?page=${page}&page-size=50`);
      expect(status).toBe(200);
      return (body as unknown as Record<string, unknown[]>)[rows]!.length;
    }),
  );
  expect(first).toBe(50);
  expect(second).toBeGreaterThan(0);
});

it("gives expenses.list a second page, with expenses of three people, with and without a receipt, a note and a project", async () => {
  const { clock, get } = workspace(["expenses.list"]);
  type Row = Record<string, unknown> & { readonly id: string };
  const page = async (number: number) =>
    (
      (await get(`/expenses?page=${number}&page-size=50`)).body as unknown as {
        expenses: { expenses: Row[] };
      }
    ).expenses.expenses;
  const [first, second] = [await page(1), await page(2)];
  expect([first.length, second.length]).toEqual([50, 1]);
  const listed = [...first, ...second];
  expect(new Set(listed.map(({ userId }) => userId)).size).toBe(3);
  const active = (id: unknown) =>
    clock.state.users.find((user) => user.id === id)!.memberships as { membershipStatus: string }[];
  expect(
    listed.filter(({ userId }) => active(userId)[0]!.membershipStatus === "INACTIVE"),
  ).toHaveLength(1);
  for (const field of ["fileId", "notes", "project"])
    expect(new Set(listed.map((row) => Boolean(row[field]))), field).toEqual(
      new Set([true, false]),
    );
  expect(new Set(listed.map(({ category }) => (category as Row).id)).size).toBe(2);
  // A page about expenses above a limit has rows, with and without a receipt.
  const large = listed.filter(({ total }) => Number(total) > 100_000);
  expect(new Set(large.map(({ fileId }) => Boolean(fileId)))).toEqual(new Set([true, false]));
  expect(large.length).toBeLessThan(25);
  expect((await get(`/expenses/${listed[0]!.id}`)).status).toBe(200);
});

it("holds time off in halves of a day and in hours, beside the long list of requests that wait", async () => {
  const { clock } = workspace(["timeOff.list"]);
  const rows = clock.state.timeOffRequests as unknown as {
    status: { statusType: string };
    timeOffPeriod: { halfDayPeriod: string; period: { start: string; end: string } };
    timeUnit: string;
  }[];
  const by = (statusType: string) => rows.filter(({ status }) => status.statusType === statusType);
  expect(by("PENDING").length).toBeGreaterThan(50);
  expect(
    by("APPROVED").map(({ timeUnit, timeOffPeriod }) => [timeUnit, timeOffPeriod.halfDayPeriod]),
  ).toEqual([
    ["DAYS", "FIRST_HALF"],
    ["DAYS", "SECOND_HALF"],
    ["HOURS", "NOT_DEFINED"],
    ["HOURS", "NOT_DEFINED"],
    ["HOURS", "NOT_DEFINED"],
  ]);
  // Clockify refuses time off that begins or ends on a weekend (measured 2026-12-23).
  const days = by("APPROVED").flatMap(({ timeOffPeriod: { period } }) =>
    [period.start, period.end].map((at) => new Date(at).getUTCDay()),
  );
  expect(days.filter((day) => day === 0 || day === 6)).toEqual([]);
});

it("holds invoices that can be opened, each one of the list", async () => {
  const { get } = workspace(["invoices.list", "invoices.get"]);
  const { body } = await get("/invoices?page=1&page-size=50");
  const { invoices } = body as unknown as { invoices: { id: string }[] };
  const answers = await Promise.all(invoices.map(({ id }) => get(`/invoices/${id}`)));
  expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([200]));
});

// An update that names a part of a record resets the rest. A record without values would hide it.
const day = "2026-12-22T00:00:00Z";
const invoice = { number: "INV-1", currency: "USD", issuedDate: day, dueDate: day };
it.each([
  ["clients.update", "clients", "/clients/{id}", { name: "New name" }],
  ["projects.update", "projects", "/projects/{id}", { name: "New name" }],
  ["tasks.update", "tasks", "/projects/{projectId}/tasks/{id}", { name: "New name" }],
  ["expenseCategories.update", "expenseCategories", "/expenses/categories/{id}", { name: "New" }],
  ["invoices.update", "invoices", "/invoices/{id}", invoice],
  ["timeEntries.update", "entries", "/time-entries/{id}", { start: "2026-12-21T09:00:00Z" }],
])("gives %s a record that can lose a value", async (operation, table, path, body) => {
  const { clock } = workspace(["invoices.list"]);
  const { lost } = watchUpdates(clock);
  const [record] = (clock.state as unknown as Record<string, Record<string, unknown>[]>)[table]!;
  const place = path.replace(/\{(\w+)\}/g, (_, field: string) => String(record![field]));
  const response = await clock.fetch(
    `${clock.backendUrl}/workspaces/${clock.workspaceId}${place}`,
    {
      method: "PUT",
      headers: { "x-addon-token": clock.authToken, "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  expect(response.status, await response.text()).toBe(200);
  expect(lost.join("\n")).toContain(`E_PARTIAL_UPDATE ${operation} changed`);
});

it("holds people with no, one and two managers, and entries and a timer that a report can read", async () => {
  const { clock, get, report } = workspace(["users.findUserTeamManagers", "reports.detailed"]);
  const managers = async (id: string) => (await get(`/users/${id}/managers`)).body.length;
  expect(await managers("000000000000000000000002")).toBe(0);
  expect(await managers("0000000000000000000000b2")).toBe(1);
  expect(await managers("5eedaa000000000000000001")).toBe(2);
  const { status } = await report({
    dateRangeStart: "2026-12-01T00:00:00.000Z",
    dateRangeEnd: "2026-12-22T23:59:59.000Z",
    timeZone: "UTC",
    detailedFilter: { page: 1, pageSize: 50 },
  });
  expect(status).toBe(200);
  const ends = clock.state.entries.map(
    ({ timeInterval }) => (timeInterval as { end: unknown }).end,
  );
  expect(ends).toContain(null);
});

it("holds one entry of the owner that an add-on for missing descriptions finds", async () => {
  const { clock, get } = workspace(["timeEntries.listForUser"]);
  const { body } = await get(`/user/${clock.userId}/time-entries?page-size=200`);
  const listed = body as unknown as { readonly description: string }[];
  expect(listed.filter(({ description }) => !description)).toHaveLength(1);
});

it.each([
  ["on a Tuesday", "2026-12-22T01:11:00Z"],
  // The work of the night before is in the submitted week then.
  ["early on a Monday", "2026-12-21T03:00:00Z"],
])("holds a new approval request with time for a client %s", async (_, now) => {
  const { clock, get } = workspace(["approvals.list"], now);
  const [delivery] = exampleDeliveries("NEW_APPROVAL_REQUEST", {}, clock.state);
  const { body } = await get("/approval-requests?page=1&page-size=50");
  const listed = body as unknown as {
    readonly approvalRequest: { readonly id: string };
    readonly entries: readonly { readonly project: { readonly clientName: string } | null }[];
  }[];
  const request = listed.find(
    ({ approvalRequest }) => approvalRequest.id === (delivery!.payload as { id: string }).id,
  );
  expect(request?.entries.map(({ project }) => project?.clientName)).toContain("Mock Client");
});

it("makes a delivery about a record that is gone and one about a record that is there", () => {
  const { clock } = workspace([]);
  const example = { id: "gone", timeInterval: { start: "2026-01-01T00:00:00Z", end: null } };
  const ends = (event: string) =>
    exampleDeliveries(event, example, clock.state).map(({ about, payload }) => {
      const { id, timeInterval } = payload as { id: string; timeInterval: { end: string | null } };
      return [about, id === "gone", timeInterval.end === null];
    });
  expect(ends("TIME_ENTRY_UPDATED")).toEqual([
    ["a record that is gone", true, false],
    ["a record of the workspace", false, false],
  ]);
  // Clockify sends an event about a new record again until the add-on finds the record, so none comes without one.
  expect(ends("NEW_TIMER_STARTED")).toEqual([["a record of the workspace", false, true]]);
  // The emulator starts without an invoice, and an invitation names no record.
  expect(ends("INVOICE_UPDATED")).toHaveLength(1);
  expect(ends("NEW_INVOICE")).toHaveLength(0);
  expect(ends("USERS_INVITED_TO_WORKSPACE")).toHaveLength(1);
});
