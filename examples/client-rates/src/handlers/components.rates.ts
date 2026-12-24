import {
  dropdown,
  listAll,
  number,
  userNames,
  viewerCalendar,
  workspaceCurrency,
} from "@apet97/clockify-addon-sdk/define";
import {
  sql,
  sqlInt,
  sqlText,
  type SqlRow,
} from "@apet97/clockify-addon-sdk/stores/sql";
import {
  date,
  form,
  hidden,
  html,
  rowPart,
  table,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { EVERYBODY, money } from "../lib/rules.js";
import {
  choiceOf,
  clientRates,
  database,
  handMade,
  lastRun,
  type HandMade,
  type Reason,
} from "../lib/store.js";

const reasons: Record<Reason, string> = {
  group:
    "The person reaches this private project only through a user group. Add the person to the project in Clockify to give them their own rate.",
  refused: "Clockify refused it. The add-on tries again within an hour.",
  unanswered:
    "Clockify did not confirm it. The add-on tries again within an hour.",
};

const handler: ComponentHandler<"components.rates"> = async (ctx) => {
  const { clockify, workspaceId } = ctx;
  const { query } = ctx.request;
  const db = database(ctx.db);
  const [{ timeZone }, clients, active, names, standard] = await Promise.all([
    viewerCalendar(clockify, ctx.claims),
    listAll(clockify.clients.list),
    listAll(clockify.users.list, { status: "ACTIVE", "include-roles": false }),
    userNames(clockify),
    workspaceCurrency(clockify),
  ]);
  const byId = new Map(clients.map((client) => [client.id, client]));
  /** A project without a client has an empty ID. */
  const clientName = (id: string) =>
    byId.get(id)?.name ?? (id && "A deleted client");
  const currency = (id: string) => byId.get(id)?.currencyCode ?? standard;
  const person = (id: string) =>
    id === EVERYBODY
      ? "Everybody"
      : (names.get(id) ?? "Someone who left the workspace");
  const day = (at: number) => dayIn(at, timeZone);
  const works = new Set(active.map(({ id }) => id));
  /** The add-on writes no own rate for a person who left. */
  const waits = ({ userId, shared }: HandMade) =>
    userId !== EVERYBODY && !shared && !works.has(userId);

  const saved = (await clientRates(db, workspaceId)).sort(
    (a, b) =>
      clientName(a.clientId).localeCompare(clientName(b.clientId)) ||
      Number(a.userId !== EVERYBODY) - Number(b.userId !== EVERYBODY) ||
      person(a.userId).localeCompare(person(b.userId)),
  );
  const ratesPart = rowPart(query, { name: "rates" });
  const toDecide = await handMade(db, workspaceId);
  const decide = async (caption: string, name: string, listed: HandMade[]) => {
    const part = rowPart(query, { name });
    const rows = await Promise.all(
      listed
        .slice(part.offset, part.offset + part.limit)
        .map(async (row) => ({ ...row, choice: await choiceOf([row]) })),
    );
    return table({
      caption,
      rows,
      total: listed.length,
      part,
      key: (row) => `${row.projectId}-${row.userId}`,
      empty: "No rate that a person set differs from the client's rate.",
      columns: [
        {
          label: "Project",
          value: (row) => row.projectName,
          rowHeader: true,
        },
        { label: "Client", value: (row) => clientName(row.clientId) },
        {
          label: "Person",
          value: (row) => person(row.userId),
          rowHeader: true,
        },
        {
          label: "Rate on the project",
          value: (row) => money(row.amount, currency(row.clientId)),
        },
        {
          label: "Client's rate",
          value: (row) =>
            money(row.clientAmount, currency(row.clientId)) +
            (row.shared ? " (for everybody)" : ""),
        },
        {
          label: "Decide",
          value: (row) =>
            row.allowed
              ? waits(row)
                ? "The client's rate waits until the person is active again."
                : "The client's rate comes within an hour."
              : form({
                  id: `use-${row.projectId}-${row.userId || "everybody"}`,
                  action: "/actions/use",
                  fields: [hidden({ id: "choice", value: row.choice })],
                  submit: "Use the client's rate",
                }),
        },
      ],
    });
  };
  const byHand = toDecide.filter(({ found }) => !found);
  const found = toDecide.filter((row) => row.found);
  const open = toDecide.filter(({ allowed }) => !allowed).length;
  const gaps = await db.run(
    sql(
      "SELECT g.project_id, g.user_id, g.project_name, g.reason, p.client_id FROM gaps g LEFT JOIN known_projects p ON p.workspace_id = g.workspace_id AND p.project_id = g.project_id WHERE g.workspace_id = ? ORDER BY g.project_name, g.project_id, g.user_id",
      [workspaceId],
    ),
  );
  const gapPart = rowPart(query, { name: "missing" });
  const logPart = rowPart(query, { name: "log" });
  const [counted] = await db.run(
    sql(
      "SELECT COUNT(*) AS n FROM changes WHERE workspace_id = ? AND done = 1",
      [workspaceId],
    ),
  );
  const log = await db.run(
    sql(
      "SELECT c.change_id, c.sent_at, c.project_name, c.user_id, c.old_amount, c.old_currency, c.new_amount, c.new_currency, c.since_at, c.joined, p.client_id FROM changes c LEFT JOIN known_projects p ON p.workspace_id = c.workspace_id AND p.project_id = c.project_id WHERE c.workspace_id = ? AND c.done = 1 ORDER BY c.sent_at DESC, c.joined, c.change_id LIMIT ? OFFSET ?",
      [workspaceId, logPart.limit, logPart.offset],
    ),
  );
  /** It tells two projects with the same name apart. */
  const clientNow = {
    label: "Client now",
    value: ({ client_id: id }: SqlRow) =>
      id === null
        ? "The project is deleted."
        : clientName(sqlText(id, "client_id")) || "none",
  };
  const run = await lastRun(db, workspaceId);
  const time = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const amount = (value: unknown, code: unknown) =>
    sqlInt(value, "amount")
      ? money(sqlInt(value, "amount"), sqlText(code, "currency"))
      : "none";
  const choices = clients
    .filter(({ archived }) => !archived)
    .sort((a, b) => a.name.localeCompare(b.name));

  return defineComponent({
    ...page("components.rates"),
    body: [
      html`<p>
        ${
          run.endedAt === undefined
            ? "The add-on has not compared the projects yet."
            : `Last comparison with the projects: ${time.format(run.endedAt)}.`
        }
        ${
          run.endedAt !== undefined &&
          !run.complete &&
          "It did not reach every project. The next one starts within an hour."
        }
      </p>`,
      form({ id: "refresh", fields: [], submit: "Refresh" }),
      choices.length === 0
        ? html`<p>Add a client in Clockify first.</p>`
        : form({
            id: "save",
            action: "/actions/save",
            fields: [
              {
                ...dropdown({
                  id: "client",
                  name: "Client",
                  allowedValues: choices.map(({ id }) => id),
                  value: choices[0]!.id,
                  required: true,
                }),
                labels: Object.fromEntries(
                  choices.map(({ id, name }) => [
                    id,
                    `${name} (${currency(id)})`,
                  ]),
                ),
              },
              {
                ...dropdown({
                  id: "person",
                  name: "Person",
                  allowedValues: ["everybody", ...active.map(({ id }) => id)],
                  value: "everybody",
                  required: true,
                }),
                labels: {
                  everybody: "Everybody",
                  ...Object.fromEntries(
                    active.map(({ id }) => [id, person(id)]),
                  ),
                },
              },
              number({
                id: "rate",
                name: "Hourly rate",
                value: 0,
                required: true,
                fractions: true,
              }),
              date({
                id: "since",
                name: "Counts from",
                description:
                  "The rate changes billable time from this day on, also time that is on an invoice or waits for approval. On a project that came from another client, it counts from the move at the earliest. A person's own rate comes before the one for everybody, and with task rates switched on, a task's own rate comes before both.",
                value: day(ctx.now()),
                required: true,
              }),
            ],
            submit: "Save rate",
            values: { since: day(ctx.now()) },
          }),
      table({
        caption: "Rates of the clients",
        rows: saved.slice(ratesPart.offset, ratesPart.offset + ratesPart.limit),
        total: saved.length,
        part: ratesPart,
        key: (rate) => `${rate.clientId}-${rate.userId}`,
        empty: "No client has a rate yet.",
        columns: [
          {
            label: "Client",
            value: (rate) => clientName(rate.clientId),
            rowHeader: true,
          },
          {
            label: "Person",
            value: (rate) => person(rate.userId),
            rowHeader: true,
          },
          {
            label: "Hourly rate",
            value: (rate) => money(rate.amount, currency(rate.clientId)),
          },
          { label: "Counts from", value: (rate) => day(rate.since) },
          {
            label: "Change",
            value: (rate) =>
              form({
                id: `remove-${rate.clientId}-${rate.userId || "everybody"}`,
                action: "/actions/remove",
                fields: [
                  hidden({ id: "client", value: rate.clientId }),
                  hidden({ id: "person", value: rate.userId || "everybody" }),
                ],
                submit: "Remove",
              }),
          },
        ],
      }),
      await decide("Rates set by hand", "hand", byHand),
      found.length > 0 &&
        (await decide(
          "Rates from before the first comparison",
          "found",
          found,
        )),
      open > 1 &&
        form({
          id: "use-all",
          action: "/actions/use",
          fields: [hidden({ id: "choice", value: await choiceOf(toDecide) })],
          submit: `Use the client's rate for all ${toDecide.length}`,
        }),
      table({
        caption: "Rates that are missing on a project",
        rows: gaps.slice(gapPart.offset, gapPart.offset + gapPart.limit),
        total: gaps.length,
        part: gapPart,
        key: (row) => `${String(row.project_id)}-${String(row.user_id)}`,
        empty: "Every rate is where it belongs.",
        columns: [
          {
            label: "Project",
            value: (row) => sqlText(row.project_name, "project_name"),
            rowHeader: true,
          },
          {
            label: "Person",
            value: (row) => person(sqlText(row.user_id, "user_id")),
          },
          {
            label: "Reason",
            value: (row) => reasons[sqlText(row.reason, "reason") as Reason],
          },
          clientNow,
        ],
      }),
      table({
        caption: "What the add-on changed in Clockify",
        rows: log,
        total: sqlInt(counted?.n, "n"),
        part: logPart,
        key: (row) => sqlText(row.change_id, "change_id"),
        empty: "The add-on changed nothing in Clockify yet.",
        columns: [
          {
            label: "When",
            value: (row) => time.format(sqlInt(row.sent_at, "sent_at")),
          },
          {
            label: "Project",
            value: (row) => sqlText(row.project_name, "project_name"),
            rowHeader: true,
          },
          {
            label: "Person",
            value: (row) =>
              person(sqlText(row.user_id, "user_id")) +
              (row.joined === 1 ? " (is now a member of the project)" : ""),
          },
          {
            label: "Before",
            value: (row) => amount(row.old_amount, row.old_currency),
          },
          {
            label: "After",
            value: (row) => amount(row.new_amount, row.new_currency),
          },
          {
            label: "Counts from",
            value: (row) => day(sqlInt(row.since_at, "since_at")),
          },
          clientNow,
        ],
      }),
    ],
  })(ctx);
};
export default handler;
