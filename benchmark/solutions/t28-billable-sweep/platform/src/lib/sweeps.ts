export const SWEEPS = "sweeps";
export type Sweep = { status: "running" | "done" | "failed"; changed: number };
export type SweepData = { start: string; end: string; userIds: string[] };
