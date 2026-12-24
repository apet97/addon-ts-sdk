import {
  dropdown,
  dropdownMultiple,
  text,
} from "@apet97/clockify-addon-sdk/define";
import {
  date,
  form,
  hidden,
  html,
  list,
  parseQuery,
  secret,
  table,
  type Html,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import {
  readSettings,
  shownDays,
  type Content,
  type Settings,
  type Span,
} from "../lib/events.js";
import { CalendarProblem } from "../lib/ics.js";
import {
  loadPlan,
  REFUSALS,
  refusalKey,
  type Line,
  type Plan,
} from "../lib/plan.js";
import { addressOf, ownerOf, readRules, type Rule } from "../lib/store.js";

const SPANS = { week: "The week of the day", day: "Only the day" };

/** Two projects can have one name, so the client is part of the label. */
const projectName = ({ projects }: Settings, id: string | null) => {
  if (!id) return "No project";
  const project = projects.get(id);
  if (!project) return "An archived or deleted project";
  return project.clientName
    ? `${project.name} (${project.clientName})`
    : project.name;
};
const tagNames = ({ tags }: Settings, ids: readonly string[]) =>
  ids
    .map((id) => tags.get(id)?.name ?? "An archived or deleted tag")
    .join(", ");

/** The names of the tasks that the rules name, by ID. The page reads no other task. */
const taskNames = (rules: readonly Rule[]) =>
  new Map(rules.flatMap(({ task }) => (task ? [[task.id, task.name]] : [])));

/** An entry in one line, in the time zone of the person. */
function entryText(
  settings: Settings,
  tasks: ReadonlyMap<string, string>,
  entry: Content,
) {
  const at = (instant: string) =>
    new Date(instant).toLocaleString("sv-SE", {
      timeZone: settings.timeZone,
      dateStyle: "short",
      timeStyle: "short",
    });
  const start = at(entry.start);
  const end = entry.end ? at(entry.end) : "now";
  const sameDay = start.slice(0, 10) === end.slice(0, 10);
  const tags = tagNames(settings, entry.tagIds);
  return [
    `${start}–${sameDay ? end.slice(11) : end}`,
    entry.description,
    projectName(settings, entry.projectId),
    ...(entry.taskId
      ? [
          `Task: ${tasks.get(entry.taskId) ?? "one that is in none of your rules"}`,
        ]
      : []),
    ...(tags ? [tags] : []),
  ].join(" · ");
}

function linesTable(
  settings: Settings,
  tasks: ReadonlyMap<string, string>,
  { from, to, lines }: Plan,
  refusals: Readonly<Record<string, string>>,
) {
  const rows = lines.map((line, index) => ({ ...line, index }));
  return table({
    caption: `Plan from ${from} to ${to}`,
    rows,
    key: ({ index }) => String(index),
    order: (a, b) => a.index - b.index,
    empty: "Your calendar has no event on these days.",
    pageSize: 100,
    columns: [
      { label: "Day", value: ({ day }) => day, rowHeader: true },
      { label: "Event", value: ({ title }) => title },
      {
        label: "Entry now",
        value: ({ before }) => before && entryText(settings, tasks, before),
      },
      {
        label: "Entry after",
        value: ({ write, after }) =>
          write === "delete"
            ? "Deleted"
            : after && entryText(settings, tasks, after),
      },
      {
        label: "What happens",
        value: (line) => [
          line.problem ? `Not written. ${line.problem}` : line.note,
          line.write && refusals[refusalKey(line)] !== undefined
            ? ` Last time: ${refusals[refusalKey(line)]}`
            : "",
        ],
      },
      {
        label: "Decide",
        value: ({ choice, index }: Line & { index: number }) =>
          choice &&
          form({
            id: `choose-${index}`,
            action: "/actions/choose",
            fields: [
              hidden({ id: "event", value: choice.occurrence }),
              hidden({ id: "day", value: choice.day }),
              hidden({ id: "choice", value: choice.to }),
            ],
            submit: choice.to === "out" ? "Leave out" : "Bring in",
          }),
      },
    ],
  });
}

function rulesPart(settings: Settings, rules: readonly Rule[]): Html[] {
  return [
    html`<h2>Rules</h2>
      <p>
        A rule matches a title that has its keyword as whole words. The rule
        with the longest keyword wins. An event without a rule stays out of
        Clockify.
      </p>`,
    table({
      caption: "Your rules",
      rows: rules.map((rule, index) => ({ ...rule, index })),
      key: ({ keyword }) => keyword,
      empty: "No rules yet.",
      columns: [
        { label: "Keyword", value: ({ keyword }) => keyword, rowHeader: true },
        {
          label: "Project",
          value: ({ projectId }) => projectName(settings, projectId),
        },
        { label: "Task", value: ({ task }) => task?.name },
        { label: "Tags", value: ({ tagIds }) => tagNames(settings, tagIds) },
        {
          label: "Change",
          value: ({ keyword, index }) =>
            form({
              id: `remove-${index}`,
              action: "/actions/removeRule",
              fields: [hidden({ id: "keyword", value: keyword })],
              submit: "Remove",
            }),
        },
      ],
    }),
    form({
      id: "add-rule",
      action: "/actions/addRule",
      fields: [
        text({
          id: "keyword",
          name: "Keyword",
          description: "One or more words of the title, such as standup.",
          value: "",
          required: true,
        }),
        {
          ...dropdown({
            id: "project",
            name: "Project",
            value: "",
            allowedValues: [...settings.projects.keys()],
            required: true,
          }),
          labels: Object.fromEntries(
            [...settings.projects.keys()].map((id) => [
              id,
              projectName(settings, id),
            ]),
          ),
        },
        text({
          id: "task",
          name: "Task",
          description: "The name of a task of the project, or empty.",
          value: "",
        }),
        {
          ...dropdownMultiple({
            id: "tags",
            name: "Tags",
            value: [],
            allowedValues: [...settings.tags.keys()],
          }),
          labels: Object.fromEntries(
            [...settings.tags].map(([id, { name }]) => [id, name]),
          ),
        },
      ],
      submit: "Save rule",
      values: {},
    }),
  ];
}

const handler: ComponentHandler<"components.calendar"> = async (ctx) => {
  const settings = await readSettings(ctx);
  const fields = [
    date({
      id: "day",
      name: "Day",
      value: dayIn(ctx.now(), settings.timeZone),
      required: true,
    }),
    {
      ...dropdown({
        id: "span",
        name: "Show",
        value: "week",
        allowedValues: Object.keys(SPANS),
        required: true,
      }),
      labels: SPANS,
    },
  ];
  const { day, span } = parseQuery(fields, ctx.request.query);
  const connected =
    (await ctx.secrets.get(addressOf(ctx.userId))) !== undefined;
  const rules = await readRules(ownerOf(ctx));
  const body: Html[] = [];
  if (connected) {
    body.push(
      form({ id: "period", fields, submit: "Show", values: { day, span } }),
    );
    try {
      const plan = await loadPlan(
        ctx,
        settings,
        shownDays(day, span as Span, settings),
      );
      const refusals = await ctx.storage.get<Record<string, string>>(
        REFUSALS,
        ctx.userId,
      );
      if (plan) {
        body.push(
          html`<p>Times are in ${plan.timeZone}.</p>`,
          linesTable(settings, taskNames(rules), plan, refusals?.value ?? {}),
        );
        const writes = plan.lines.filter(
          ({ write, problem }) => write && !problem,
        ).length;
        if (writes)
          body.push(
            form({
              id: "accept",
              action: "/actions/accept",
              fields: [
                hidden({ id: "day", value: day }),
                hidden({ id: "span", value: span }),
                hidden({ id: "plan", value: plan.digest }),
              ],
              submit: `Accept this ${span} (${writes} ${writes === 1 ? "change" : "changes"})`,
            }),
          );
        else body.push(html`<p>There is nothing to accept.</p>`);
        if (plan.unread.length)
          body.push(
            html`<h2>Events that the add-on cannot read</h2>
              <p>They get no entry here. An entry that they have stays.</p>`,
            list({
              label: "Events that the add-on cannot read",
              items: plan.unread,
              empty: "",
              value: ({ title, reason }) => `${title}: ${reason}`,
              key: ({ title, reason }) => `${title}: ${reason}`,
            }),
          );
      }
    } catch (error) {
      if (!(error instanceof CalendarProblem)) throw error;
      body.push(
        html`<p>
          Your calendar cannot be read now. ${error.message} There is no plan,
          and no entry changes.
        </p>`,
      );
    }
  } else
    body.push(
      html`<p>
        Connect your calendar first. Only you can see its address and its
        events. An admin cannot see them.
      </p>`,
    );
  body.push(...rulesPart(settings, rules));
  body.push(
    html`<h2>Your calendar</h2>`,
    form({
      id: "connect",
      action: "/actions/connect",
      fields: [
        secret({
          id: "address",
          name: "Private iCal address",
          description:
            "In Google Calendar: Settings, your calendar, Secret address in iCal format.",
          set: connected,
        }),
      ],
      submit: connected ? "Save address" : "Connect",
    }),
  );
  return defineComponent({ ...page("components.calendar"), body })(ctx);
};
export default handler;
