import {
  dropdown,
  listAll,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import {
  date,
  form,
  FormError,
  html,
  parseQuery,
  table,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { invoicePreview } from "../lib/preview.js";

const handler: ComponentHandler<"components.preview"> = async (ctx) => {
  const projects = await listAll(ctx.clockify.projects.list);
  // A client without a project has nothing to bill, so the projects name every client that matters.
  const clients = new Map(
    projects.flatMap(({ clientId, clientName }) =>
      clientId ? [[clientId, clientName || clientId] as const] : [],
    ),
  );
  const ids = [...clients.keys()].sort((a, b) =>
    clients.get(a)!.localeCompare(clients.get(b)!),
  );
  const [first] = ids;
  if (!first)
    return defineComponent({
      ...page("components.preview"),
      body: html`<p>No project has a client, so there is nothing to bill.</p>`,
    })(ctx);

  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const month = localPeriod(dayIn(ctx.now(), timeZone), {
    timeZone,
    period: "month",
  });
  const fields = [
    {
      ...dropdown({
        id: "clientId",
        name: "Client",
        value: first,
        allowedValues: ids,
        required: true,
      }),
      labels: Object.fromEntries(clients),
    },
    date({ id: "from", name: "From", value: month.from, required: true }),
    date({ id: "to", name: "To", value: month.through, required: true }),
  ];
  const { clientId, from, to } = parseQuery(fields, ctx.request.query);
  if (to < from) throw new FormError({ to: "Choose a day after From." });
  const { currency, lines, total } = await invoicePreview(
    ctx.clockify,
    projects.filter((project) => project.clientId === clientId),
    ctx.days(from, to, timeZone),
  );
  // A workspace can name no currency, and Intl.NumberFormat refuses an empty code.
  const money = new Intl.NumberFormat(
    "en-US",
    currency
      ? { style: "currency", currency }
      : { minimumFractionDigits: 2, maximumFractionDigits: 2 },
  );
  return defineComponent({
    ...page("components.preview"),
    body: [
      form({
        id: "invoice",
        fields,
        submit: "Show",
        values: { clientId, from, to },
      }),
      html`<p>
        Billable entries that start from ${from} to ${to}, each rounded up to
        the next quarter hour. The days are in the time zone ${timeZone}.
      </p>`,
      table({
        caption: `Invoice for ${clients.get(clientId)!}`,
        rows: lines,
        key: ({ projectId }) => projectId,
        order: (a, b) => a.projectName.localeCompare(b.projectName),
        empty: "There is nothing to bill in this range.",
        columns: [
          {
            label: "Project",
            value: ({ projectName }) => projectName,
            rowHeader: true,
          },
          { label: "Hours", value: ({ hours }) => hours.toFixed(2) },
          { label: "Amount", value: ({ amount }) => money.format(amount) },
        ],
      }),
      html`<p><strong>Total: ${money.format(total)}</strong></p>`,
    ],
  })(ctx);
};
export default handler;
