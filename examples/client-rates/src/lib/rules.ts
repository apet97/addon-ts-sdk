/** The person of a rate that counts for everybody. It stands on the project and not in a membership. */
export const EVERYBODY = "";

/** A rate that an admin saved for a client. */
export interface ClientRate {
  readonly clientId: string;
  readonly userId: string;
  readonly amount: number;
  readonly since: number;
}

/**
 * What the add-on knows about a rate on a project: whose it is, and the amount that it saw last. `found` stood there
 * when the add-on compared the projects for the first time. An empty rate has no field.
 */
export interface Field {
  readonly owner: "addon" | "person" | "found";
  readonly amount: number;
  /** From when the add-on's own rate counts. Null while the add-on has not sent the day. */
  readonly since: number | null;
}

/** A write whose answer is open: the add-on noted it before it sent it. */
export interface Sent {
  readonly id: string;
  readonly at: number;
  readonly amount: number;
  readonly since: number;
}

/** How long Clockify can take to apply a write whose answer got lost. After that, an open write did not arrive. */
const OPEN_MS = 3_600_000;

/** What the client's rates ask for in one place, 0 for no rate. */
export interface Wanted {
  readonly amount: number;
  readonly since: number;
  /** The client's rate for this person: their own, or else the one for everybody. */
  readonly clientAmount: number;
}

export function wantedRate(
  rates: readonly ClientRate[],
  userId: string,
  movedAt: number,
  now: number,
): Wanted {
  const own = rates.find((rate) => rate.userId === userId);
  const shared = rates.find((rate) => rate.userId === EVERYBODY);
  return {
    amount: own?.amount ?? 0,
    // On a project that moved, the hours before the move belong to the other client.
    since: own ? Math.max(own.since, movedAt) : now,
    clientAmount: (own ?? shared)?.amount ?? 0,
  };
}

/** Whether an open write is too old to arrive. */
export const isOld = (sent: Sent, now: number) => now - sent.at > OPEN_MS;

/** Whether an open rate is lost. A rate that appears later is not the add-on's, also with its amount. */
export const isLost = (value: number, sent: Sent, now: number) =>
  isOld(sent, now) && sent.amount !== value;

/**
 * Whose rate stands in Clockify now. `arrived` says that it is the one of the write whose answer was open. A place
 * without a field was empty when the add-on looked last, so a rate that appears there is a person's.
 */
export function settle(
  value: number,
  known: Field | undefined,
  sent: Sent | undefined,
  wanted: Wanted,
): { readonly field?: Field; readonly arrived: boolean } {
  // A write that changes only the day leaves the amount, so the amount does not tell whether it arrived.
  if (
    sent?.amount === value &&
    !(known?.owner === "addon" && known.amount === value)
  )
    return {
      arrived: true,
      ...(value && {
        field: { owner: "addon", amount: value, since: sent.since },
      }),
    };
  if (!value) return { arrived: false };
  if (known?.amount !== value)
    return {
      arrived: false,
      field: { owner: "person", amount: value, since: null },
    };
  if (known.owner === "found" && value === wanted.amount)
    return {
      arrived: false,
      field: { owner: "addon", amount: value, since: null },
    };
  return { arrived: false, field: known };
}

/**
 * What an admin allows with "Use the client's rate": to replace exactly this amount with this rate of this client.
 * The permission ends when one of them changes.
 */
export const permission = (clientId: string, value: number, wanted: Wanted) =>
  [clientId, value, wanted.amount, wanted.clientAmount].join(":");

/** Whether the add-on may and must write here. It writes over nothing but an empty rate, its own, or an allowed one. */
export function mustWrite(
  value: number,
  field: Field | undefined,
  wanted: Wanted,
  allowed: boolean,
): boolean {
  if (value !== wanted.amount)
    return !value || field?.owner === "addon" || allowed;
  return field?.owner === "addon" && field.since !== wanted.since;
}

/** Whether an admin must decide about the rate. */
export const isHandMade = (field: Field, wanted: Wanted) =>
  field.owner !== "addon" &&
  wanted.clientAmount > 0 &&
  field.amount !== wanted.clientAmount;

/** Clockify's amounts are in hundredths, also for a currency without decimals. */
export const money = (amount: number, currency: string) =>
  `${(amount / 100).toFixed(2)} ${currency}`;
