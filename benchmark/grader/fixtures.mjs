// Synthetic workspace data shared by the hidden tests. No real customer data.
export const OWNER = "000000000000000000000002"; // "Mock User", the viewer in every test
export const OTHER = "0000000000000000000000b2"; // "Other User"
export const JOINED = "000000000000000000000a01"; // "Joined Project", client "Mock Client"
export const HIDDEN = "000000000000000000000a02"; // "Hidden Project", no client
export const PUBLIC = "000000000000000000000a03"; // "Public Project", no client
export const MOCK_CLIENT = "000000000000000000000d01";
export const NORTHWIND = "5eedc1000000000000000001";
export const WEBSITE = "5eedf0000000000000000001"; // project of Northwind

let counter = 0;
/** A finished seeded entry. `hours` or `end` sets its end. Rates are in minor units. */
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
  const seconds = (Date.parse(finish) - Date.parse(start)) / 1000;
  return {
    id,
    userId: user,
    projectId: project,
    billable,
    description,
    tagIds: [],
    ...(rate !== undefined && {
      hourlyRate: { amount: rate, currency: "USD" },
    }),
    ...(cost !== undefined && { costRate: { amount: cost, currency: "USD" } }),
    timeInterval: { start, end: finish, duration: `PT${seconds}S` },
  };
}

/** Relabel seeded rates into another currency, as a workspace with that default currency stores them. */
export function inCurrency(rows, code) {
  return rows.map((row) => ({
    ...row,
    ...(row.hourlyRate && {
      hourlyRate: { ...row.hourlyRate, currency: code },
    }),
    ...(row.costRate && { costRate: { ...row.costRate, currency: code } }),
  }));
}

export const northwind = {
  clients: [{ id: NORTHWIND, name: "Northwind" }],
  projects: [
    { id: WEBSITE, name: "Website", clientId: NORTHWIND, billable: true },
  ],
};

/** Round like the requests say: half away from zero, to `places` decimals. */
export function round(value, places = 2) {
  const factor = 10 ** places;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/** Compare numbers to the cent, so float noise is not a defect. */
export function near(actual, expected, tolerance = 0.005) {
  return typeof actual === "number" && Math.abs(actual - expected) <= tolerance;
}
