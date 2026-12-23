import { html, table } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { minorToMajor, minorUnits } from "@apet97/clockify115-sdk/domain";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import type { Refusal } from "../lib/clockify.js";
import { dayName } from "../lib/settings.js";
import {
  database,
  MAX_BUILD_ATTEMPTS,
  readSettings,
  reportCount,
  reports,
  type Delivery,
  type Outcome,
  type Report,
  type Saved,
} from "../lib/store.js";
import { label } from "../lib/subjects.js";
import type { Amount, Line } from "../lib/summary.js";

const REPORTS_SHOWN = 52;
const HOUR_S = 3600;
const WITHOUT_PROJECT = "Without project";

const REFUSALS: Readonly<Record<Refusal, string>> = {
  plan: "Clockify refused the report: the plan of the workspace does not include it.",
  permission:
    "Clockify refused the report: the add-on does not have the permission.",
  unknown: "Clockify refused the report and gave no reason.",
};

const hours = (seconds: number) => `${(seconds / HOUR_S).toFixed(2)} h`;

function amount(value: Amount): string {
  switch (value.kind) {
    case "known":
      return value.byCurrency.length === 0
        ? "0"
        : value.byCurrency
            .map(({ currency, minor }) =>
              new Intl.NumberFormat("en-US", {
                style: "currency",
                currency,
              }).format(minorToMajor(minorUnits(minor))),
            )
            .join(", ");
    case "hidden":
      return "Hidden from the add-on";
    case "unknown":
      return "Unknown";
  }
}

const HOUR_MS = 3_600_000;

function status(outcome: Outcome): string {
  switch (outcome.status) {
    case "ready":
      return "Ready";
    case "forbidden":
      return REFUSALS[outcome.refusal];
    case "failed":
      return outcome.attempts < MAX_BUILD_ATTEMPTS
        ? `${outcome.problem} The add-on tries again in one hour.`
        : `${outcome.problem} The add-on stopped after ${outcome.attempts} attempts.`;
  }
}

function delivery(value: Delivery, now: number): string {
  switch (value.status) {
    case "none":
      return "Not sent: no webhook URL";
    case "waiting":
      return "Waiting for the next run";
    case "retrying":
      return `${value.problem} The add-on sends again ${value.sendAt - now <= HOUR_MS ? "in one hour" : `after ${new Date(value.sendAt).toISOString().slice(0, 16)} UTC`}.`;
    case "delivered":
      return value.sends === 1
        ? "Delivered"
        : `Delivered after ${value.sends} sends`;
    case "blocked":
      return `Not delivered. ${value.problem} Correct the webhook URL or save the settings again, and the add-on sends the report.`;
    case "failed":
      return `Not delivered. ${value.problem}`;
  }
}

const week = ({ week }: Report) =>
  `${week.firstDay} to ${week.lastDay} (${week.timeZone})`;

const ready =
  (show: (outcome: Extract<Outcome, { status: "ready" }>) => string) =>
  ({ outcome }: Report) =>
    outcome.status === "ready" ? show(outcome) : "";

const reportsTable = (rows: readonly Report[], total: number, now: number) =>
  table({
    caption: "Weekly reports",
    rows,
    total,
    key: (row) => row.week.firstDay,
    order: (a, b) => b.week.firstDay.localeCompare(a.week.firstDay),
    empty: "There are no reports yet.",
    columns: [
      { label: "Week", value: week, rowHeader: true },
      { label: "Status", value: (row) => status(row.outcome) },
      {
        label: "Time",
        value: ready(({ summary }) => hours(summary.totals.seconds)),
      },
      {
        label: "Billable time",
        value: ready(({ summary }) => hours(summary.totals.billableSeconds)),
      },
      {
        label: "Billable amount",
        value: ready(({ summary }) => amount(summary.totals.billableAmount)),
      },
      {
        label: "Delivery",
        value: ready((outcome) => delivery(outcome.delivery, now)),
      },
    ],
  });

const linesTable = (caption: string, lines: readonly Line[], none: string) =>
  table({
    caption,
    rows: lines,
    key: (line) => (line.subject.kind === "none" ? "" : line.subject.id),
    empty: "There is no time in this week.",
    columns: [
      {
        label: "Name",
        value: (line) => label(line.subject, none),
        rowHeader: true,
      },
      { label: "Time", value: (line) => hours(line.seconds) },
      { label: "Billable time", value: (line) => hours(line.billableSeconds) },
      {
        label: "Billable amount",
        value: (line) => amount(line.billableAmount),
      },
    ],
  });

function schedule(saved: Saved | undefined) {
  if (!saved)
    return html`<p>
      Open the settings of the add-on to choose the day, the hour and the
      webhook URL. The first report comes after the first save.
    </p>`;
  const hour = String(saved.hour).padStart(2, "0");
  return html`<p>
    The add-on builds the report of the last full week each
    ${dayName(saved.day)} at ${hour}:00 (${saved.timeZone}).
    ${
      saved.destination.kind === "url"
        ? "It sends each new report once to the webhook URL."
        : "It sends no reports, because the settings have no webhook URL."
    }
    After a stop of more than one week, it builds only the newest week.
  </p>`;
}

const handler: ComponentHandler<"components.reports"> = async (ctx) => {
  const db = database(ctx.db);
  const installation = { workspaceId: ctx.workspaceId, addonId: ctx.addonId };
  const stored = await reports(db, installation, REPORTS_SHOWN);
  const saved = await readSettings(db, installation);
  const body = [
    schedule(saved),
    saved?.readProblem
      ? html`<p>
          <strong
            >${saved.readProblem} The add-on tries again in one hour.</strong
          >
        </p>`
      : "",
    reportsTable(stored, await reportCount(db, installation), ctx.now()),
  ];
  const latest = stored.find(({ outcome }) => outcome.status === "ready");
  if (latest?.outcome.status === "ready") {
    const { summary } = latest.outcome;
    body.push(
      html`<h2>Week ${week(latest)}</h2>
        <p>
          Each line is rounded on its own, so the lines can add up to a little
          more or less than the total.
        </p>`,
      linesTable("Projects", summary.projects, WITHOUT_PROJECT),
      linesTable("Users", summary.users, ""),
    );
  }
  return defineComponent({ ...page("components.reports"), body })(ctx);
};
export default handler;
