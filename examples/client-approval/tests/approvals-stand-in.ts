import type { AddonEmulator } from "@apet97/clockify115-testkit/addon";

type Row = Readonly<Record<string, unknown>>;
type Approval = Row & {
  readonly id: string;
  readonly owner: { readonly userId: string };
  readonly dateRange: { readonly start: string; readonly end: string };
  readonly status: { readonly state: string };
};
type Entry = Row & {
  readonly userId: string;
  readonly projectId: string | null;
  readonly timeInterval: { readonly start: string };
};

/**
 * Test-only stand-in for the list of approval requests, which the emulator does not answer for an add-on token
 * yet. It answers GET {apiUrl}/workspaces/{workspaceId}/approval-requests from the emulator state: the requests
 * in the status filter, PENDING without one, by ID, each with the entries of its owner in its period. It passes
 * every other request to the emulator. Delete it when the emulator answers that request.
 */
export function approvalsStandIn(clock: AddonEmulator): typeof fetch {
  const route = `${clock.backendUrl}/workspaces/${clock.workspaceId}/approval-requests`;
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin + url.pathname !== route)
      return clock.fetch(request);
    const state = clock.state as unknown as {
      approvals: readonly Approval[];
      entries: readonly Entry[];
      projects: readonly Row[];
    };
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
              return userId === approval.owner.userId && at >= from && at <= to;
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
  };
}
