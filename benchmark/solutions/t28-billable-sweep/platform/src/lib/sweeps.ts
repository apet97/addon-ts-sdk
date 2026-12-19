export const SWEEPS = "sweeps";
export type Sweep = { status: "running" | "done" | "failed"; changed: number };
export type SweepData = { from: number; until: number; userIds: string[] };
export const isAdmin = (claims: Record<string, unknown>) =>
  ["OWNER", "ADMIN"].includes(String(claims.workspaceRole ?? ""));
