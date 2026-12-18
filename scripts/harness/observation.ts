import { blockerFor } from "./receipt.ts";
import type { Observed } from "./server.ts";
import type { Vault } from "./vault.ts";

// Receipt streams describe one installation. A signed callback outside that
// history makes the observation incomplete even when it has no matching row.
export function observation({ stored }: Pick<Vault, "stored">) {
  let id = "",
    used = false,
    complete = true;
  return {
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
