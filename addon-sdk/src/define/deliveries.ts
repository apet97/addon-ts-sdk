import type { ClockifyWebhookEvent } from "@apet97/clockify115-sdk/webhook-events";
import type { ClockifyLifecycleMatchedClaims } from "../clockify/clockify-lifecycle";
import type { AddonResponse } from "../shared/response";
import type { JsonValue } from "./common";
import type { WorkspaceData } from "./kit";

/** The kit's collection of deliveries that were accepted while another delivery about the same record ran. */
const COLLECTION = "clockify.deliveries";
/** Clockify sends a refused delivery again for up to 24 hours. A stored delivery that fails is tried for as long. */
const SENT_AGAIN_MS = 86_400_000;

/** One verified delivery, as the kit stores it. */
export interface Delivery {
  /** When it arrived. The newest delivery of an event holds the newest payload. */
  readonly at: number;
  readonly path: string;
  readonly event: string;
  readonly claims: ClockifyLifecycleMatchedClaims;
  readonly payload: ClockifyWebhookEvent;
}

export interface Handled {
  readonly response: AddonResponse;
  readonly duplicate: boolean;
}

/**
 * The record that a delivery names. Every event of an entry carries the entry's ID, and so do those of an approval, an
 * expense, an assignment or a time-off request. An invitation names no record, so it shares its turn with none.
 */
export function recordOf(payload: ClockifyWebhookEvent): string {
  // Recorded expense and assignment deliveries name the record by id; older shapes used these fields.
  if ("expenseId" in payload && payload.expenseId) return payload.expenseId;
  if ("assignmentId" in payload && payload.assignmentId) return payload.assignmentId;
  if ("modifiedEntity" in payload) return payload.modifiedEntity.targetId;
  if ("id" in payload && payload.id) return payload.id;
  return "userId" in payload && payload.userId ? payload.userId : crypto.randomUUID();
}

/** Clockify sends every other answer again. */
const accepted = ({ status = 200 }: AddonResponse) => status >= 200 && status < 300;

async function digest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface TurnOptions {
  readonly storage: WorkspaceData;
  /** The record whose deliveries run one after another. */
  readonly record: string;
  /** The handler and event of `own`. Of the deliveries that wait with one slot, only the newest runs. */
  readonly slot: string;
  /** The delivery that Clockify waits for. */
  readonly own: Delivery;
  readonly now: () => number;
  /** Run the handler of a delivery. */
  handle(delivery: Delivery): Promise<Handled>;
  isActive(): Promise<boolean>;
  /** Keep a stored delivery that failed for as long as Clockify would send it again. */
  abandon(delivery: Delivery, error: string): Promise<void>;
  /** Hears each error of a stored delivery. The caller hears those of `own`. */
  report(error: unknown): void;
}

/**
 * The turn of a record. A delivery that finds the record busy is stored with `hold` and accepted. The delivery that has
 * the turn runs `pass` until nothing is stored, so each delivery gets its own handler and no two run side by side. A
 * stored delivery stays until its handler accepts it. When one fails, the pass fails, so Clockify sends the delivery
 * that has the turn again, and that one finds the stored delivery.
 */
export async function recordTurn(options: TurnOptions) {
  const { storage, own, now, handle, isActive, abandon, report } = options;
  const prefix = (await digest(options.record)) + ":";
  const ownKey = prefix + (await digest(options.slot));
  let answer: Handled | undefined;
  let started = false;

  async function stored() {
    const found = new Map<string, { delivery: Delivery; revision?: number }>();
    let after: string | undefined;
    do {
      const page = await storage.list<Delivery>(COLLECTION, { prefix, after });
      for (const { key, value, revision } of page.items)
        found.set(key, { delivery: value, revision });
      after = page.next;
    } while (after !== undefined);
    return found;
  }

  return {
    /** The answer of the handler that ran for `own`. */
    answer: () => answer,
    async hold(): Promise<void> {
      for (;;) {
        const current = await storage.get<Delivery>(COLLECTION, ownKey);
        if (current && current.value.at > own.at) return;
        const written = await storage.put(COLLECTION, ownKey, own as unknown as JsonValue, {
          expectedRevision: current?.revision ?? 0,
        });
        if (written.ok) return;
      }
    },
    async pass(): Promise<AddonResponse> {
      if (started && !(await isActive())) return { status: 403 };
      started = true;
      const turns = await stored();
      const newest = turns.get(ownKey);
      const answered = answer && accepted(answer.response);
      if (!answered && !(newest && newest.delivery.at >= own.at))
        turns.set(ownKey, { delivery: own, revision: newest?.revision });
      let refused: { error: unknown } | undefined;
      let unfinished = false;
      for (const [key, { delivery, revision }] of [...turns].sort(
        ([, a], [, b]) => a.delivery.at - b.delivery.at,
      )) {
        const answers = key === ownKey && !answered;
        let failure: string | undefined;
        try {
          const handled = await handle(delivery);
          if (answers) answer = handled;
          if (!accepted(handled.response)) failure = "HTTP " + handled.response.status;
        } catch (error) {
          failure = error instanceof Error ? error.name : "Error";
          if (answers) refused = { error };
          else report(error);
        }
        if (revision === undefined) continue;
        if (failure !== undefined) {
          if (now() - delivery.at <= SENT_AGAIN_MS) {
            unfinished ||= !answers;
            continue;
          }
          if (!answers) await abandon(delivery, failure);
        }
        await storage.delete(COLLECTION, key, { expectedRevision: revision });
      }
      if (refused) throw refused.error;
      const { response } = answer!;
      return unfinished && accepted(response) ? { status: 503 } : response;
    },
  };
}
