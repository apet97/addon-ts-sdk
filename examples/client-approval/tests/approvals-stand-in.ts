import type { AddonEmulator } from "@apet97/clockify115-testkit/addon";

type Row = Readonly<Record<string, unknown>>;

/** An approval request in the emulator state. A PATCH changes its status. */
export type StandInApproval = Row & {
  readonly id: string;
  readonly owner: { readonly userId: string };
  readonly dateRange: { readonly start: string; readonly end: string };
  status: { state: string; note: string; updatedAt: string };
};

/** A status change that the add-on sent: the request path below the origin and the JSON body. */
export interface Patch {
  readonly path: string;
  readonly body: unknown;
}

/** The test-only stand-in and what it saw. */
export interface ApprovalsStandIn {
  readonly fetch: typeof fetch;
  /** The status changes that the add-on sent, in order. */
  readonly patches: Patch[];
  /** How often the add-on read the list of approval requests. */
  reads: number;
  /**
   * Runs at each status change before Clockify gets it. It can change the request as another person would, and it can
   * return an HTTP status to answer instead.
   */
  interrupt?: (approval: StandInApproval) => number | undefined;
  /** Runs after each page of approval requests that the add-on read. It can decide a request as another person would. */
  turned?: () => void;
  /** The end of the path of a list whose rows are missing from the answer, which says so in Content-Range. */
  cut?: "/approval-requests" | "/clients";
}

function refuse(status: number, message: string, code = status) {
  return Response.json({ code, message }, { status });
}

/**
 * Test-only stand-in between the add-on and the emulator. It keeps the status changes, lets a test act as another person
 * before one, and refuses the decisions that nobody can measure and the emulator therefore answers with 501: a second
 * approval, a rejection after an approval, and an approval after the person withdrew the request. The refusal has the
 * form of the recorded ones for a request that is not pending.
 */
export function approvalsStandIn(
  clock: Pick<AddonEmulator, "backendUrl" | "workspaceId" | "state" | "fetch">,
): ApprovalsStandIn {
  const route = `${clock.backendUrl}/workspaces/${clock.workspaceId}/approval-requests`;
  const state = clock.state as unknown as {
    approvals: readonly StandInApproval[];
  };

  const standIn: ApprovalsStandIn = {
    patches: [],
    reads: 0,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const target = url.origin + url.pathname;
      if (
        standIn.cut &&
        request.method === "GET" &&
        target.endsWith(standIn.cut)
      )
        return Response.json([], { headers: { "Content-Range": "items */2" } });
      if (request.method === "GET" && target === route) {
        const page = await clock.fetch(request);
        standIn.reads += 1;
        standIn.turned?.();
        return page;
      }
      const id = target.startsWith(route + "/")
        ? target.slice(route.length + 1)
        : undefined;
      if (request.method !== "PATCH" || id === undefined)
        return clock.fetch(request);
      const body = (await request.clone().json()) as { state?: unknown };
      standIn.patches.push({ path: url.pathname, body });
      const approval = state.approvals.find((item) => item.id === id);
      const forced = approval && standIn.interrupt?.(approval);
      if (forced) return refuse(forced, "Refused by the test.");
      const answer = await clock.fetch(request);
      const from = approval?.status.state;
      if (answer.status !== 501 || !from || from === "PENDING") return answer;
      return refuse(
        400,
        `Can't update status from ${from} to ${String(body.state)}.`,
        4006,
      );
    },
  };
  return standIn;
}
