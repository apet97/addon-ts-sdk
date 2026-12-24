import {
  dropdownMultiple,
  link,
  text,
} from "@apet97/clockify-addon-sdk/define";
import { secret, type Column } from "@apet97/clockify-addon-sdk/ui/blocks";
import { minorToMajor, minorUnits } from "@apet97/clockify115-sdk/domain";
import { MIN_SECRET_LENGTH, SIGNATURE_HEADER } from "./delivery.js";
import {
  assertNever,
  DEFAULT_THRESHOLDS,
  DEFAULT_TIME_ZONE,
  LISTED_ALERTS,
  type Alert,
  type Tracked,
} from "./budgets.js";

/** The fields of the settings form. `set` says whether a signing secret is saved. */
export const configFields = (set: boolean) => [
  text({
    id: "thresholds",
    name: "Thresholds",
    value: DEFAULT_THRESHOLDS.join(", "),
    required: true,
    description:
      "Percentages of each budget, separated by commas. A budget raises one alert each time its use reaches one of them.",
  }),
  link({
    id: "destination",
    name: "Webhook URL",
    value: "",
    description:
      "Each alert is posted once to this https address. Leave it empty to list the alerts here only.",
  }),
  secret({
    id: "secret",
    name: "Signing secret",
    set,
    description: `At least ${MIN_SECRET_LENGTH} characters. The receiver checks the ${SIGNATURE_HEADER} header with it.`,
  }),
  text({
    id: "timeZone",
    name: "Time zone of budget periods",
    value: DEFAULT_TIME_ZONE,
    required: true,
    description: "An IANA time zone, such as Europe/Berlin.",
  }),
];

/**
 * How an alert is named in the acknowledge form. No number follows the name of the project, because a browser moves a
 * number that follows a Hebrew or Arabic name to its other side.
 */
export function alertLabel(alert: Alert): string {
  return `Alert ${alert.number}: ${alert.percent} % of the ${alert.unit} budget of ${alert.projectName}`;
}

/** The field that picks alerts to acknowledge from the given ones. */
export function acknowledgeField(choices: readonly Alert[]) {
  return dropdownMultiple({
    id: "alerts",
    name: "Alerts to acknowledge",
    allowedValues: choices.map(alertLabel),
    value: [],
    required: true,
    ...(choices.length >= LISTED_ALERTS && {
      description: `The newest ${LISTED_ALERTS}. If there are more, they follow when you acknowledge these.`,
    }),
  });
}

const amountOf = (
  unit: "time" | "money",
  value: number,
  currency: string | null,
) =>
  unit === "time"
    ? `${(value / 3600).toFixed(1)} h`
    : currency
      ? new Intl.NumberFormat("en", { style: "currency", currency }).format(
          minorToMajor(minorUnits(value)),
        )
      : minorToMajor(minorUnits(value)).toFixed(2);
export const at = (instant: number) =>
  new Date(instant).toISOString().slice(0, 16) + " UTC";

function usedText(budget: Tracked): string {
  if (budget.unit === "money" && budget.spent?.kind === "hidden")
    return "Clockify hides rates from this add-on.";
  if (budget.unit === "money" && budget.spent?.kind === "mixed")
    return "The report has amounts in more than one currency.";
  if (budget.used === null) return "After the next recompute.";
  const currency =
    budget.spent?.kind === "known" ? budget.spent.currency : null;
  const used = `${amountOf(budget.unit, budget.used, currency)} (${Math.floor((budget.used * 100) / budget.amount)} %)`;
  switch (budget.overAtSetup.kind) {
    case "none":
      return used;
    case "threshold":
      return `${used}, already over ${budget.overAtSetup.percent} % at setup`;
    default:
      return assertNever(budget.overAtSetup);
  }
}

/** Table columns for each budget in its current period. */
export const budgetColumns: readonly Column<Tracked>[] = [
  {
    label: "Project",
    value: ({ projectName }) => projectName,
    rowHeader: true,
  },
  {
    label: "Budget",
    value: (budget) =>
      `${amountOf(budget.unit, budget.amount, budget.spent?.kind === "known" ? budget.spent.currency : null)}${budget.reset === "none" ? "" : ` each ${budget.reset}`}`,
  },
  { label: "Used", value: usedText },
  {
    label: "Since",
    value: ({ periodStart }) => (periodStart === null ? "" : at(periodStart)),
  },
  {
    label: "Counts",
    value: (budget) =>
      budget.unit === "time"
        ? budget.billableOnly
          ? "Billable time"
          : "All time"
        : budget.expenses
          ? "Billable amounts. Expenses are not counted."
          : "Billable amounts",
  },
];

const deliveries = {
  pending: "Waiting to send",
  blocked: "Not delivered",
  delivered: "Delivered",
  refused: "Not delivered",
  uncertain: "Sent, without a confirmation",
  unsent: "Not sent: no webhook URL",
} as const;

/** Table columns for each alert. */
export const alertColumns: readonly Column<Alert>[] = [
  { label: "Alert", value: ({ number }) => number, rowHeader: true },
  { label: "Project", value: ({ projectName }) => projectName },
  {
    label: "Threshold",
    value: ({ percent, unit }) => `${percent} % of the ${unit} budget`,
  },
  {
    label: "Used",
    value: ({
      unit,
      used,
      budget,
      currency,
      periodStart,
      periodEnd,
      raisedAt,
    }) =>
      `${amountOf(unit, used, currency)} of ${amountOf(unit, budget, currency)}` +
      // Without its period, an alert about an ended one reads as one about the period that runs.
      (periodEnd !== null && periodEnd <= raisedAt
        ? `, from ${at(periodStart)} to ${at(periodEnd)}`
        : ""),
  },
  { label: "Raised", value: ({ raisedAt }) => at(raisedAt) },
  {
    label: "Delivery",
    value: ({ delivery, reason }) =>
      deliveries[delivery] +
      (reason ? `: ${reason}` : "") +
      (delivery === "blocked"
        ? " Correct the webhook URL or save the settings again to send it."
        : ""),
  },
  {
    label: "Acknowledged",
    value: ({ acknowledgedAt }) =>
      acknowledgedAt === null ? "No" : at(acknowledgedAt),
  },
];
