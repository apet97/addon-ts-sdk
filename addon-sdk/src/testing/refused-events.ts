/** Notes the events of Clockify that the add-on refuses, for the built-in rule about them. */
import { text } from "./error-text";
import type { InvariantEmulator } from "./invariants";

export const INVARIANT_EVENTS_TAKEN = "the add-on takes each event that Clockify sends";

/** Answers that ask for the event later. Clockify sends it again, and the add-on can take it then. */
const LATER = new Set([408, 425, 429]);

interface Refused {
  readonly event: string;
  readonly status: number;
  /** What the add-on reported while it refused the event. */
  readonly reason: string;
  times: number;
}

export interface RefusedEvents {
  /** The add-on reported an error. */
  reported(error: unknown): void;
  /** Send this delivery to the add-on, and note whether the add-on refuses it. */
  watch(event: string, body: string, send: () => Promise<Response>): Promise<Response>;
  /** The events that the add-on refused each time, with the reasons, or undefined when it took each one. */
  message(): string | undefined;
}

/**
 * Watch the answers to the deliveries of this twin. An event that a test makes with `sendWebhook` does not count, because
 * it can be broken or forged on purpose. The twin sends no event to an add-on that is removed or switched off.
 */
export function refusedEvents(clock: InvariantEmulator): RefusedEvents {
  const refused = new Map<string, Refused>();
  const byTest = new Set<string>();
  const reports: string[] = [];
  const nameOf = (event: string, body: string) => `${event} ${body}`;

  const { sendWebhook } = clock;
  clock.sendWebhook = (event, payload, options) => {
    byTest.add(nameOf(event, JSON.stringify(payload)));
    return sendWebhook(event, payload, options);
  };
  return {
    reported: (error) => void reports.push(text(error)),
    async watch(event, body, send) {
      const before = reports.length;
      const response = await send();
      const { status } = response;
      const name = nameOf(event, body);
      if (response.ok) refused.delete(name);
      if (status < 400 || status >= 500 || LATER.has(status) || byTest.has(name)) return response;
      const known = refused.get(name);
      if (known) known.times++;
      else {
        const said = reports.slice(before).find((line) => line.includes(event));
        refused.set(name, {
          event,
          status,
          reason: said ?? "The add-on reported no error.",
          times: 1,
        });
      }
      return response;
    },
    message() {
      const lines = new Map<string, { events: number; times: number }>();
      for (const { event, status, reason, times } of refused.values()) {
        const line = `The add-on refused ${event} with HTTP ${status}. ${reason}`;
        const all = lines.get(line) ?? { events: 0, times: 0 };
        lines.set(line, { events: all.events + 1, times: all.times + times });
      }
      if (!lines.size) return undefined;
      return [...lines]
        .map(
          ([line, { events, times }]) =>
            `${line.replace(/[^.!?]$/, "$&.")} Clockify sent ${events === 1 ? "the event" : `${events} such events`} ${times === 1 ? "once" : `${times} times`}, so the add-on never learns of the change.`,
        )
        .join("\n");
    },
  };
}
