export type ClockifyAddonRuntime = "node" | "worker";
export type ClockifyAddonFeatureSet = "all" | "minimal";

export interface CreateClockifyAddonOptions {
  readonly directory: string;
  readonly runtime: ClockifyAddonRuntime;
  readonly features: ClockifyAddonFeatureSet;
  readonly sdkSpec?: string;
  readonly schemaVersion?: "1.5" | "1.5.1" | "1.6";
  readonly key?: string;
  readonly name?: string;
  readonly plan?: "FREE" | "BASIC" | "STANDARD" | "PRO" | "ENTERPRISE";
}

export type ScaffoldClockifyAddonOptions = CreateClockifyAddonOptions;

export function scaffoldClockifyAddon(
  options: CreateClockifyAddonOptions,
): Promise<string>;
