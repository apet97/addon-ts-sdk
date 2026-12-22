import type { ClockifyWebhookEvent } from "@apet97/clockify115-sdk/webhook-events";
import type { ClockifyLifecycleMatchedClaims } from "../clockify/clockify-lifecycle";
import type { AddonResponse } from "../shared/response";
import type { JsonValue } from "./common";
import type { WorkspaceData } from "./kit";
import { KIT_COLLECTIONS } from "./kit-collections";

/** Clockify sends a refused delivery again for up to 24 hours. A stored delivery that fails is tried for as long. */
const SENT_AGAIN_MS = 86_400_000;

/** One verified delivery, as the kit stores it. */
export interface Delivery {
  /**
   * When it arrived. An attempt of a delivery that the failed webhooks list has the time of the first attempt that
   * failed. The last delivery to arrive can still hold an old payload, because Clockify sends a refused one again.
   */
  readonly at: number;
  readonly path: string;
  readonly event: string;
  readonly claims: ClockifyLifecycleMatchedClaims;
  readonly payload: ClockifyWebhookEvent;
}

export interface Handled {
  readonly response: AddonResponse;
  readonly duplicate: boolean;
  /** Its own handler did not fail: an answer of 5xx only makes Clockify send it again. */
  readonly sendAgain?: boolean;
  /** Its own handler did not run yet. */
  readonly waits?: boolean;
}

/** The answer to a delivery that must come again before a handler can run. */
export const sendAgain: Handled = {
  response: { status: 503 },
  duplicate: true,
  sendAgain: true,
  waits: true,
};

/**
 * The record that a delivery names. Every event of an entry carries the entry's ID, and so do those of an approval, an
 * expense, an assignment or a time-off request. A member's rate belongs to the member and to the project that it is set
 * on. A project's own rate belongs to the project. An invitation names no record, so it shares its turn with none.
 */
export function recordOf(payload: ClockifyWebhookEvent): string {
  // Recorded expense and assignment deliveries name the record by id; older shapes used these fields.
  if ("expenseId" in payload && payload.expenseId) return payload.expenseId;
  if ("assignmentId" in payload && payload.assignmentId) return payload.assignmentId;
  if ("modifiedEntity" in payload) {
    const rated = payload.modifiedEntity;
    return "userId" in rated ? JSON.stringify([rated.userId, rated.targetId]) : rated.id;
  }
  if ("id" in payload && payload.id) return payload.id;
  return "userId" in payload && payload.userId ? payload.userId : crypto.randomUUID();
}

/** Clockify sends every other answer again. */
export const accepted = ({ status = 200 }: AddonResponse) => status >= 200 && status < 300;

/** Clockify sends a refused delivery again with the same payload, so each attempt of a delivery has the same ID. */
export const deliveryId = ({ path, event, claims, payload }: Delivery) =>
  digest(JSON.stringify([claims.workspaceId, claims.addonId, path, event, payload]));

/**
 * The lease owner of a record's turn. It names the delivery that has the turn, so a delivery that comes again finds out
 * that it waits for itself. Clockify does not send a replayed one again, so its owner names none.
 */
export const turnOwner = (id = "") => `${id}:${crypto.randomUUID()}`;

async function digest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface TurnOptions {
  readonly storage: WorkspaceData;
  /** The record whose deliveries run one after another. */
  readonly record: string;
  /** The handler and event of `own`. Of the deliveries that wait with one slot, only the last one to arrive runs. */
  readonly slot: string;
  /** The delivery that Clockify waits for. */
  readonly own: Delivery;
  readonly now: () => number;
  /** The lease owner of `own`, from `turnOwner`. */
  readonly owner: string;
  /** The lease owner that has the turn. */
  holder(): Promise<string | undefined>;
  /** Mark the turn as `hold` does: the owner lists the stored deliveries again. False when nobody had the turn, so `own` has it now. */
  mark(): Promise<boolean>;
  /** Start the lease of a marked turn anew and take the mark away. False when another delivery has the turn. */
  renew(): Promise<boolean>;
  /** Run the handler of a delivery. */
  handle(delivery: Delivery): Promise<Handled>;
  isActive(): Promise<boolean>;
  /** List a stored delivery that failed with the failed webhooks. */
  list(delivery: Delivery, error: string): Promise<void>;
  /** Take a delivery off that list, because its handler accepted it or a newer one takes its place. */
  settle(delivery: Delivery): Promise<void>;
  /** Hears each failure of a stored delivery. The caller hears those of `own`. */
  report(error: unknown, delivery: Delivery): void;
}

/**
 * The turn of a record. A delivery that finds the record busy is stored with `hold` and accepted. The delivery that has
 * the turn runs `pass` until nothing is stored, so each delivery gets its own handler and no two run side by side. A
 * stored delivery stays until its handler accepts it. When one fails, the pass fails, so Clockify sends the delivery
 * that has the turn again, and that one finds the stored delivery. The same holds when the process of that delivery
 * died: `hold` never accepts the delivery that has the turn, so Clockify sends it until it was handled.
 */
export async function recordTurn(options: TurnOptions) {
  const { storage, own, owner, holder, mark, renew, now } = options;
  const { handle, isActive, list, settle, report } = options;
  const prefix = (await digest(options.record)) + ":";
  const ownKey = prefix + (await digest(options.slot));
  let answer: Handled | undefined;
  let started = false;

  async function stored() {
    const found = new Map<string, { delivery: Delivery; revision?: number }>();
    let after: string | undefined;
    do {
      const page = await storage.list<Delivery>(KIT_COLLECTIONS.deliveries, { prefix, after });
      for (const { key, value, revision } of page.items)
        found.set(key, { delivery: value, revision });
      after = page.next;
    } while (after !== undefined);
    return found;
  }

  return {
    /** The answer of the handler that ran for `own`. */
    answer: () => answer,
    /** Store `own` for the delivery that has the turn. False when Clockify must send `own` again. */
    async hold(): Promise<boolean> {
      const [running] = (await holder())?.split(":") ?? [];
      if (running === "" || running === owner.split(":")[0]) return false;
      for (;;) {
        const current = await storage.get<Delivery>(KIT_COLLECTIONS.deliveries, ownKey);
        if (current && current.value.at > own.at) return true;
        const written = await storage.put(
          KIT_COLLECTIONS.deliveries,
          ownKey,
          own as unknown as JsonValue,
          {
            expectedRevision: current?.revision ?? 0,
          },
        );
        if (!written.ok) continue;
        if (current) await settle(current.value);
        return true;
      }
    },
    async pass(): Promise<AddonResponse> {
      if (started && !(await isActive())) return { status: 403 };
      started = true;
      const turns = await stored();
      const newest = turns.get(ownKey);
      const answered = answer && accepted(answer.response);
      if (!answered && !(newest && newest.delivery.at >= own.at)) {
        if (newest) await settle(newest.delivery);
        turns.set(ownKey, { delivery: own, revision: newest?.revision });
      }
      let refused: { error: unknown } | undefined;
      let unfinished = false;
      let ran = 0;
      for (const [key, { delivery, revision }] of [...turns].sort(
        ([, a], [, b]) => a.delivery.at - b.delivery.at,
      )) {
        // Each handler gets a whole lease. The pass stops when the turn was lost.
        if (ran++ && (await mark()) && !(await renew())) {
          if (refused) throw refused.error;
          return { status: 503 };
        }
        const answers = key === ownKey && !answered;
        let failure: string | undefined;
        try {
          const handled = await handle(delivery);
          if (answers) answer = handled;
          if (!accepted(handled.response)) {
            failure = "HTTP " + handled.response.status;
            const { event, path } = delivery;
            if (!answers)
              report(
                new Error(`Stored webhook ${event} on ${path} returned ${failure}.`),
                delivery,
              );
          }
        } catch (error) {
          failure = error instanceof Error ? error.name : "Error";
          if (answers) refused = { error };
          else report(error, delivery);
        }
        if (revision === undefined) continue;
        if (failure === undefined) await settle(delivery);
        else if (!answers) await list(delivery, failure);
        if (failure !== undefined && now() - delivery.at <= SENT_AGAIN_MS) {
          unfinished ||= !answers;
          continue;
        }
        await storage.delete(KIT_COLLECTIONS.deliveries, key, { expectedRevision: revision });
      }
      // A renewal takes away the mark of a delivery that was stored during this pass.
      if (ran > 1)
        for (const [key, { revision }] of await stored())
          if (turns.get(key)?.revision !== revision) {
            unfinished ||= !(await mark());
            break;
          }
      if (refused) throw refused.error;
      const { response } = answer!;
      return unfinished && accepted(response) ? { status: 503 } : response;
    },
  };
}
