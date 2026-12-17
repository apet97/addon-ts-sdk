import type { AddonErrorReporter, AddonErrorSource } from "../shared/addon";

export function reportAdapterError(
  reporter: AddonErrorReporter | undefined,
  error: unknown,
  source: Exclude<AddonErrorSource, "router" | "job">,
): void {
  try {
    reporter?.(error, { source });
  } catch {
    return;
  }
}
