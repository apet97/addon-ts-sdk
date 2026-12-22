// Synthetic workspace data shared by the hidden tests. No real customer data.
const WORKSPACE = "000000000000000000000001"; // the twin's own, which holds every seed
export const OWNER = "000000000000000000000002"; // "Mock User", the viewer in every test
export const OTHER = "0000000000000000000000b2"; // "Other User"
export const JOINED = "000000000000000000000a01"; // "Joined Project", client "Mock Client"
export const HIDDEN = "000000000000000000000a02"; // "Hidden Project", no client
export const PUBLIC = "000000000000000000000a03"; // "Public Project", no client
export const MOCK_CLIENT = "000000000000000000000d01";
export const NORTHWIND = "5eedc1000000000000000001";
export const WEBSITE = "5eedf0000000000000000001"; // project of Northwind

let counter = 0;
/**
 * A finished seeded entry with every key that Clockify returns. `hours` or `end` sets its end. Rates are in minor units.
 * As on Clockify, a rate that is not set is 0, and so is the hourly rate of an entry that is not billable.
 * @param {{ start: string, hours?: number, end?: string, user?: string, project?: string | null, billable?: boolean, rate?: number, cost?: number, description?: string }} values
 */
export function entry({
  user = OWNER,
  project = null,
  start,
  hours,
  end,
  billable = false,
  rate,
  cost,
  description = "",
}) {
  counter += 1;
  const id = "5eed" + String(counter).padStart(20, "0");
  const finish =
    end ??
    new Date(Date.parse(start) + hours * 3_600_000)
      .toISOString()
      .replace(".000Z", "Z");
  return {
    id,
    description,
    tagIds: [],
    userId: user,
    billable,
    taskId: null,
    projectId: project,
    workspaceId: WORKSPACE,
    timeInterval: { start, end: finish },
    customFieldValues: [],
    type: "REGULAR",
    kioskId: null,
    hourlyRate: { amount: billable ? (rate ?? 0) : 0, currency: "USD" },
    costRate: { amount: cost ?? 0, currency: "USD" },
    approvalStatus: null,
    detailedApprovalStatus: null,
    currentApprovalLevel: null,
    isLocked: false,
  };
}

/** Relabel seeded rates into another currency, as a workspace with that default currency stores them. */
export function inCurrency(rows, code) {
  return rows.map((row) => ({
    ...row,
    hourlyRate: { ...row.hourlyRate, currency: code },
    costRate: { ...row.costRate, currency: code },
  }));
}

export const northwind = {
  clients: [{ id: NORTHWIND, name: "Northwind" }],
  projects: [
    { id: WEBSITE, name: "Website", clientId: NORTHWIND, billable: true },
  ],
};

/** Compare numbers to the cent, so float noise is not a defect. */
export function near(actual, expected, tolerance = 0.005) {
  return typeof actual === "number" && Math.abs(actual - expected) <= tolerance;
}
