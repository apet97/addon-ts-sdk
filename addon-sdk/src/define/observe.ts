/**
 * Structured events that an instance emits. They carry identifiers, paths without query strings,
 * statuses and timings, never tokens, signatures, headers or bodies.
 */
export type AddonEvent =
  | {
      readonly type: "request";
      readonly method: string;
      readonly path: string;
      readonly status: number;
      readonly durationMs: number;
    }
  | {
      readonly type: "clockify";
      readonly workspaceId: string;
      readonly method: string;
      readonly path: string;
      readonly status: number | "error";
      readonly durationMs: number;
      /** Time spent waiting for the workspace request budget before sending. */
      readonly waitedMs: number;
    }
  | { readonly type: "rate-limited"; readonly workspaceId: string; readonly pauseMs: number }
  | {
      readonly type: "lifecycle";
      readonly workspaceId: string;
      readonly lifecycle: "INSTALLED" | "DELETED" | "STATUS_CHANGED" | "SETTINGS_UPDATED";
      readonly status: number;
    }
  | {
      readonly type: "webhook";
      readonly workspaceId: string;
      readonly event: string;
      readonly outcome: "handled" | "duplicate" | "failed" | "replayed";
      readonly status: number;
    }
  | {
      readonly type: "migration";
      readonly workspaceId: string;
      readonly version: number;
      readonly outcome: "applied" | "failed";
    }
  | { readonly type: "uninstall"; readonly workspaceId: string; readonly removedRows: number }
  | {
      readonly type: "job-progress";
      readonly workspaceId: string;
      readonly subjectId: string;
      /** The route or job whose handler asked `jobs.progress`. Without it, a run of this subject reported its progress. */
      readonly askedBy?: string;
      /** With `askedBy`: whether a job has this subject ID, also when it has reported no progress. */
      readonly found?: boolean;
    };

export type AddonObserver = (event: AddonEvent) => void;

/** Counters since the instance started. */
export interface AddonMetrics {
  readonly requests: Readonly<Record<string, number>>;
  readonly clockifyRequests: number;
  readonly clockifyErrors: number;
  readonly rateLimited: number;
  readonly budgetWaitMs: number;
  readonly webhooks: Readonly<Record<string, number>>;
  readonly lifecycle: Readonly<Record<string, number>>;
  readonly migrations: Readonly<Record<string, number>>;
  readonly uninstalledRows: number;
  /** Clockify requests per workspace. */
  readonly byWorkspace: Readonly<Record<string, number>>;
}

const MAX_WORKSPACES = 10_000;

export function createMetrics() {
  const requests: Record<string, number> = {};
  const webhooks: Record<string, number> = {};
  const lifecycle: Record<string, number> = {};
  const migrations: Record<string, number> = {};
  const byWorkspace = new Map<string, number>();
  let clockifyRequests = 0;
  let clockifyErrors = 0;
  let rateLimited = 0;
  let budgetWaitMs = 0;
  let uninstalledRows = 0;
  const bump = (table: Record<string, number>, key: string) => (table[key] = (table[key] ?? 0) + 1);
  function record(event: AddonEvent) {
    switch (event.type) {
      case "request":
        bump(requests, String(event.status));
        break;
      case "clockify":
        clockifyRequests++;
        budgetWaitMs += event.waitedMs;
        if (event.status === "error" || event.status >= 500) clockifyErrors++;
        if (byWorkspace.size < MAX_WORKSPACES || byWorkspace.has(event.workspaceId))
          byWorkspace.set(event.workspaceId, (byWorkspace.get(event.workspaceId) ?? 0) + 1);
        break;
      case "rate-limited":
        rateLimited++;
        break;
      case "webhook":
        bump(webhooks, event.outcome);
        break;
      case "lifecycle":
        bump(lifecycle, event.lifecycle + " " + event.status);
        break;
      case "migration":
        bump(migrations, event.outcome);
        break;
      case "uninstall":
        uninstalledRows += event.removedRows;
        break;
      case "job-progress":
        break;
    }
  }
  function snapshot(): AddonMetrics {
    return structuredClone({
      requests,
      clockifyRequests,
      clockifyErrors,
      rateLimited,
      budgetWaitMs,
      webhooks,
      lifecycle,
      migrations,
      uninstalledRows,
      byWorkspace: Object.fromEntries(byWorkspace),
    });
  }
  return { record, snapshot };
}

/** An observer that writes one JSON line per event, for example to stdout. */
export function jsonLogger(
  write: (line: string) => void = (line) => console.log(line),
  now: () => number = Date.now,
): AddonObserver {
  return (event) => write(JSON.stringify({ at: new Date(now()).toISOString(), ...event }));
}

/** The path of a URL or request target without its query string or fragment. */
export function bare(path: string) {
  return path.split(/[?#]/, 1)[0];
}
