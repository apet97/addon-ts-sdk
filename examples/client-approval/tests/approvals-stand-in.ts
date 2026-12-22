import type { AddonEmulator } from "@apet97/clockify115-testkit/addon";

type Row = Readonly<Record<string, unknown>>;

/** An approval request in the emulator state. A PATCH changes its status. */
export type StandInApproval = Row & {
  readonly id: string;
  readonly owner: { readonly userId: string };
  readonly dateRange: { readonly start: string; readonly end: string };
  status: { state: string; note: string; updatedAt: string };
};
type Entry = Row & {
  readonly userId: string;
  readonly projectId: string | null;
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
  };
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
  /** The end of the path of a list whose rows are missing from the answer, which says so in Content-Range. */
  cut?: "/approval-requests" | "/clients";
}

function refuse(status: number, message: string) {
  return Response.json({ code: status, message }, { status });
}

/**
 * Test-only stand-in between the add-on and the emulator. It keeps the status changes, lets a test act as another person
 * before one, and adds what no recording shows, so that the emulator leaves it out or answers 501: a list also has the
 * running entry of the period, a rejection keeps its note, and a request that is not pending gets 400.
 */
export function approvalsStandIn(
  clock: Pick<AddonEmulator, "backendUrl" | "workspaceId" | "state" | "fetch">,
): ApprovalsStandIn {
  const route = `${clock.backendUrl}/workspaces/${clock.workspaceId}/approval-requests`;
  const state = clock.state as unknown as {
    approvals: readonly StandInApproval[];
    entries: readonly Entry[];
    projects: readonly Row[];
  };
  const running = ({ owner, dateRange }: StandInApproval) =>
    state.entries
      .filter(
        ({ userId, timeInterval: { start, end } }) =>
          userId === owner.userId &&
          !end &&
          Date.parse(start) >= Date.parse(dateRange.start) &&
          Date.parse(start) <= Date.parse(dateRange.end),
      )
      .map((entry) => ({
        ...entry,
        project: state.projects.find(({ id }) => id === entry.projectId),
      }));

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
        standIn.reads += 1;
        const listed = await clock.fetch(request);
        if (!listed.ok) return listed;
        const items = (await listed.json()) as {
          readonly approvalRequest: StandInApproval;
          readonly entries: readonly object[];
        }[];
        return Response.json(
          items.map((item) => ({
            ...item,
            entries: [...item.entries, ...running(item.approvalRequest)],
          })),
          { headers: listed.headers },
        );
      }
      const id = target.startsWith(route + "/")
        ? target.slice(route.length + 1)
        : undefined;
      if (request.method !== "PATCH" || id === undefined)
        return clock.fetch(request);
      const body = (await request.clone().json()) as {
        state?: unknown;
        note?: unknown;
      };
      standIn.patches.push({ path: url.pathname, body });
      const approval = state.approvals.find((item) => item.id === id);
      const forced = approval && standIn.interrupt?.(approval);
      if (forced) return refuse(forced, "Refused by the test.");
      const answer = await clock.fetch(request);
      if (answer.status !== 501 || !approval) return answer;
      if (approval.status.state !== "PENDING")
        return refuse(400, "The approval request is not pending.");
      if (body.state !== "REJECTED") return answer;
      approval.status = {
        ...approval.status,
        state: body.state,
        note: typeof body.note === "string" ? body.note : "",
        updatedAt: new Date().toISOString(),
      };
      return Response.json(approval);
    },
  };
  return standIn;
}
