import { blockerFor, streamLimit } from "./receipt.ts";
import type { Observed } from "./server.ts";
import type { Vault } from "./vault.ts";

// Receipt streams describe one installation. A signed callback outside that
// history makes the observation incomplete even when it has no matching row.
export function observation({ stored }: Pick<Vault, "stored">) {
  let id = "",
    used = false,
    complete = true;
  return {
    get mayVerify() {
      return complete && !!id && used;
    },
    get refusal() {
      if (stored)
        return "Prior installation in storage. A blocker requires a new observation from an empty vault.";
      if (!complete)
        return "Observation interrupted by a different history or too many events.";
      return "Check the blocker name and the recorded signed events.";
    },
    append<T>(items: T[], item: T) {
      if (items.length >= streamLimit) complete = false;
      else items.push(item);
    },
    get complete() {
      return complete;
    },
    get id() {
      return id;
    },
    record(event: Observed) {
      if (event.kind === "manifest") return;
      if (event.kind === "INSTALLED" && !id) id = event.addonId;
      if (!id || id !== event.addonId || event.kind === "DELETED")
        complete = false;
      if (event.kind === "component") used = true;
    },
    blocker(reason: string) {
      if (stored || !complete) return;
      return blockerFor(reason, Boolean(id), used ? 1 : 0);
    },
  };
}
