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
  readonly timeInterval: { readonly start: string };
};

/** A status change that reached the stand-in: the request path below the origin and the JSON body. */
export interface Patch {
  readonly path: string;
  readonly body: unknown;
}

/** The test-only stand-in and what it saw. */
export interface ApprovalsStandIn {
  readonly fetch: typeof fetch;
  /** The status changes that passed the emulator's token and scope checks, in order. */
  readonly patches: Patch[];
  /**
   * Runs at each status change before the stand-in applies it. It can change the request as another person
   * would, and it can return an HTTP status to answer instead.
   */
  interrupt?: (approval: StandInApproval) => number | undefined;
  /** The end of the path of a list whose rows are missing from the answer, which says so in Content-Range. */
  cut?: "/approval-requests" | "/clients";
}

function refuse(status: number, message: string) {
  return Response.json({ code: status, message }, { status });
}

/**
 * Test-only stand-in for the approval request endpoints that the emulator does not answer for an add-on token
 * yet. Each request goes to the emulator first, so its token and scope checks apply. Where the emulator answers
 * 501, the stand-in answers from the emulator state: GET {apiUrl}/workspaces/{workspaceId}/approval-requests
 * lists the requests in the status filter, PENDING without one, by ID, each with the entries of its owner in its
 * period. PATCH .../approval-requests/{id} changes a pending request to the state in the body and keeps the note
 * only for a rejection, as Clockify does. A request that is not pending gets 400. Delete the stand-in when the
 * emulator answers these requests.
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
  const standIn: ApprovalsStandIn = {
    patches: [],
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const target = url.origin + url.pathname;
      const id = target.startsWith(route + "/")
        ? target.slice(route.length + 1)
        : undefined;
      if (
        standIn.cut &&
        request.method === "GET" &&
        target.endsWith(standIn.cut)
      )
        return Response.json([], { headers: { "Content-Range": "items */2" } });
      const listing = request.method === "GET" && target === route;
      const patching = request.method === "PATCH" && id !== undefined;
      if (!listing && !patching) return clock.fetch(request);
      const checked = await clock.fetch(request.clone());
      if (checked.status !== 501) return checked;
      if (patching) {
        const body = (await request.json()) as {
          state?: unknown;
          note?: unknown;
        };
        standIn.patches.push({ path: url.pathname, body });
        const approval = state.approvals.find((item) => item.id === id);
        const forced = approval && standIn.interrupt?.(approval);
        if (!approval) return refuse(404, "Approval request not found.");
        if (forced) return refuse(forced, "Refused by the test.");
        if (approval.status.state !== "PENDING")
          return refuse(400, "The approval request is not pending.");
        if (body.state !== "APPROVED" && body.state !== "REJECTED")
          return refuse(400, "Send APPROVED or REJECTED.");
        approval.status = {
          ...approval.status,
          state: body.state,
          note:
            body.state === "REJECTED" && typeof body.note === "string"
              ? body.note
              : "",
          updatedAt: new Date().toISOString(),
        };
        return Response.json(approval);
      }
      const status = url.searchParams.get("status") ?? "PENDING";
      const page = Number(url.searchParams.get("page") ?? "1");
      const size = Number(url.searchParams.get("page-size") ?? "50");
      const projects = new Map(
        state.projects.map((project) => [project.id, project]),
      );
      const items = state.approvals
        .filter((approval) => approval.status.state === status)
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((approval) => {
          const from = Date.parse(approval.dateRange.start);
          const to = Date.parse(approval.dateRange.end);
          return {
            approvalRequest: approval,
            entries: state.entries
              .filter(({ userId, timeInterval }) => {
                const at = Date.parse(timeInterval.start);
                return (
                  userId === approval.owner.userId && at >= from && at <= to
                );
              })
              .map((entry) => {
                const project = entry.projectId
                  ? projects.get(entry.projectId)
                  : undefined;
                return {
                  ...entry,
                  approvalRequestId: approval.id,
                  project: project && {
                    id: project.id,
                    name: project.name,
                    clientId: project.clientId,
                    clientName: project.clientName,
                    color: project.color,
                  },
                };
              }),
          };
        });
      return Response.json(items.slice((page - 1) * size, page * size));
    },
  };
  return standIn;
}
