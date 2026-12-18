import { generated, type ClockifyManifest } from "@apet97/clockify-addon-sdk";

const locations = [
  "sidebar",
  "widget",
  "timeoff.tab",
  "schedule.tab",
  "approvals.tab",
  "reports.tab",
  "activity.tab",
  "team.tab",
  "projects.tab",
  "invoices.action",
  "timeentries.action.uiblocks",
] as const;
const lifecycle = [
  "INSTALLED",
  "DELETED",
  "STATUS_CHANGED",
  "SETTINGS_UPDATED",
] as const;
const events = [
  "NEW_TIMER_STARTED",
  "TIMER_STOPPED",
  "NEW_TIME_ENTRY",
  "TIME_ENTRY_UPDATED",
  "TIME_ENTRY_DELETED",
  "TIME_ENTRY_RESTORED",
  "TIME_ENTRY_SPLIT",
  "NEW_APPROVAL_REQUEST",
  "APPROVAL_REQUEST_STATUS_UPDATED",
  "BILLABLE_RATE_UPDATED",
  "COST_RATE_UPDATED",
  "NEW_PROJECT",
  "PROJECT_UPDATED",
  "PROJECT_DELETED",
  "NEW_CLIENT",
  "CLIENT_UPDATED",
  "CLIENT_DELETED",
  "NEW_TASK",
  "TASK_UPDATED",
  "TASK_DELETED",
] as const;

export type Revision = "original" | "revision";

export function manifest(revision: Revision) {
  const label = "Platform checks";
  const iconPath = "/icon.svg";
  return {
    key: "platform-checks-9ea7091a",
    schemaVersion: "1.6",
    name: label,
    iconPath,
    description:
      "Development workspace for verifying Clockify add-on integrations.",
    baseUrl: "https://es-addon.wrongendpoint.com",
    minimalSubscriptionPlan: "FREE",
    scopes: Object.values(generated.v1_6.ClockifyScope),
    components: locations.map((type) => ({
      type,
      path: "/view/" + type,
      accessLevel: "ADMINS" as const,
      iconPath,
      label:
        type === "sidebar" && revision === "revision" ? label + " B" : label,
      ...(type === "widget" && { width: 40, height: 30 }),
    })),
    lifecycle: lifecycle.map((type) => ({ type, path: "/lifecycle/" + type })),
    webhooks: events.map((event) => ({ event, path: "/events/" + event })),
    settings: {
      tabs: [
        {
          id: "general",
          name: "General",
          settings: [
            {
              id: "details",
              name: "Show build details",
              type: "CHECKBOX",
              accessLevel: "ADMINS",
              value: true,
            },
          ],
        },
      ],
    },
  } satisfies ClockifyManifest<"1.6">;
}
