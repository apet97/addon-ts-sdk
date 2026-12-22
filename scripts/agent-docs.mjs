import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { format, resolveConfig } from "prettier";
import ts from "typescript";
import schema from "../create-clockify-addon/addon.spec.schema.json" with { type: "json" };
import { decisionPoints } from "../create-clockify-addon/src/decisions.mjs";
import { shapeRows, shapes } from "../create-clockify-addon/src/shapes.mjs";
import { compileSpec } from "../create-clockify-addon/src/compile.mjs";
import { project, skillFiles } from "../create-clockify-addon/src/project.mjs";
import { generateFromSpec } from "../create-clockify-addon/src/spec.mjs";
import { recordHandlers, recordSpecs } from "./agent-recipes.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));
/** The names of the records, steps and faults that checkInvariants adds, from their type. */
const defaults = [
  .../export type DefaultName =([^;]*);/
    .exec(
      readFileSync(
        join(repository, "addon-sdk/src/testing/invariants.ts"),
        "utf8",
      ),
    )[1]
    .matchAll(/"([^"]+)"/g),
].map(([, name]) => name);
const skill = "create-clockify-addon/skill";
const recipesPath = "node_modules/create-clockify-addon/skill/references/";
/**
 * The longest skill page and the longest recipe, in bytes. The shell of an agent shows an answer up to about 12,000
 * characters. It cuts a longer one to a preview of 2 KB, and the agent then works without the page.
 */
const longest = { entry: 8_000, recipe: 10_000 };
const define = "addon-sdk/src/define/index.ts";
const deliver = "addon-sdk/src/define/deliver.ts";
const links = "addon-sdk/src/define/links.ts";
const schedules = "addon-sdk/src/define/schedules.ts";
const nodeRuntime = "addon-sdk/src/runtime/node.ts";
const observability = "addon-sdk/src/clockify/clockify-observability.ts";
const outsideTypes = "addon-sdk/src/define/outside.ts";
const storageErrors = "addon-sdk/src/shared/errors.ts";
const installations = "addon-sdk/src/clockify/clockify-installation-store.ts";
const runtimes = {
  "addon-sdk/src/runtime/shared.ts": ["Node", "Worker"],
  [nodeRuntime]: ["Node"],
  "addon-sdk/src/runtime/worker.ts": ["Worker"],
};
const testkit = "node_modules/@apet97/clockify115-testkit/dist/";
const example = "examples/required-fields-audit/";
const examplePg = "examples/required-fields-audit-pg/";
const exampleFiles = [
  "src/handlers/webhooks.changes.ts",
  "src/handlers/settings.ts",
  "src/handlers/jobs.backfill.ts",
];
export const base = {
  specVersion: 2,
  key: "recipe",
  name: "Recipe",
  runtime: "node",
  store: "sqlite",
};
const specs = {
  ...recordSpecs,
  daily: { jobs: { digest: { every: "day", uses: ["users.list"] } } },
  monthly: {
    jobs: {
      report: {
        every: "hour",
        uses: ["timeEntries.listForUser", "users.list"],
      },
    },
  },
  managed: {
    settings: {
      kind: "managed",
      tabs: [
        {
          id: "general",
          name: "General",
          settings: [
            { id: "limit", name: "Daily hours", type: "NUMBER", value: 8 },
          ],
        },
      ],
    },
    lifecycle: { settingsUpdated: {} },
  },
  setup: {
    lifecycle: { installed: { start: "setup" } },
    jobs: { setup: { uses: ["tags.list", "tags.create"] } },
  },
  hosted: {
    settings: { kind: "hosted", actions: { backfill: { start: "backfill" } } },
    jobs: { backfill: { concurrency: "one-per-workspace" } },
  },
  page: {
    components: {
      panel: {
        type: "timeentries.action.uiblocks",
        uses: ["workspaces.get"],
        actions: { refresh: {} },
      },
    },
  },
  rules: {
    components: {
      rules: {
        type: "sidebar",
        accessLevel: "ADMINS",
        actions: {
          save: { body: { name: "string", hours: "number" } },
          remove: { body: { rule: "string" } },
        },
      },
    },
  },
  background: {
    jobs: {
      backfill: {
        concurrency: "one-per-workspace",
        uses: ["workspaces.get", "users.list", "timeEntries.listForUser"],
      },
    },
    components: {
      panel: {
        type: "sidebar",
        accessLevel: "ADMINS",
        actions: { backfill: { start: "backfill" } },
      },
    },
  },
  outside: {
    outside: {
      mail: {
        address: { variable: "MAIL_API_URL" },
        sends: ["the number of people in the workspace"],
        variables: {
          MAIL_API_KEY: {
            type: "secret",
            description: "The API key of the mail service.",
          },
          MAIL_TO: { type: "email", description: "Who gets the summary." },
        },
      },
      hook: {
        address: { typedBy: "ADMINS" },
        sends: ["the number of people in the workspace"],
      },
    },
    components: {
      panel: {
        type: "sidebar",
        accessLevel: "ADMINS",
        actions: { connect: {} },
      },
    },
    jobs: { summary: { every: "hour", uses: ["users.list"] } },
    decisions: {
      "delivery.lostAnswer": {
        choice: "send-again",
        by: "answered",
        reason: "The receiver drops a message with an ID that it knows.",
      },
    },
  },
  slack: {
    outside: {
      slack: {
        address: { url: "https://slack.com/api" },
        sends: ["a greeting for each day"],
      },
    },
    components: {
      panel: {
        type: "sidebar",
        accessLevel: "ADMINS",
        actions: { connect: {} },
      },
    },
    jobs: { greet: { every: "hour" } },
    decisions: {
      "delivery.lostAnswer": {
        choice: "leave",
        by: "answered",
        reason: "Slack does not drop a repeated message.",
      },
    },
  },
  projection: {
    projections: {
      entries: {
        source: "timeEntries",
        fields: ["projectId"],
        running: false,
        since: { days: 62 },
        changed: { uses: ["projects.get"] },
      },
    },
    views: { hours: { path: "/api/hours" } },
    migrations: [
      {
        version: 1,
        statements: [
          "CREATE TABLE projects (workspace_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (workspace_id, id))",
        ],
      },
    ],
  },
  worker: {
    runtime: "worker",
    store: "d1",
    jobs: { digest: { every: "day" } },
  },
  local: {
    views: {
      total: {
        path: "/api/week",
        uses: ["users.getCurrentUser", "timeEntries.listForUser"],
      },
      rest: {
        path: "/api/rest",
        query: { from: "date", to: "date" },
        uses: ["users.getCurrentUser", "timeEntries.listForUser"],
      },
    },
  },
  timers: {
    jobs: {
      overdue: {
        every: "hour",
        uses: [
          "timeEntries.listInProgress",
          "timeEntries.listForUser",
          "timeEntries.updateForUser",
        ],
      },
    },
  },
};

// The code of slack-message.md. The project `slack` compiles and runs it.
const slackCode = {
  answer: `const slackAnswer = (answer: unknown): DeliveryAnswer => {
  const { ok, error = "no code" } = answer as { ok?: boolean; error?: string };
  if (ok) return "accepted";
  const reason = \`Slack answered \${error}.\`;
  // Slack can answer these after it posted the message, so nobody knows whether it is there.
  if (error === "internal_error" || error === "fatal_error")
    throw new Error(reason);
  // With each other code Slack does not have the message. A code about the text is about this message. The rest can
  // end: a fault of Slack, or a wrong token, channel or right of the app.
  return /text|msg|blocks/.test(error)
    ? { refused: reason }
    : { later: reason };
};`,
  message: `// The action that saves the token writes this record after it, so each save raises the revision.
const slack = await ctx.storage.get<{ channel: string }>("settings", "slack");
const token = await ctx.secrets.get("slackToken");
if (slack && token)
  sent = await ctx.deliver("slack", {
    id,
    to: "chat.postMessage",
    headers: { authorization: \`Bearer \${token}\` },
    // The ID of a channel. The ID of a person sends a direct message.
    body: { channel: slack.value.channel, text },
    // After a save, a message that waits goes out in the next run.
    attempt: slack.revision,
    readAnswer: slackAnswer,
  });`,
};

// Written handlers that replace a recipe project's generated stub, so the recipe shows them and they are type-checked.
const written = {
  ...recordHandlers,
  outside: {
    "src/handlers/jobs.summary.ts": `import {
  forEachRecord,
  listAll,
  type DeliveryResult,
} from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";

/** One record for each message. \`result\` is what ctx.deliver said last: show its reason on a page. */
type Message = {
  service: "mail" | "hook";
  text: string;
  result?: DeliveryResult;
};
const DAY_MS = 86_400_000;

const handler: JobHandler<"jobs.summary"> = async (ctx) => {
  const day = new Date(ctx.now()).toISOString().slice(0, 10);
  // The first run of a day stores its messages, and the mail last: when it is there, all are.
  if (!(await ctx.storage.get("messages", day + "-mail"))) {
    const people = (await listAll(ctx.clockify.users.list)).length;
    const text = \`\${people} people on \${day}\`;
    if (await ctx.secrets.get("hook"))
      await ctx.storage.put("messages", day + "-hook", { service: "hook", text });
    await ctx.storage.put("messages", day + "-mail", { service: "mail", text });
  }
  // Every run goes through the messages that are not final, so one that had to wait still arrives.
  const { items } = await ctx.storage.list<Message>("messages", {
    after: new Date(ctx.now() - 30 * DAY_MS).toISOString().slice(0, 10),
  });
  // An error at one message does not stop the others.
  await forEachRecord(items, async ({ key }) => {
    // A person can change the message or the address while the job sends, so each send reads both again.
    const message = await ctx.storage.get<Message>("messages", key);
    if (!message) return;
    const { service, text, result } = message.value;
    if (result && result.status !== "waiting") return;
    const id = "summary-" + key;
    const { MAIL_API_KEY, MAIL_TO } = ctx.outside.mail.variables;
    const address = await ctx.secrets.get("hook");
    let sent: DeliveryResult | undefined;
    if (service === "mail")
      // A path continues the declared address: MAIL_API_URL + "/messages".
      sent = await ctx.deliver("mail", {
        id,
        to: "/messages",
        headers: { authorization: \`Bearer \${MAIL_API_KEY}\` },
        body: { to: MAIL_TO, text },
      });
    else if (address)
      // A typed address is given whole, as it is saved now.
      sent = await ctx.deliver("hook", { id, to: address, body: { text } });
    if (sent)
      await ctx.storage.put(
        "messages",
        key,
        { ...message.value, result: sent },
        { expectedRevision: message.revision },
      );
  });
};
export default handler;
`,
    "src/handlers/components.panel.ts": `import { form, secret } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const handler: ComponentHandler<"components.panel"> = async (ctx) => {
  // The page says whether an address is saved, and never shows it.
  const set = (await ctx.secrets.get("hook")) !== undefined;
  return defineComponent({
    ...page("components.panel"),
    body: form({
      id: "connect",
      action: "/actions/connect",
      fields: [secret({ id: "hook", name: "Webhook address", set })],
      submit: "Test and save",
    }),
  })(ctx);
};
export default handler;
`,
    "src/handlers/components.panel.actions.connect.ts": `import {
  FormError,
  parseForm,
  secret,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";

const fields = [secret({ id: "hook", name: "Webhook address", set: false })];

const handler: ActionHandler<"components.panel.actions.connect"> = async (
  ctx,
) => {
  const change = parseForm(fields, ctx.body).hook;
  if (change.kind === "keep") return { message: "Nothing changed." };
  if (change.kind === "clear") {
    await ctx.secrets.delete("hook");
    return { message: "Removed." };
  }
  const { hook } = ctx.outside;
  const address = change.secret.trim();
  // Tell the person who types an address why the add-on does not call it.
  const problem = hook.problem(address);
  if (problem) throw new FormError({ hook: problem });
  // The person waits for this answer, so the add-on calls the service itself.
  const answer = await hook
    .fetch(address, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "The summary comes here." }),
    })
    .catch(() => undefined);
  await answer?.body?.cancel();
  if (!answer?.ok)
    throw new FormError({ hook: "The address did not accept a test message." });
  await ctx.secrets.put("hook", address);
  return { message: "Saved." };
};
export default handler;
`,
  },
  slack: {
    "src/handlers/jobs.greet.ts": `import type {
  DeliveryAnswer,
  DeliveryResult,
} from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";

${slackCode.answer}

const handler: JobHandler<"jobs.greet"> = async (ctx) => {
  const id = "greeting-" + new Date(ctx.now()).toISOString().slice(0, 10);
  const text = "Good morning";
  let sent: DeliveryResult | undefined;
  ${slackCode.message}
  return sent;
};
export default handler;
`,
  },
  rules: {
    "src/handlers/components.rules.ts": `import { number, text, type DataItem } from "@apet97/clockify-addon-sdk/define";
import {
  date,
  form,
  FormError,
  hidden,
  html,
  parseQuery,
  table,
} from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";

const period = [
  date({ id: "from", name: "From", value: "2026-12-01", required: true }),
  date({ id: "to", name: "To", value: "2026-12-31", required: true }),
];

const handler: ComponentHandler<"components.rules"> = async (ctx) => {
  const { from, to } = parseQuery(period, ctx.request.query);
  if (to < from) throw new FormError({ to: "Choose a day after From." });
  // list gives 100 values at a time, so read until no more follow.
  const rules: DataItem<{ hours: number }>[] = [];
  let after: string | undefined;
  do {
    const part = await ctx.storage.list<{ hours: number }>("rules", { after });
    rules.push(...part.items);
    after = part.next;
  } while (after);
  return defineComponent({
    ...page("components.rules"),
    body: [
      // No action: the form chooses what this page shows.
      form({ id: "period", fields: period, submit: "Show", values: { from, to } }),
      html\`<p>Rules from \${from} to \${to}</p>\`,
      table({
        caption: "Rules",
        rows: rules,
        key: ({ key }) => key,
        empty: "No rules yet.",
        columns: [
          { label: "Name", value: ({ key }) => key, rowHeader: true },
          { label: "Hours", value: ({ value }) => value.hours },
          {
            label: "Change",
            // A button in each row: the hidden field names the record.
            value: ({ key }) =>
              form({
                id: \`remove-\${key}\`,
                action: "/actions/remove",
                fields: [hidden({ id: "rule", value: key })],
                submit: "Remove",
              }),
          },
        ],
      }),
      form({
        id: "save",
        action: "/actions/save",
        fields: [
          text({ id: "name", name: "Name", value: "", required: true }),
          number({
            id: "hours",
            name: "Hours",
            value: 8,
            fractions: true,
            required: true,
          }),
        ],
        submit: "Add rule",
        values: {},
      }),
    ],
  })(ctx);
};
export default handler;
`,
    "src/handlers/components.rules.actions.save.ts": `import { FormError } from "@apet97/clockify-addon-sdk/ui/blocks";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"components.rules.actions.save"> = async (ctx) => {
  const { name, hours } = ctx.body;
  // The name becomes part of a form ID on the page.
  if (!/^[\\w-]{1,40}$/.test(name))
    throw new FormError({ name: "Use letters, digits, - and _." });
  await ctx.storage.put("rules", name, { hours });
  return { message: \`Saved \${name}.\` };
};
export default handler;
`,
  },
  local: {
    "src/handlers/views.total.ts": `import {
  entryMilliseconds,
  json,
  timeEntriesIn,
  viewerCalendar,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"views.total"> = async (ctx) => {
  // The viewer's own time zone and week start, as Clockify shows them their days.
  const { timeZone, weekStart } = await viewerCalendar(
    ctx.clockify,
    ctx.claims,
  );
  const day = ctx.request.query?.get("date") ?? dayIn(ctx.now(), timeZone);
  let week;
  try {
    week = localPeriod(day, { timeZone, period: "week", weekStart });
  } catch {
    return json({ message: "Send date as YYYY-MM-DD." }, 400);
  }
  let milliseconds = 0;
  for await (const entry of timeEntriesIn(ctx.clockify, week, {
    userId: ctx.userId,
    // Working time only: a break, a holiday and time off are entries too.
    types: ["REGULAR"],
  }))
    milliseconds += entryMilliseconds(entry);
  return json({
    from: week.from,
    through: week.through,
    seconds: milliseconds / 1000,
    // Show the zone beside the total.
    timeZone,
  });
};
export default handler;
`,
    "src/handlers/views.rest.ts": `import {
  dayWindow,
  hoursToMilliseconds,
  json,
  timeEntriesIn,
  viewerCalendar,
  workedDays,
  workShifts,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn } from "@apet97/clockify115-sdk/dates";
import type { ViewHandler } from "../generated/handlers.js";

/** A pause of up to 4 hours belongs to a shift. A longer one is rest. */
const LONGEST_PAUSE = 4;
const REST = hoursToMilliseconds(11);
/** Entries from this many days before the range, for a shift over midnight and the rest before the first shift. */
const DAYS_BEFORE = 2;

const handler: ViewHandler<"views.rest"> = async (ctx) => {
  const { from, to } = ctx.query;
  const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims);
  const first = new Date(Date.parse(from) - DAYS_BEFORE * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const entries = [];
  for await (const entry of timeEntriesIn(
    ctx.clockify,
    dayWindow(first, to, timeZone),
    { userId: ctx.userId, types: ["REGULAR"] },
  ))
    entries.push(entry);
  const shown = (day: string) => day >= from && day <= to;
  return json({
    days: [...workedDays(entries, timeZone)]
      .filter(([day]) => shown(day))
      .map(([day, worked]) => ({ day, seconds: worked / 1000 })),
    shortRests: workShifts(entries, { longestPause: LONGEST_PAUSE })
      .filter(({ start }) => shown(dayIn(start, timeZone)))
      .filter(({ restBefore = Infinity }) => restBefore < REST)
      .map(({ start, restBefore }) => ({ start, restBefore })),
  });
};
export default handler;
`,
  },
  monthly: {
    "src/handlers/jobs.report.ts": `import {
  entryMilliseconds,
  timeEntriesIn,
} from "@apet97/clockify-addon-sdk/define";
import { dayIn, localPeriod } from "@apet97/clockify115-sdk/dates";
import type { JobHandler } from "../generated/handlers.js";

/** The zone and the period that the request names. */
const PERIOD = { timeZone: "Europe/Belgrade", period: "month" } as const;

const handler: JobHandler<"jobs.report"> = async (ctx) => {
  const { timeZone } = PERIOD;
  const current = localPeriod(dayIn(ctx.now(), timeZone), PERIOD);
  // The first run begins with the month that ended last.
  let day =
    (await ctx.storage.get<string>("report", "next"))?.value ??
    dayIn(Date.parse(current.start) - 1, timeZone);
  while (day < current.from) {
    const month = localPeriod(day, PERIOD);
    let milliseconds = 0;
    for await (const entry of timeEntriesIn(ctx.clockify, month, {
      types: ["REGULAR"],
    }))
      milliseconds += entryMilliseconds(entry);
    // The month is the key, so a run that stopped here writes the same report again and not a second one.
    await ctx.storage.put("reports", month.from.slice(0, 7), {
      seconds: milliseconds / 1000,
    });
    // Only now is the month done. The next one begins on the day after its last.
    day = dayIn(month.end, timeZone);
    await ctx.storage.put("report", "next", day);
  }
};
export default handler;
`,
  },
  timers: {
    "src/handlers/jobs.overdue.ts": `import {
  hoursToMilliseconds,
  listAll,
  stopTimer,
} from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";

const LONGEST = hoursToMilliseconds(12);

const handler: JobHandler<"jobs.overdue"> = async (ctx) => {
  const running = await listAll(ctx.clockify.timeEntries.listInProgress);
  const results = [];
  for (const { id, userId, timeInterval } of running) {
    if (!id || !userId || !timeInterval?.start) continue;
    const end = Date.parse(timeInterval.start) + LONGEST;
    if (end > ctx.now()) continue;
    const timer = {
      id,
      userId,
      timeInterval: { start: timeInterval.start },
    };
    const stopped = await stopTimer(ctx.clockify, timer, { end });
    // The person had just started another timer, and Clockify ended that one. Keep a note that their page shows, so
    // that they start it again.
    if (stopped.status === "other-stopped")
      await ctx.storage.put("endedTimers", userId, { at: ctx.now() });
    // "not-running" needs nothing. The next run looks again at a timer that still runs after any other status.
    results.push({ id, status: stopped.status });
  }
  return { results };
};
export default handler;
`,
  },
  projection: {
    "src/handlers/projections.entries.changed.ts": `import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import type { ProjectionChangedHandler } from "../generated/handlers.js";

const handler: ProjectionChangedHandler<"projections.entries.changed"> = async (
  ctx,
  { after },
) => {
  if (!ctx.db) throw new Error("This add-on needs a SQL store.");
  const projectId = after?.projectId;
  if (!projectId) return;
  const known = await ctx.db.run(
    sql("SELECT id FROM projects WHERE workspace_id = ? AND id = ?", [
      ctx.workspaceId,
      projectId,
    ]),
  );
  if (known.length) return;
  const { name } = await ctx.clockify.projects.get({ projectId });
  await ctx.db.run(
    sql(
      "INSERT INTO projects (workspace_id, id, name) VALUES (?, ?, ?) ON CONFLICT (workspace_id, id) DO UPDATE SET name = excluded.name",
      [ctx.workspaceId, projectId, name],
    ),
  );
};
export default handler;
`,
    "src/handlers/views.hours.ts": `import { json } from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";
import { projections } from "../generated/projections.js";

const WEEK_MS = 7 * 86_400_000;

const handler: ViewHandler<"views.hours"> = async (ctx) => {
  const hours: Record<string, number> = {};
  const rows = await projections.entries.rows(ctx, {
    startedFrom: ctx.now() - WEEK_MS,
  });
  for (const { projectId, startedAt, endedAt } of rows) {
    if (!projectId || endedAt === null) continue;
    hours[projectId] =
      (hours[projectId] ?? 0) + (endedAt - startedAt) / 3_600_000;
  }
  return json(hours);
};
export default handler;
`,
  },
};

const commands = {
  dev: "Rerun the signed offline test on each change.",
  start: "Start the add-on. It needs the variables in `deploy.md`.",
  typecheck: "Check the types.",
  "spec:check":
    "Check that the spec, handlers and generated files agree. For a file of an older generator, run `npm run regenerate`.",
  doctor: "Check the spec and list missing or unused handler files.",
  ready: "Check Marketplace readiness in the emulator.",
  studio:
    "Serve the add-on and the emulator at a local URL, with state, logs and checks.",
  regenerate:
    "Rebuild the generated files and add missing handler files. A `kept` line names a file that you edited and that the generator now writes differently.",
  lint: "Run ESLint.",
  format: "Format every file with Prettier.",
  "format:check": "Check the format. When it fails, run `npm run format`.",
  test: "Run the tests in `tests/`.",
  "verify:fast":
    "Type-check and check the generated files. It lists an unwritten handler as `pending`. The Claude Stop hook runs `format`, this and `lint`.",
  verify:
    "Run all checks and tests. Its last step is `planted`, for at most 60 s.",
  planted:
    "Plant each bug in a copy of the project, and warn when no test notices it.",
};

const variables = {
  PUBLIC_BASE_URL:
    "The public HTTPS origin of the add-on, as in the manifest URL.",
  ALLOW_LOCAL_REQUEST_ORIGIN:
    "`true` lets a local Worker take its origin from a loopback request. Local development only.",
  CLOCKIFY_PARENT_ORIGIN:
    "The exact Clockify origin that frames the pages: `https://app.clockify.me`, or `https://developer.clockify.me` for a developer workspace.",
  DEVELOPER_MODE:
    "`true` only with the parent origin `https://developer.clockify.me`. Startup refuses any other pair.",
  PORT: "The listen port. The default is 8080. `0` takes a free port.",
  DATABASE_URL: "The PostgreSQL connection URL.",
  DATABASE_PATH: "The SQLite file.",
  ALLOW_EPHEMERAL_STORAGE:
    "`true` keeps data in memory when no database is set. The data is lost when the process stops. Local development only.",
};

const fail = (message) => {
  throw new Error(message);
};
const code = (value) => "`" + value + "`";
const list = (values) => values.map(code).join(", ");

/** Type-check the handler files of the recipe projects and the example snippets, then read the SDK types. */
export function loadTypes(projects) {
  const virtual = new Map(
    Object.entries(projects).flatMap(([name, files]) =>
      Object.entries(files).map(([file, text]) => [
        join(repository, ".recipes", name, file),
        text,
      ]),
    ),
  );
  const snippets = [
    ...[...virtual.keys()].filter((file) => file.includes("/src/handlers/")),
    ...exampleFiles.map((file) => join(repository, example, file)),
  ];
  const options = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    types: ["node"],
    strict: true,
    skipLibCheck: true,
    resolveJsonModule: true,
    noEmit: true,
    paths: {
      "@apet97/clockify-addon-sdk": [
        join(repository, "addon-sdk/src/index.ts"),
      ],
      "@apet97/clockify-addon-sdk/*": [join(repository, "addon-sdk/src/*")],
    },
  };
  const host = ts.createCompilerHost(options);
  const { directoryExists, fileExists, getSourceFile, readFile } = host;
  host.fileExists = (file) => virtual.has(file) || fileExists(file);
  host.readFile = (file) => virtual.get(file) ?? readFile(file);
  host.directoryExists = (path) =>
    [...virtual.keys()].some((file) => file.startsWith(path + "/")) ||
    directoryExists(path);
  host.getSourceFile = (file, version, ...rest) =>
    virtual.has(file)
      ? ts.createSourceFile(file, virtual.get(file), version)
      : getSourceFile(file, version, ...rest);
  const program = ts.createProgram(
    [
      ...[
        define,
        deliver,
        links,
        schedules,
        observability,
        storageErrors,
        outsideTypes,
        installations,
        ...Object.keys(runtimes),
      ].map((file) => join(repository, file)),
      ...["index.d.mts", "emulator.d.mts"].map((file) =>
        join(repository, testkit, file),
      ),
      ...snippets,
    ],
    options,
    host,
  );
  const errors = ts
    .getPreEmitDiagnostics(program)
    .filter((error) => snippets.includes(error.file?.fileName))
    .map(
      (error) =>
        `${relative(repository, error.file.fileName)}: ${ts.flattenDiagnosticMessageText(error.messageText, " ")}`,
    );
  if (errors.length)
    fail(`A recipe snippet does not type-check:\n${errors.join("\n")}`);
  const checker = program.getTypeChecker();
  const source = (file) =>
    program.getSourceFile(join(repository, file)) ?? fail(`Missing ${file}.`);
  const exported = (file, name) => {
    const symbol =
      checker
        .getExportsOfModule(checker.getSymbolAtLocation(source(file)))
        .find((item) => item.name === name) ?? fail(`${file} lacks ${name}.`);
    return symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  };
  const doc = (symbol) =>
    ts
      .displayPartsToString(symbol.getDocumentationComment(checker))
      .replace(/\s+/g, " ")
      .trim();
  const type = (file, name) =>
    checker.getDeclaredTypeOfSymbol(exported(file, name));
  const variablesRead = {};
  for (const [file, runtime] of Object.entries(runtimes))
    source(file).forEachChild(function visit(node) {
      if (
        ts.isCallExpression(node) &&
        ["variable", "enabled"].includes(node.expression.getText()) &&
        ts.isStringLiteral(node.arguments[1])
      ) {
        const name = node.arguments[1].text;
        variablesRead[name] = [
          ...new Set([...(variablesRead[name] ?? []), ...runtime]),
        ];
      }
      node.forEachChild(visit);
    });
  return {
    members: (file, name) =>
      checker
        .getPropertiesOfType(type(file, name))
        .map((symbol) => ({ name: symbol.name, doc: doc(symbol) })),
    doc: (file, name) => doc(exported(file, name)),
    name: (file, name) => exported(file, name).name,
    constant: (file, name) => {
      const symbol = exported(file, name);
      const { value } = checker.getTypeOfSymbol(symbol);
      return {
        value:
          typeof value === "number"
            ? value
            : fail(`${name} in ${file} is not a numeric constant.`),
        doc: doc(symbol),
      };
    },
    kinds: (file, name) =>
      checker
        .getTypeOfSymbol(
          checker.getPropertyOfType(type(file, name), "kind") ??
            fail(`${name} has no kind.`),
        )
        .types.map((item) => item.value),
    /** The kinds of a union type whose member has no such option. */
    kindsWithout: (file, name, option) =>
      type(file, name)
        .types.filter((member) => !checker.getPropertyOfType(member, option))
        .map(
          (member) =>
            checker.getTypeOfSymbol(checker.getPropertyOfType(member, "kind"))
              .value,
        ),
    variablesRead,
  };
}

function members(rows, intro) {
  const plain = rows.filter((row) => !row.doc).map((row) => row.name);
  return [
    plain.length ? `${intro} ${list(plain)}.` : "",
    ...rows
      .filter((row) => row.doc)
      .map((row) => `- ${code(row.name)}: ${row.doc}`),
  ].join("\n");
}

const sections = [
  ["Spec", schema],
  ["Component", schema.definitions.component],
  ["Webhook", schema.definitions.webhook],
  [
    "Action or view",
    Object.values(schema.definitions.actions.patternProperties)[0],
  ],
  ["Link page", Object.values(schema.definitions.links.patternProperties)[0]],
  ["Hosted settings", schema.definitions.hosted],
  ["Managed settings", schema.definitions.managed],
  ["Tab", schema.definitions.tab],
  ["Group", schema.definitions.group],
  ["Setting", schema.definitions.setting],
  ["Job", schema.definitions.job],
  ["Job kind", schema.definitions.kind],
  ["Projection", schema.definitions.projection],
  ["Lifecycle", schema.properties.lifecycle],
  ["Outside service", schema.definitions.outside],
  ["Operator variable", schema.definitions.variable],
  ["Migration", schema.definitions.migration],
  ["Decision", schema.definitions.decision],
  ["Question", schema.definitions.question],
];
const anchor = (title) => title.toLowerCase().replaceAll(" ", "-");
/** The sections of `spec.md`, which most specs need. The others are in `spec-parts.md`. */
const firstSections = new Set([
  "Spec",
  "Component",
  "Webhook",
  "Action or view",
  "Job",
]);
const specPage = (title) =>
  firstSections.has(title) ? "spec.md" : "spec-parts.md";
/** A link from a page of the spec reference to a section. */
const sectionLink = (text, title, page) =>
  `[${text}](${specPage(title) === page ? "" : specPage(title)}#${anchor(title)})`;
const linked = {
  component: "Component",
  webhook: "Webhook",
  actions: "Action or view",
  views: "Action or view",
  links: "Link page",
  hosted: "Hosted settings",
  managed: "Managed settings",
  tab: "Tab",
  group: "Group",
  setting: "Setting",
  job: "Job",
  kind: "Job kind",
  projection: "Projection",
  migration: "Migration",
  outside: "Outside service",
  variable: "Operator variable",
  decision: "Decision",
  question: "Question",
};
const named = {
  name: "text",
  names: "list of text",
  path: "URL path",
  event: "event name",
  header: "text or { title }",
};

function typeOf(node, page) {
  if (node.$ref) {
    const name = node.$ref.split("/").at(-1);
    if (linked[name]) return sectionLink(name, linked[name], page);
    return named[name] ?? typeOf(schema.definitions[name], page);
  }
  if (node.const !== undefined) return code(node.const);
  if (node.enum) {
    // `string` and `string?` are one type, required and optional.
    const plain = node.enum.filter((value) => !String(value).endsWith("?"));
    if (
      plain.length * 2 === node.enum.length &&
      plain.every((value) => node.enum.includes(`${value}?`))
    )
      return `${plain.map(code).join(", ")}, each also with \`?\` for optional`;
    return node.enum.map(code).join(", ");
  }
  if (node.anyOf)
    return node.anyOf.map((item) => typeOf(item, page)).join(" or ");
  if (node.type === "array") return "list of " + typeOf(node.items, page);
  if (node.patternProperties)
    return `map of ${node.propertyNames ? "event" : "ID"} to ${typeOf(Object.values(node.patternProperties)[0], page)}`;
  if (node.type === "object") {
    const section = sections.find(([, value]) => value === node);
    if (section) return sectionLink("object", section[0], page);
    return node.properties
      ? `{ ${Object.keys(node.properties).join(", ")} }`
      : "object";
  }
  if (node.type === "string") return "text";
  return node.type ?? "JSON value";
}

function limits(node) {
  if (node.maxLength)
    return `${node.minLength ?? 1} to ${node.maxLength} characters.`;
  if (node.maxItems) return `At most ${node.maxItems} items.`;
  if (node.maxProperties === 1) return "At most one entry.";
  if (node.maxProperties) return `At most ${node.maxProperties} entries.`;
  if (node.maximum !== undefined) return `${node.minimum} to ${node.maximum}.`;
  return "";
}

function fieldTable(node, path) {
  const required = new Set(node.required);
  const rows = Object.entries(node.properties).map(([field, value]) => {
    if (!value.description)
      fail(
        `Describe ${path}.${field} in create-clockify-addon/addon.spec.schema.json.`,
      );
    const notes = [
      value.description,
      required.has(field) ? "Required." : "",
      value.default !== undefined ? `Default: ${code(value.default)}.` : "",
      limits(value),
    ].filter(Boolean);
    // A list, not a table: padded table columns made this file too wide to read in one pass.
    return `- ${code(field)} (${typeOf(value, specPage(path))}): ${notes.join(" ")}`;
  });
  return rows.join("\n");
}

const specSections = (page) =>
  sections
    .filter(([title]) => specPage(title) === page)
    .map(([title, node]) => `## ${title}\n\n${fieldTable(node, title)}`)
    .join("\n\n");

/** The pages of the spec reference. */
function specReference() {
  return {
    "spec.md": `# Spec fields

\`addon.spec.json\` has these fields. The schema \`node_modules/create-clockify-addon/addon.spec.schema.json\` holds the same text for editor completion. IDs start with a letter and have up to 64 letters, digits, \`_\` or \`-\`.

\`spec-parts.md\` has the webhook event names and the parts that the links below name.

${specSections("spec.md")}
`,
    "spec-parts.md": `# Spec fields: settings, links, data and decisions

The parts of \`addon.spec.json\` that not every add-on has. \`spec.md\` has the others.

${specSections("spec-parts.md")}

## Webhook events

${list(schema.definitions.event.enum)}.
`,
  };
}

/** The types of `ctx`, each with the handlers that get it. */
const contexts = {
  WebhookContext: "webhook",
  ComponentContext: "page, view and action",
  AddonJobContext: "job",
  LifecycleContext: "lifecycle",
  LinkContext: "link page",
};

/** The page about `ctx`: each member once, with the handlers that have it. `context(type)` gives the members of a type. */
function contextReference(context) {
  const rows = [];
  for (const [type, handler] of Object.entries(contexts))
    for (const { name, doc } of context(type)) {
      const row = rows.find((item) => item.name === name && item.doc === doc);
      if (row) row.handlers.push(handler);
      else rows.push({ name, doc, handlers: [handler] });
    }
  const every = Object.keys(contexts).length;
  const shown = (chosen, note = () => "") =>
    chosen
      .map((row) => `- ${code(row.name)}${note(row)}: ${row.doc}`)
      .join("\n");
  return recipe("What a handler gets in `ctx`", [
    "The type of the handler says which of these it has. The generator writes that type into each new handler file.",
    "## In every handler",
    shown(rows.filter(({ handlers }) => handlers.length === every)),
    "## In some handlers",
    shown(
      rows.filter(
        ({ handlers }) => handlers.length > 1 && handlers.length < every,
      ),
      ({ handlers }) => ` (${handlers.join("; ")})`,
    ),
    ...Object.values(contexts).flatMap((handler) => {
      const own = rows.filter(
        ({ handlers }) => handlers.length === 1 && handlers[0] === handler,
      );
      return own.length ? [`## Only in a ${handler} handler`, shown(own)] : [];
    }),
  ]);
}

/** One rule and one step of an example's invariants, cut out of the file that its tests run. */
function invariantExample() {
  const file = "examples/short-entries/workflow/invariants.ts";
  const text = readFileSync(join(repository, file), "utf8");
  const part = (name) => {
    const at = text.indexOf(`name: "${name}"`);
    const from = text.lastIndexOf("\n    {\n", at);
    const to = text.indexOf("\n    },\n", at);
    if (at < 0 || from < 0 || to < 0) fail(`${file} has no part "${name}".`);
    return text.slice(from + 1, to + "\n    },".length);
  };
  return block(
    "ts",
    `export const invariants = defineInvariants({
  invariants: [
${part("every short entry a user saved is listed")}
  ],
  steps: [
${part("a user saves a finished entry")}
  ],
});`,
  );
}

const planOf = (spec) =>
  compileSpec({ ...base, ...spec }, { directory: repository });
const compile = (spec) => project(planOf(spec), {});

function block(language, text) {
  return "```" + language + "\n" + text.trim() + "\n```";
}

function exampleFile(file) {
  if (!exampleFiles.includes(file)) fail(`Type-check ${file} as a snippet.`);
  return `From the required-fields-audit example, \`${file}\`:\n\n${block("ts", readFileSync(join(repository, example, file), "utf8"))}`;
}

function recipe(title, lines) {
  return `# ${title}\n\n${lines.filter(Boolean).join("\n\n")}\n`;
}

function references(types, scripts, projects) {
  const context = (name) =>
    types
      .members(define, name)
      .map((row) =>
        row.doc ? row : fail(`Describe ${name} ${row.name} with JSDoc.`),
      );
  /** The names of what `ctx` has in a handler. The descriptions stand once, in context.md. */
  const has = (name) =>
    `\`ctx\` has ${list(context(name).map((row) => row.name))}. \`context.md\` says what each of them is.`;
  const tick = types.constant(schedules, "SCHEDULE_TICK_MS");
  const minutes = tick.value / 60_000;
  const margin = types.constant(schedules, "SCHEDULE_MARGIN_MS").value / 1_000;
  const step =
    types.constant(schedules, "SCHEDULE_CLOCK_STEP_MS").value / 1_000;
  const kept = types.constant(
    "addon-sdk/src/jobs/receipts.ts",
    "JOB_RECEIPT_DAYS",
  ).value;
  const expiry = types.constant(links, "DEFAULT_LINK_EXPIRY_SECONDS");
  const longest = types.constant(links, "MAX_LINK_EXPIRY_SECONDS");
  const days = (seconds) => seconds / 86_400;
  const schedule = types
    .members(nodeRuntime, "ServeOptions")
    .find((row) => row.name === "schedule");
  const json = (name) => block("json", JSON.stringify(specs[name], null, 2));
  const stub = (name, slot) =>
    block(
      "ts",
      projects[name][`src/handlers/${slot}.ts`] ??
        fail(`The generator wrote no handler for ${slot}.`),
    );
  const copy = planOf(specs.projection);
  const cron =
    projects.worker["wrangler.toml"].match(/crons = .*/)?.[0] ??
    fail("No cron in wrangler.toml.");
  const read = types.variablesRead;
  for (const name of new Set([...Object.keys(read), ...Object.keys(variables)]))
    if (!read[name] || !variables[name])
      fail(`Describe ${name} in scripts/agent-docs.mjs, or remove it there.`);
  for (const [file, type] of [
    [nodeRuntime, "ServeOptions"],
    ["addon-sdk/src/runtime/worker.ts", "WorkerOptions"],
  ])
    if (!types.members(file, type).some((row) => row.name === "onError"))
      fail(`Describe failure reports without onError in ${type}.`);
  const emulator = types.members(testkit + "index.d.mts", "AddonEmulator");
  const faults = types.kinds(testkit + "emulator.d.mts", "EmulatorFault");
  const unaimed = types.kindsWithout(
    testkit + "emulator.d.mts",
    "EmulatorFault",
    "operation",
  );
  return {
    ...specReference(),
    "context.md": contextReference(context),
    "webhook-handler.md": recipe("Add a webhook handler", [
      "Use a webhook to act when data changes in Clockify. Declare it in `webhooks`, then run `npm run regenerate`. The generator adds `src/handlers/webhooks.<id>.ts`. The SDK checks the signature and the stored webhook token, decodes the payload and calls the handler. See the [webhook fields](spec.md#webhook).",
      json("webhook"),
      stub("webhook", "webhooks.entries"),
      "## Rules",
      [
        "- **A delivery only says that a record changed.** It can arrive late, twice or out of order. Read the record again with an operation in `uses`, such as `timeEntries.get`, and keep what the read returns, not the payload. Read it on a deletion too: a person can restore an entry or an expense before an old deletion arrives.",
        "- For a time entry, read with `deliveredEntry(ctx.clockify, ctx)`. For another record, use `currentRecord(ctx, () => ctx.clockify.projects.get({ projectId: id }))` with the `id` of the payload. The generated stub starts with the one that fits.",
        "- **Receive each event that reports the change.** A stopped timer sends `TIMER_STOPPED`, not `NEW_TIME_ENTRY`. An add-on with `migrations` keeps what it learned about a record, so it needs each event that changes, removes or restores the record. The generator names the missing events (`E_WEBHOOK_EVENTS`). To leave one out on purpose, give the reason in `without`. The proposal shows it to the reviewer.",
        "- **Leave `mode` out** unless the work must not run twice and each event can happen only once for a record, such as `NEW_TAG` or `NEW_PROJECT`. `once` drops a delivery whose body was handled before. An entry that goes from 1 h to 2 h and back, or that is deleted, restored and deleted, sends an old body for a new change. The generator refuses `once` for such events (`E_WEBHOOK_MODE`).",
        "- Call an operation with named parameters and without `workspaceId`: `ctx.clockify.timeEntries.get({ timeEntryId: ctx.payload.id })`. The new handler stub lists the parameters. Do not cast a request with `as never`: a cast hides a wrong name until the call fails.",
        "- A PUT replaces the whole record. Build the body from what you read: `timeEntries.update({ timeEntryId, body: timeEntryUpdate.body(entry, { description }) })`, with `timeEntryUpdate` from `@apet97/clockify115-sdk/updates`. What a body leaves out can be lost, and the answer is still 200: without `end`, a finished entry becomes a running timer, and `tasks.update` without `assigneeIds` and `userGroupIds` removes the assignees of the task.",
        "- The entry that you read has `tagIds` and `taskId`, and no `tags` and no `task`: compare IDs. To find a tag by its name, read `listAll(ctx.clockify.tags.list)`. It has `projectId` and `userId`, and no `project` and no `user`. The payload of a time entry has `tags` and `task`, but no `tagIds` and no `taskId`. Only `TIME_ENTRY_SPLIT` has both.",
      ].join("\n"),
      "Deliveries about one record never run side by side: a delivery that finds its record busy waits in storage. With `reconcile`, the default mode, only the last waiting delivery of an event runs. Its payload can be old, because Clockify sends a refused delivery again later.",
      "## What can happen to a record",
      [
        "| What happens | What the handler gets | What to do |",
        "| --- | --- | --- |",
        "| The record is gone at the read | Clockify answers 400 `Time entry doesn't belong to Workspace`, or 404. Both helpers return `undefined`. They throw another failure, and Clockify sends the delivery again. | Remove what you keep for the ID. |",
        "| A new record is not readable yet | Clockify can give the same answers right after a create: 17 of about 6,600 reads in one import. Both helpers read again after a pause, for up to 4 seconds. For an event that reports a new record they then throw, so Clockify sends it again. When a later attempt does not find the record either, somebody deleted it, and they return `undefined`. | Do not catch the error: the record would be lost. |",
        "| A person splits an entry | `TIME_ENTRY_UPDATED` for the first part, which keeps the ID, and `NEW_TIME_ENTRY` for the second. `TIME_ENTRY_SPLIT` names the first part again. | Follow `NEW_TIME_ENTRY` and `TIME_ENTRY_UPDATED`. `TIME_ENTRY_SPLIT` is not necessary. |",
        "| A person splits a running timer | The same three events and no `TIMER_STOPPED`. `NEW_TIME_ENTRY` names the part that still runs. | Follow `TIME_ENTRY_UPDATED` too. Expect an entry without an end. |",
        "| A person undoes a deletion | `TIME_ENTRY_RESTORED` and `NEW_TIME_ENTRY`, both with the old ID. The delivery of the deletion can arrive after them. | Store by ID. Do not count events. Do not remove a record because of the event name. |",
        "| A person edits or deletes many entries at once | One event for each entry, or none. | Add a job with `every` that reads the entries again. The proposal names an add-on without one. |",
        "| A delivery fails after a write | The same delivery again, so a write such as `expenses.create` happens twice. | Insert a row with a unique key (`ON CONFLICT DO NOTHING`), which also covers two deliveries at the same time. Start a job. There, send a new record with `ctx.processRow` and a change with `writeOnce` (`background-job.md`). `npm run verify` rejects such a write in the handler (`E_BARE_WRITE`). |",
        "| A person adds, changes or deletes a holiday | Nothing. Clockify has no event for holidays. | Read the holidays when you need them, or again in a job with `every`. |",
      ].join("\n"),
      "The rows about splits and undo are measured in a developer workspace. The row about bulk edits is not: check it there when the add-on depends on it.",
      `The handler type is \`WebhookHandler<"webhooks.<id>">\`. ${has("WebhookContext")}`,
      "Run `npm run verify`. The signed test sends each event example and expects success. `npm run studio` sends an example again with the same idempotency key, to show a repeated delivery.",
    ]),
    "scheduled-job.md": recipe("Add a scheduled job", [
      "Add a job with `every` set to a period. Each period the SDK starts it once for each active installation, with the installation token. A run uses the job ID as its subject ID and does not start while the previous run is open. Jobs need a SQL store. See the [job fields](spec.md#job).",
      json("daily"),
      `On Node, \`serve\` checks for due jobs every ${minutes} minutes. ${code("schedule")}: ${schedule.doc} Give your own call the time for which you planned it, \`addon.runSchedules({ now })\`. Without \`now\`, a job can start up to ${margin} s before its period ends. On Workers, the cron trigger in \`wrangler.toml\` checks for them: \`${cron}\`. \`npm run ready\` fails when you change it to a trigger that does not keep the period of each job.`,
      [
        "What a period promises:",
        "",
        "- The period counts from the check that started the last run, so an hourly job starts every hour, however long a run takes. A failed or interrupted run counts as a run.",
        `- A job starts at the first check at or after the end of its period, so it starts less than ${minutes} minutes late.`,
        `- Processes that share a database count from the same check, and one of them starts the job. Each process reads the clock of its machine. When the clocks of two machines differ, a job can start early by that difference, and by up to ${step} s when a machine corrects its clock. So keep the clocks in sync.`,
        "- A run that is still open at the end of its period is not started a second time. The next run starts at the first check after it ends.",
        "- While no process runs, no job starts. After that the job runs once and not once for each missed period. So let a run find its work by reading what is due, and never count runs to measure time.",
        "- A period has no time of day. For a report at 08:00 in the user's time zone, run every hour or more often, and let the run decide with `ctx.now()` whether the report is due and not yet sent.",
        "- Clockify can refuse the requests of one record for good. Go over records with `forEachRecord(users, async (user) => { … })` from `@apet97/clockify-addon-sdk/define`: the others still get their turn, and the run then ends as failed.",
        "- To act on something that happens at any minute, such as a timer that has run for 12 hours (`stop-timer.md`), take a short period. It acts up to one period late. Each run costs its Clockify calls for each installation.",
      ].join("\n"),
      "On Workers, Cloudflare ends a run that goes over a limit. One run of the cron trigger starts the due jobs of all installations, so they share the limits:",
      [
        "| In one run | Paid plan | Free plan |",
        "| --- | --- | --- |",
        "| [D1 queries](https://developers.cloudflare.com/d1/platform/limits/) | 1,000 | 50 |",
        "| [Requests](https://developers.cloudflare.com/workers/platform/limits/) to Clockify and other services | 10,000 | 50 |",
        "| Values (`?`) in one query | 100 | 100 |",
        "| Minutes | 15 | 15 |",
      ].join("\n"),
      "The kit's own queries count too: `ctx.clockify` makes some for each request. So a job with a few queries for each person passes its tests and breaks off in a workspace of 300 people. The local database does not count them. Keep the number of queries independent of the number of people:",
      [
        "- Read with one query for all people, not with one query for each.",
        "- Write a page of rows with one `ctx.fencedAtomic([...])`. Cloudflare counts a batch as one query, however many statements it holds.",
        "- Give a run a part of the work, such as the 100 people that wait longest, and store what is done. A short period, such as `5 minutes`, does the rest.",
      ].join("\n"),
      "The SDK stops the open run after 850 of the 1,000 queries and starts no more jobs. The run stops at its next request to Clockify, `ctx.deliver`, `ctx.processRow`, `ctx.fence` or `ctx.fencedAtomic`, and ends as `interrupted`. At the next check the jobs that waited longest start first, so every installation gets its turn, and the log says how many wait. A run that `ctx.deliver`, `ctx.processRow` or a projection moved forward goes on at that check. Any other run starts again after its period, and the log names the job: store how far it came and begin there.",
      'One run of the trigger serves about 75 installations whose job sends no request to Clockify, and about 40 when it sends ten: the SDK spends 11 queries on a job, 12 when it calls Clockify, and one on each request. When jobs wait at every check, let the trigger run each minute, `crons = ["* * * * *"]`, or take a longer period.',
      `The handler type is \`JobHandler<"jobs.<id>">\`. Return a JSON value; the SDK stores it as the result in the receipt of the run. A receipt stays for ${kept} days. After that, the next run of the job deletes it. So keep data that you need later in a table of your own. ${has("AddonJobContext")}`,
      stub("daily", "jobs.digest"),
      "## Once for each day, week or month",
      "Store where the next period begins, and let each run go through every period that has ended since, the oldest first. A job that looks only at the newest finished month loses one when no process ran for two months, or when each run failed. `checkInvariants` stops the add-on for ten weeks to try this.",
      stub("monthly", "jobs.report"),
      "When only the newest period is of use, such as for a weekly mail, skip the others on purpose, and say so in the README. For the days of a user, see `local-time.md`.",
      "The signed test runs each scheduled job and checks that it succeeds. `npm run studio` starts due jobs, or starts them as if a period had passed. For a long job, read `background-job.md`.",
    ]),
    "setting.md": recipe("Add a setting", [
      "Pick the kind. With `managed`, Clockify shows a form from the manifest. Each setting ID is a key of `ctx.settings` in every handler, with a type from the setting type. See the [setting fields](spec-parts.md#setting).",
      json("managed"),
      "`lifecycle.settingsUpdated` runs after an admin saves the form. `npm run studio` saves managed settings from a form built from the manifest. Clockify waits for its answer, so the handler has 7 s, and nobody saw Clockify send the event again. Clockify can also refuse a write for its rate limit. For work on many records, let the handler start a job with `ctx.jobs.start`, and send each write there with `writeOnce`, which waits and sends it again. See `background-job.md`. When the handler fails after a rate limit, or takes longer, the kit reports it with this advice.",
      "A `NUMBER` setting takes whole numbers only. Clockify's form accepts any number, so the add-on refuses 15.5 with HTTP 400 and a message that names the field, and `ctx.settings` keeps the earlier value. When a fraction makes sense, such as 7.5 hours, set `\"fractions\": true`. Then check each column and calculation that gets the value: an `INTEGER` column cannot hold 7.5 in PostgreSQL. The proposal shows which numbers the setting takes. The `number` field of a form on the add-on's own page works the same way. Clockify's form saves when a changed field loses focus, and each save sends one `SETTINGS_UPDATED`. A field that an admin empties arrives as 0, and -3 arrives as 3, so decide what 0 does. The proposal asks it as `settings.zero`.",
      'A `TXT` or `LINK` setting may leave out `value`, or give `""`, for an empty default. Clockify needs at least one character, so the manifest carries a single space, and `ctx.settings` reads a value of exactly one space as `""`.',
      'A dropdown of people (`USER_DROPDOWN_SINGLE` or `USER_DROPDOWN_MULTIPLE`) cannot start empty. The manifest needs a `value`, and at installation Clockify sets it to the person who installs the add-on. So "nobody chosen yet" is not possible with `managed`. When the request needs it, use `hosted`: the add-on draws the form and can offer "nobody". With `managed`, give any text as the `value`, such as `"installer"`, or `["installer"]` for `USER_DROPDOWN_MULTIPLE`, and treat an ID that `users.list` does not know as the installer.',
      "A managed dropdown has fixed values. When an admin picks a record of the workspace, such as a tag, a project or an expense category, use `hosted`. Draw the field with `dropdown` and `labels`, as in `ui-block.md`, and store the ID, because a name can change.",

      `The handler type is \`LifecycleHandler<"lifecycle.settingsUpdated">\`. ${has("LifecycleContext")}`,
      stub("managed", "lifecycle.settingsUpdated"),
      "With `hosted`, the add-on serves its own settings page. The generator adds `src/handlers/settings.ts`, a page handler, and a file for each action and view of the page. An action with `start` starts a job and has no handler file.",
      json("hosted"),
      exampleFile("src/handlers/settings.ts"),
    ]),
    "link-page.md": recipe("Add a link page", [
      "A link page is a public page for a person without a Clockify account. Only a signed link opens it. The link is for one subject of one installation and it expires.",
      "Declare it in `links`. The generator adds `src/handlers/links.<id>.ts`, which renders the page content. With `submit`, it also adds `src/handlers/links.<id>.submit.ts`, which handles a same-origin POST from the page. The page loads the generated script and style, so the forms, tables and lists of `@apet97/clockify-addon-sdk/ui/blocks` work on it. See the [link page fields](spec-parts.md#link-page).",
      json("link"),
      `A handler makes a link with \`ctx.links.url(id, { subject, expiresIn })\`. A link without \`expiresIn\` is valid for ${days(expiry.value)} days. No link is valid for more than ${days(longest.value)} days. A link stops working when the installation is removed. The SDK does not count how often a link is used. To make a link work once, keep the state of its subject in the database.`,
      members(types.members(links, "AddonLinks"), "`ctx.links` has"),
      'With `"feed": true` the link is a pull endpoint for Excel, Power BI or another tool instead of a page. `ctx.links.url` returns a URL with the credential in the `key` query parameter; a client can send it as `Authorization: Bearer <key>` instead. A GET returns the handler\'s response as it is, so return `json(value)` or `httpResponse({ headers: { "content-type": "text/csv" }, body })`. A feed URL has no expiry. A new `url` for the same subject replaces it and `ctx.links.revoke` stops it. A feed answers GET only, so it takes no `submit`. Let a failed Clockify call throw: the kit answers 503 with `Retry-After` when a later pull can succeed, and a status without it when not. See `examples/data-feeds`.',
      `The handler types are \`LinkHandler<"links.<id>">\` and \`LinkSubmitHandler<"links.<id>.submit">\`. The submit handler also gets \`body\`. A \`FormError\` from \`parseForm\` becomes HTTP 400 with the field errors. ${has("LinkContext")}`,
      stub("link", "links.decide"),
      stub("link", "links.decide.submit"),
      "In a test, `open` of `startTwin` opens the link as the client does, and sends the form of the page. In an invariant suite, `world.open` does the same.",
      block(
        "ts",
        `const page = await twin.open(link);
assert.equal(page.status, 200);
assert.match(page.body, /client-42/);
// The values of the form, as the submit handler gets them in ctx.body.
assert.equal((await twin.open(link, { decision: "yes" })).status, 200);`,
      ),
      "## A page for a client who comes back",
      [
        "| The request | Take | Why |",
        "| --- | --- | --- |",
        "| A client decides or looks once | A page link | It ends by itself, so a forwarded link does not stay open. |",
        "| A client opens their page again and again | A page link that an admin renews | The credential stays in the fragment, which no server log holds. Each link still ends. |",
        "| A tool such as Excel reads data on a schedule | A `feed` link | It has no end, and a tool cannot ask for a new link. |",
      ].join("\n"),
      "Do not take a feed link for a person only because it never ends. Its credential is in the query, so it lands in browser history and in logs, and it works until `ctx.links.revoke`. It has no page script and no `submit`.",
      `A page link ends after ${days(longest.value)} days at the latest, and an open page cannot make it longer. The add-on renews it by making a new link for the same subject, before or after the old one ends. The old link works until its own end. Name the subject after the client, not after the link, so that the new link opens the same data. This action makes the link and stores its end:`,
      stub("link", "components.clients.actions.renew"),
      "The admin page has the form for the action and lists the stored ends, so that a person sees which link to send next:",
      stub("link", "components.clients"),
      'An add-on that can send messages does it alone: a job with `every: "day"` makes and sends the next link a few days before `endsAt`.',
    ]),
    "ui-block.md": recipe("Add a page or UI block", [
      "A component is a page that Clockify shows in a frame: the sidebar, a widget, a tab, an invoice action or a block in the time entry actions. Declare it in `components`, then run `npm run regenerate`. The generator adds `src/handlers/components.<id>.ts` and a file for each action and view. See the [component fields](spec.md#component).",
      json("rules"),
      stub("rules", "components.rules"),
      stub("rules", "components.rules.actions.save"),
      "## What an action returns",
      "An action returns `{ ok: true }` or `{ message }`. When the request says what the action answers, return exactly that. Without `message` the page shows Done.",
      "Only the page handler draws the page. An action stores its result. When it succeeds, the page script runs the page handler again and shows the new content. A refusal (`FormError`, `HttpError` or a `status` of `refused` or `failed`) leaves the page as it is, with the typed values.",
      "## Rules",
      [
        "- **Check the person.** Clockify checks the `ctx.clockify` calls of an action. It does not check your tables or what a job does. Compare the person with `ctx.userId`, use `isAdmin(ctx)`, or set `accessLevel` to `ADMINS`. When every member can do it, say why in `forOthers` of the action. `npm run ready` calls each action as a plain member with the ID of another person's record, and refuses a change to it (`actions.access`).",
        "- A page must call each action, or `npm run verify` refuses it (`E_ACTION_UNREACHABLE`). Draw a form with its path. When only a caller outside the pages uses it, name that caller in `calledBy` of the action. The proposal shows it.",
        "- A `table` or `list` without `total` must get all rows. `verify` refuses rows from `.slice(0, …)`, an SQL `LIMIT` or the first page of `ctx.storage.list` (`E_ROWS_CUT`).",
        "- Set `required: true` on a field that the `body` of the action declares without `?` (`E_FIELD_EMPTY`).",
      ].join("\n"),
      "## What to write",
      [
        "| The page must | Write |",
        "| --- | --- |",
        "| show the result of an action | Store it in the action and read it in the page handler. |",
        "| show a period or a filter | A `form` without `action`. Read its fields with `parseQuery(fields, ctx.request.query)` and give the same values back in `values`. |",
        "| change one row of a table | A `form` in a column, with `hidden({ id, value })` for the record. The action checks that the record exists and that this person can change it. |",
        "| change a saved record or setting | `values` with the saved values. Without them a field shows its default, and the next save writes that default over the saved value. `values: {}` is right only when nothing is saved. |",
        "| show a list that is too long to read at once | `const part = rowPart(ctx.request.query)`, with `rowPart` from `@apet97/clockify-addon-sdk/ui/blocks`. Read `part.limit` rows from `part.offset`, count all rows, and give `{ rows, total, part }` to `table` or `list`. |",
        "| show only the newest rows | `total`, so that the page says how many there are. |",
        "| offer names for IDs | `{ ...dropdown({ id, name, value, allowedValues: ids }), labels }`, with `labels` from ID to name. More than 7 options show as a select list. |",
        "| read a file | `file({ id, name, accept })`. The action gets the text of the file, which must be UTF-8. The whole form can have 1 MiB, unless the runtime sets `maxBodyBytes`. |",
        '| show the progress of a job | A `form` without `action`, with `fields: []` and `submit: "Refresh"`. |',
      ].join("\n"),
      "`page(id)` from `src/generated/pages.js` gives the title, the default style and one button for each action that needs no fields. `defineComponent` from `@apet97/clockify-addon-sdk/ui/component` returns the HTML with the frame policy.",
      "Before you write a view or an action, read `view-action.md`: it says what the SDK checks in a request, and names the helpers for time entries, lists and errors.",
      `The handler type is \`ComponentHandler<"components.<id>">\`. An action handler is \`ActionHandler<"components.<id>.actions.<action>">\`, with the same context. ${has("ComponentContext")}`,
      "The signed test renders each page with the Clockify frame policy and checks its access level. `npm run studio` previews each page for a role and theme, with synthetic data.",
    ]),
    "view-action.md": recipe("Write a view or an action", [
      "Let the SDK check the request. Do not parse it in the handler.",
      "## The fields of a request",
      [
        '- Declare `"query": { "start": "date", "end": "date", "top": "integer?" }` on a view or action, and `"body": { "from": "date", "userIds": "string[]" }` on an action. `ctx.query` and `ctx.body` hold the typed values. A missing or malformed field answers 400 with `{ errors: { <field>: <message> } }`.',
        "- The types are `string`, `date` (a real YYYY-MM-DD day), `number`, `integer`, `boolean` and `string[]`. Add `?` when a person can leave the field empty: `string` refuses an empty text, and `string?` gives `undefined`.",
        "- Declare each field that the handler needs: the kit drops a field that `body` does not declare (`E_BODY_UNDECLARED`). A button sends no fields.",
        "- For a form with a `secret` field, leave `body` out, because the box that clears the secret cannot be declared. `parseForm` then checks every field.",
        "- An action with no required field gets a generated button, unless your code names its path, as your own form does. After you draw such a form, run `npm run regenerate`.",
        '- A view or action path can name segments, such as `"/api/sweeps/:jobId"`. `ctx.params.jobId` holds the decoded segment. A component, settings or webhook path cannot, because Clockify calls it at its exact path.',
      ].join("\n"),
      "## Who can call it",
      [
        "- A request without a token answers 401. A request from another origin, or without the same-origin headers of the page (`Origin` on a POST, `Sec-Fetch-Site: same-origin` on a GET), answers 403. So a plain `curl` with a token gets 403: test the route as `offline-test.md` shows.",
        '- `accessLevel: "ADMINS"` answers 403 to others. Do not check `ctx.claims.workspaceRole` (`OWNER`, `ADMIN`, `REGULAR_USER`) again. `people.md` shows a view for team managers.',
      ].join("\n"),
      "## Errors",
      [
        '- `throw new HttpError(404, "No such sweep.")` answers `{ "error": "No such sweep." }` with that status.',
        '- A Clockify call for a record that does not exist answers 404 `{ "error": … }` by itself, so `await ctx.clockify.projects.get({ projectId })` needs no `try`. Clockify answers an unknown or malformed ID with HTTP 400 code 501, such as `Project doesn\'t belong to Workspace`, and only rarely 404. The SDK treats both as not found.',
        "- For your own message, catch and test `await isClockifyNotFound(error)` from `@apet97/clockify-addon-sdk/clockify115`. It also knows a malformed ID, which the SDK does not send. The error has `statusCode`, not `status`.",
      ].join("\n"),
      "## Read and write Clockify",
      [
        "- An update such as `tags.update` or `projects.update` is a PUT: it replaces the record, and Clockify refuses a tag without its name. Build the body from the record that you read, with the helper that the stub names: `ctx.clockify.tags.update({ tagId: tag.id, body: tagUpdate.body(tag, { archived: true }) })`, with `tagUpdate` from `@apet97/clockify115-sdk/updates`. What a body leaves out can be lost, and the answer is still 200: `timeEntries.update` without `end` turns a finished entry into a running timer, and `tasks.update` without `assigneeIds` and `userGroupIds` removes the assignees of the task.",
        "- Some PATCH calls replace a whole list or group too: `projects.updateMemberships` with one member removes all others. `npm run verify` refuses a body that leaves out what Clockify then resets (`E_PARTIAL_UPDATE`).",
        '- Read time entries with `timeEntriesIn(ctx.clockify, window, { userId, types: ["REGULAR"] })` from `@apet97/clockify-addon-sdk/define`, with `timeEntries.listForUser` in `uses`. It gives each finished entry of working time that starts in the window, which `ctx.days(from, to, timeZone)` or `dayWindow(from, to, timeZone)` builds. Read entries this way (`time-checks.md` says why). Without `userId` it reads every user, with `users.list` in `uses` too. `local-time.md` has the rules for days.',
        "- `listAll(ctx.clockify.tags.list)` reads every page or throws. `verify` refuses a direct list call that reads only the first page (`E_FIRST_PAGE`).",
        "- For a report, use `projectNames`, `workspaceCurrency`, `entryHours`, `round(value, 2)` and `csv(header, rows, { filename })`.",
        "- For money, keep one total for each `hourlyRate.currency`: a client can have its own currency. `workspaceCurrency` is only the default.",
      ].join("\n"),
      "## Days",
      '`ctx.days(from, to)` gives `{ start, end }` instants for the calendar days `from` through `to` in the zone of the viewer\'s token (`ctx.timeZone`). The token of a workspace owner names no zone, and then both are UTC. For the days of the viewer, write `const { timeZone } = await viewerCalendar(ctx.clockify, ctx.claims)` and `ctx.days(from, to, timeZone)`, with `users.getCurrentUser` in `uses`. For a fixed zone, pass its name, such as `"UTC"`. `npm run spec:check` refuses `ctx.days(from, to)` when `period.timeZone` in the spec has an answer. A bad day or a reversed range answers 400.',
    ]),
    "local-time.md": recipe("Read time in the user's day, week or month", [
      "Use this for a total or a list of a day, a week or a month. Clockify shows each user their days in their own time zone and starts their week on the day in their profile. Use the same days. Other days count the evening before or miss the last hours.",
      json("local"),
      stub("local", "views.total"),
      "## Rules",
      [
        "- Read entries with `timeEntriesIn`. Do not send the `start` and `end` of a period to `timeEntries.listForUser`: Clockify reads them as wall-clock time, and the rows shift. `npm run verify` rejects the call.",
        "- Do not build days with `new Date(day)`, `getDay()` or `setHours()`: they use the zone of the server. Do not assume that a week starts on Monday or that a day has 24 hours.",
        "- An entry belongs to the day of its start.",
        '- Say which entry types count. Clockify has `REGULAR`, `BREAK`, `HOLIDAY` and `TIME_OFF`, all in one list, so a total of all counts breaks and days off as work. In `types`, `["REGULAR"]` is working time, a list names several, and `"all"` is every entry. `npm run spec:check` compares the code with the decision `period.entryTypes`. In a webhook handler, look at the `type` of the entry. In a detailed report, look at the `type` of each row: a break is a row too.',
        "- Compare a limit in hours as `entryMilliseconds(entry)` with `hoursToMilliseconds(limit)`. `8.2 * 3_600_000` is 29519999.999999996, so an entry of exactly 8 h 12 min looks too long. `npm run verify` rejects the product (`E_HOURS_FRACTION`). Against seconds, write `Math.round(limit * 3600)`. A `// hours-fraction: <reason>` comment above the line accepts a number that is always whole, or is not a number of hours.",
      ].join("\n"),
      "## Whose day it is",
      [
        "- In a page, view or action, use `viewerCalendar`. It gives the zone of the viewer's token, or else of the profile, and the week start of the profile, because no token has it. `ctx.timeZone` and `ctx.days(from, to)` hold only the zone of the token, and UTC when the token names none. The one recorded token, of a workspace owner, names none. So `npm run spec:check` refuses both when the spec records `viewer` for `period.timeZone`.",
        "- When Clockify does not give the profile, `viewerCalendar` throws: a page asks the person to try again, and an action writes nothing. A page that must show something passes `{ assumeUtc: true }` as the third argument. Then UTC and Monday apply and `assumed` is true. Say so on the page, and never write from such a calendar.",
        "- Show the time zone beside the figures. When the request names a zone, use it.",
        "- A job or webhook handler has no viewer. Read the `settings` of the user from `users.list`.",
        "- For people in several zones, read each person with their own window: `timeEntriesIn(ctx.clockify, localPeriod(day, { timeZone: user.settings.timeZone }), { userId: user.id, types })`. One read for all needs a window that is one day longer on each side; `dayIn(start, timeZone)` then gives each entry its day. Such a window can be in UTC: write `// wide-window: <reason>` above it, because `npm run spec:check` refuses a zone that the decision does not name.",
      ].join("\n"),
      "## The week of a timesheet",
      [
        "- An approval request covers one week of the person who submits it: seven days from midnight to midnight in that person's time zone, from the first day of the week in that person's profile (measured). The week start of the workspace and of the viewer do not count.",
        "- Read the week start with `memberProfiles.get({ userId })`, one request for each person. `users.list` says `MONDAY` for everybody.",
        '- `localPeriod(day, { timeZone, period: "week", weekStart })` is the week that contains the day. The day before its `from` lies in the last full week.',
        "- Some profiles name no week start, and no recording shows which week Clockify takes for them. `examples/approval-nudges` takes the week start of the workspace. Its `src/lib/days.ts` has the last full week as a function, and its tests have the recorded weeks.",
      ].join("\n"),
      "## Helpers",
      [
        "| Helper | What it gives |",
        "| --- | --- |",
        "| `localPeriod(day, { timeZone, period, weekStart })` | The local `day`, `week` or `month` that contains `day` (YYYY-MM-DD) as `{ from, through, timeZone, start, end }`: the first and last local day, and the UTC instants of the start of the first day and of the day after the last. `weekStart` is `MONDAY` by default. |",
        "| `dayIn(instant, timeZone)` | The local day of an instant. Today is `dayIn(ctx.now(), timeZone)`. |",
        "| `parseTime(text, timeZone)` | The instant of a date and time such as `2026-12-05 09:00`, as `{ time, skipped }`. |",
        "| `timeEntriesIn(ctx.clockify, period, { userId, types })` | Each entry that starts in the period, of one user, or of every user without `userId`: 300 users take about 8 seconds. That is right for a job. For a page about everybody read one detailed report, as `node_modules/create-clockify-addon/shapes/team-report/src/lib/report.ts` does. `timeEntriesIn` needs `timeEntries.listForUser` in `uses`, and `users.list` for every user. It skips running timers unless you pass `running: true`. It does not give an entry that started earlier, also when it ended in the period or still runs. |",
        "| `listAll(ctx.clockify.timeEntries.listInProgress)` | Every timer that runs now, for all users, also one that started weeks ago. An add-on that counts timers needs it beside `running: true`: `npm run verify` rejects `running: true` alone (`E_OLDER_TIMERS`). |",
        "| `clockHourIn(day, hour, timeZone)` | The instant when a clock in the zone shows `hour` on `day`: 9 is 09:00 and 9.5 is 09:30. |",
        "| `viewerCalendar(ctx.clockify, ctx.claims)` | The `{ timeZone, weekStart }` of the viewer. It needs `users.getCurrentUser` in `uses`. |",
        "| `hoursToMilliseconds(hours)` | A limit in hours as whole milliseconds. |",
        "| `workedDays(entries, timeZone)` and `workShifts(entries, { longestPause })` | The time worked on each local day, and the shifts with the rest before each. See `work-shifts.md`. |",
        "| `stopTimer(ctx.clockify, entry, { end })` | Stops one running timer. See `stop-timer.md`. |",
      ].join("\n"),
      "`localPeriod` and `dayIn` come from `@apet97/clockify115-sdk/dates`, the others from `@apet97/clockify-addon-sdk/define`.",
      "## A time that a person or a file wrote",
      "Use `parseTime`, not `Date.parse`: it reads 30 February as 2 March, and a text without an offset in the zone of the server. `parseTime` answers `undefined` for a time that does not exist. It reads a text without an offset in the zone that you give: for the time of a user, `settings.timeZone` from `users.list`. When a clock change skips the time, `skipped` is true. Leave out such a row of a file and name it, as `examples/csv-time-import` does.",
      "## Test",
      'Give the emulator a zone and entries near local midnight: `emulateAddon({ manifest, timeZone: "America/New_York", seed: { entries } })`. `timeZone` sets the zone of the user who installs the add-on. Set `settings.weekStart` of the user in `emulator.state.users`. The emulator reads list bounds as Clockify does, so wrong bounds give shifted rows there too.',
      "For a shift over midnight, or the rest between two shifts, read `work-shifts.md`. When `npm run verify` reports `E_RAW_TIME_WINDOW`, `E_RAW_DAY_HOUR` or `E_ROUNDED_AMOUNT`, or when the add-on reads a report, read `time-checks.md`.",
    ]),
    "work-shifts.md": recipe("Count work over midnight, and rest", [
      "A shift from 22:00 to 06:00 has two right answers. The rule that you check decides:",
      [
        "- For the time worked on a day, use `workedDays`. It splits the shift at local midnight: 2 hours and 6 hours.",
        "- For a whole shift, such as pay for a night shift, use `workShifts`. It keeps the shift in one piece on the day of its start: `dayIn(shift.start, timeZone)`.",
      ].join("\n"),
      "Both count overlapping entries once and join entries that touch. Both count the hours that passed, so a night shift has 9 hours when the clocks go back and 7 when they go forward.",
      "`restBefore` is the rest between the end of one shift and the start of the next. `longestPause` tells a pause from a rest. Set it well below the rest that the rule asks for, so that a short rest does not pass as a long pause. Read the entries of one person from some days before the first day that you show: the read finds an entry by its start.",
      stub("local", "views.rest"),
    ]),
    "time-checks.md": recipe(
      "What the check of times rejects, and how to read a report",
      [
        "## Entry lists",
        "`create-clockify-addon --check`, a part of `npm run verify`, reports `E_RAW_TIME_WINDOW` for each direct `timeEntries.listForUser` call in `src`, with its file and line. Clockify reads the `start` and `end` of that call as wall-clock time in the zone of the caller (for the token of an add-on, the user who installed it). So the rows shift by the offset of that zone. `timeEntriesIn` asks for 14 hours more on each side and keeps the entries that start in the period.",
        "These pass:",
        [
          "- a call through `timeEntriesIn`; the operation still counts as used",
          "- `entriesStartingIn` or `entriesInPeriod` from `@apet97/clockify115-sdk/dates`, which give entries of every type and running timers",
          "- a call whose request is an object literal without `start` and `end`, such as `listForUser({ userId })` or `listAll(ctx.clockify.timeEntries.listForUser, { userId })`",
          "- a call with `// raw-time-window: <reason>` on the line above it; the check prints the reason for the reviewer",
        ].join("\n"),
        "## Hours of a day",
        "Do not add hours to the start of a day. On the day of a clock change the result is another clock hour: 09:00 in New York on 1 November 2026 is 14:00 UTC, and the start of the day plus nine hours is 13:00 UTC. Use `clockHourIn(day, 9, timeZone)`. For a number of days, take the start of the later day.",
        "The check reports the sum as `E_RAW_DAY_HOUR`. It also reports a length taken off a day start or end, and `setUTCDate` or `setUTCHours` on one. It follows variables and functions of the project, but not a function parameter, a loop variable or an array element. The difference of two times passes. For elapsed time, write `// raw-day-hour: <reason>` on the line above it.",
        "## Money in a detailed report",
        'Read the money of a row with `detailedAmount(row, "EARNED", "EARNED")` from `@apet97/clockify115-sdk/reports`. Clockify rounds the `amount` of a row to a whole minor unit, but not the parts of its total, so a sum of `amount` differs from the total. The check reports such a read as `E_ROUNDED_AMOUNT`. To show one row as Clockify shows it, write `// rounded-amount: <reason>` on the line above it.',
        "## The period of a report",
        "A report reads `dateRangeStart` and `dateRangeEnd` as wall-clock time in the `timeZone` of the request. Send `period.from` at `T00:00:00.000Z` and `period.through` at `T23:59:59.999Z` with `timeZone: period.timeZone`, as `reportQuery(ws, period)` does for a scoped client.",
      ],
    ),
    "stop-timer.md": recipe("Stop a running timer", [
      "Use this when the add-on ends a timer that a person forgot, such as one that has run for 12 hours.",
      json("timers"),
      "Choose the end with care, because it decides how much time counts. The job sees a forgotten timer only after the night. So the end is the start plus the limit, as below, and not `ctx.now()`. The period of the job decides how late it acts, not which end it stores.",
      stub("timers", "jobs.overdue"),
      "`timeEntries.updateForUser` stops a timer and names a person, not an entry. Clockify ends whichever timer of that person runs when the request arrives. When the person starts another timer between your read and your write, that one ends. `stopTimer` takes the entry that you decided on, reads the running timer directly before each send, and compares the ID and the start in the answer. The race can still end the other timer: the answer is then `other-stopped`, with that timer in `stopped.entry`. Tell the person. `npm run verify` rejects a direct call with `E_RECORD_UNNAMED`, and code that never looks for `other-stopped` with `E_OTHER_STOPPED`.",
      "`timeEntries.listInProgress` lists every timer that runs now, for all users at once, also one that started weeks ago. A read of a period can miss that one.",
    ]),
    "outside-service.md": recipe("Talk to a service outside Clockify", [
      "Declare each service in `outside`: whose address it is, what the add-on sends or reads, and the variables that the operator sets ([fields](spec-parts.md#outside-service)). The proposal shows this to the person who approves the add-on.",
      json("outside"),
      "A handler calls only a declared service, in one of two ways. Both use https only, call a typed address only on a public host, follow no redirect and have a deadline.",
      [
        "| Call | Use it for |",
        "| --- | --- |",
        '| `ctx.deliver("<id>", message)` in a job | A message that must arrive, such as a report, an alert or an export. The kit stores it before the first send, and sends it again when that is safe. |',
        "| `ctx.outside.<id>.fetch(…)` in every handler | A read, and a call whose answer a person waits for. After an error the service may have the request, and nothing sends it again. |",
      ].join("\n"),
      "For a message that must arrive, read `send-message.md`. When a person types the address, such as a chat webhook, read `typed-address.md`.",
      "`npm run verify` rejects:\n\n- `fetch` by itself or a network module, and a message to an undeclared service (`E_OUTSIDE_UNDECLARED`)\n- an address in the code (`E_OUTSIDE_ADDRESS`)\n- a body or a message for a service without `sends` (`E_OUTSIDE_SENDS`)\n- a call of a service with `reads` but without an example answer (`E_OUTSIDE_ANSWERS`)\n- a declared service that no handler uses (`E_OUTSIDE_UNUSED`)\n- a variable read from the environment (`E_VARIABLE_UNDECLARED`)\n- a send with `ctx.outside` in a job, webhook or lifecycle hook, because nobody sees that it failed (`E_RAW_SEND`): use `ctx.deliver` from a job",
      "Only `E_RAW_SEND` accepts a comment: when the handler needs the answer and a repeat does no harm, such as a search by POST, write `// raw-send: <reason>` above the call. The check does not look inside an npm package, so do not add a package that calls the service: call its HTTP API. `npm run ready` lists the packages that the handlers use.",
      "## Who gives each value",
      "A value of the operator is a variable: the same for every installation, kept by the host. A secret of a person is in `ctx.secrets`: one for each installation, kept by the kit.",
      [
        "| Who gives it | Where it is | How a handler gets it |",
        "| --- | --- | --- |",
        "| The author, one address for everyone | `address.url` of the service | Give the path. The kit adds the address. |",
        "| The operator, for a service, such as its address or an API key | `address.variable` and `variables` of the service | The kit adds the address. The other values are in `ctx.outside.<id>.variables`. |",
        "| The operator, for the add-on itself, such as a license key | `variables` of the spec | `ctx.variables.<NAME>` |",
        "| A person in the add-on, or the add-on itself, and nobody else may see it: a signing secret, a token, an address that holds a token | `ctx.secrets`; a person types it in a `secret` form field | `await ctx.secrets.get(name)` |",
        "| A person in the add-on, any other value | `settings`, `ctx.storage` or a table | As for each other setting. |",
      ].join("\n"),
      "While a variable is missing or malformed, the add-on refuses to start and names it. `.env.example` lists the variables with their meaning. The kit encrypts each value in `ctx.secrets` with the key that protects the installation token, and uninstall deletes it. `npm run ready` types a value into each `secret` form field and fails when a table holds it in plain text. Never log a value of either kind.",
      "## Test it",
      "Tests and local runs send nothing to the internet: every call to an outside service goes to the loopback origin in `OUTSIDE_LOCAL_ORIGIN`, with the path and query of the real address. The generated tests set it, and `twin.outside` receives there (`world.outside` in `workflow/invariants.ts`). The local host and `npm run ready` start a receiver too. For a test that starts the add-on itself, use `outsideReceiver` from `@apet97/clockify-addon-sdk/testing` and pass its `variables` to the add-on.",
      'For a service that the add-on reads, give an example of each answer in the spec, by a part of the path: `"answers": { "/rates": { "EUR": 0.92 }, "/team.ics": "BEGIN:VCALENDAR…" }`. The receiver answers with it. Without one it answers `{"ok":true}`, and every check sees only what the handler does with an answer that it cannot read.',
      block(
        "ts",
        `// The next calls get these answers, in this order. The last one is how the Slack Web API answers a failure.
const failure = Response.json({ ok: false, error: "invalid_auth" });
twin.outside.answerNext({ status: 429, retryAfter: 60 }, 504, "broken-body", "drop", "no-answer", failure);
// Every other call gets this one. The default is the example in \`answers\`, or {"ok":true}, a success of the Slack Web API.
twin.outside.answer = ({ path }) => (path === "/messages" ? 422 : Response.json({ ok: true }));
// Run the job, then read twin.outside.calls: method, path, headers and body of each call.`,
      ),
      "`checkInvariants` makes the declared services fail, so you do not script that. In a job run, a service can refuse a message, answer 5xx or 429, or take the message and lose the answer. Every service works again before the settled rules. So a message can wait until then, and a refused one never arrives: write a rule that compares what the service has with what the page says of each message. For a job with several messages, `checkInvariants` also refuses the first one and fails when the job does not send the others. `npm run ready` shows the result as `jobs.messages`.",
    ]),
    "send-message.md": recipe("Send a message from a job", [
      "`ctx.deliver` stores the exact text of a message before the first send, sends the same text again only when that is safe, signs it and follows `Retry-After`. A call sends at most once and never waits. So call it in a scheduled job for each message that is not final. Read the message and its address again directly before each call: a person can change them while the job sends. Note each result and go on: a refusal or an error at one message must not stop the others. Go through all messages in each run: a delivered one is not sent again. With D1, one run sends about 280 messages, and the next schedule check goes on with the rest.",
      "Make the `id` of a message from the record that it is about, or store it with the record: the same message has the same ID in each call. `npm run spec:check -- --strict` reports an ID with the time or a random part (`E_MESSAGE_ID`), because each call then brings a new message, and a result that the code drops (`E_RESULT_UNREAD`).",
      "**Ask the requester one question.** When the answer of the receiver is lost, it may or may not have the message. `send-again` can bring a message twice, and `leave` can lose one. Record the answer as the decision `delivery.lostAnswer`. Without it, `npm run spec:check -- --strict` reports `E_DELIVERY_UNDECIDED`, and `npm run ready` too while it is `open`. `E_DELIVERY_UNSCHEDULED` means that no job with `every` and no `reconciled` of a projection sends or starts the job that does.",
      stub("outside", "jobs.summary"),
      [
        "| Result | What it means | What to do |",
        "| --- | --- | --- |",
        "| `delivered` | The receiver answered 2xx, whatever happened to the body after that. With `readAnswer`, the body says that the service took the message. | Final. |",
        "| `refused` | The receiver refused this message, for example with 422, or `readAnswer` said so, or the message has more than 1 MiB. The receiver does not have it. | Final. Show `reason`. A higher `attempt` starts over with a new body. |",
        "| `waiting`, `until` is a time | A 429, nobody listens at the address, or `later` from `readAnswer`. Or the address or its credentials are wrong now, for example 401, 404 or a redirect. With `send-again` also after a lost answer. | Keep the message and show `reason`. A later run calls `ctx.deliver` for it again. A changed address or a higher `attempt` sends it at once. |",
        "| `waiting`, `until` is `null` | The limit of sends is reached, or the address that a person typed is not allowed. With `send-again` also a repeat that the receiver refused. | Keep the message and show `reason`. It goes out when its address changes, or when a person asks for it and you raise `attempt`. |",
        "| `unknown` | The answer was lost: a 5xx, a broken connection, no answer in 10 seconds, or the process stopped. Or `readAnswer` could not read a 2xx answer. The receiver may have the message. | Show it. With `readBack`, a later call asks the service again. When the service cannot be asked, it is final with `leave`, and with `send-again` a higher `attempt` sends it again. |",
      ].join("\n"),
      `The fields of a message:\n\n${members(types.members(deliver, "DeliveryMessage"))}`,
      "The kit judges an answer by its status. When the service answers 200 for a failure too, as the Slack Web API and a GraphQL API do, read `slack-message.md`.",
    ]),
    "slack-message.md": recipe(
      "Send to a service that answers 200 for a failure",
      [
        'Some services answer 200 for a failure too and name it in the body: the Slack Web API with `"ok": false`, a GraphQL API with `errors`. Without `readAnswer`, such an answer counts as `delivered`: nobody gets the message, and nothing says so. `npm run verify` rejects a message to the Slack Web API without it (`E_ANSWER_UNREAD`). For another service, read in its documentation how it answers a failure.',
        'A direct message in Slack goes only through this API. Declare `"slack": { "address": { "url": "https://slack.com/api" }, "sends": ["…"] }`, and keep the token of the Slack app in `ctx.secrets`. This function says what an answer means:',
        block("ts", slackCode.answer),
        "In the loop of the job in `send-message.md`, the message to Slack is:",
        block("ts", slackCode.message),
        "Slack documents no way to drop a repeated message, so with `send-again` a lost answer can bring it twice. An action that calls such a service with `ctx.outside.<id>.fetch()` reads the body itself, because `ok` of a `Response` is true for each 2xx answer.",
      ],
    ),
    "typed-address.md": recipe("Let a person type the address of a service", [
      "The page has a `secret` field, because an address such as a chat webhook holds a token:",
      stub("outside", "components.panel"),
      "Now the page has a form of its own for `connect`, so the generator draws no button for that action. Run `npm run regenerate` after you wrote the form.",
      "The action checks the address, tries it and saves it:",
      stub("outside", "components.panel.actions.connect"),
      `For a service with \`url\` or \`variable\`, \`ctx.outside.<id>\` has:\n\n${members(types.members(outsideTypes, "OutsideService"), "")}\n\nFor a service with \`typedBy\`:\n\n${members(types.members(outsideTypes, "TypedOutsideService"), "")}`,
    ]),
    "import-in-step.md": recipe("Import from outside, keep in step, and undo", [
      "Use this when Clockify follows a source that changes, such as a calendar: events move, change length, repeat and disappear. A file that a person imports once needs only a preview and a job (`examples/csv-time-import`). `parseCsv` from `@apet97/clockify-addon-sdk/define` reads the rows of a CSV file, and `parseTime` reads its [dates and times](local-time.md#a-time-that-a-person-or-a-file-wrote).",
      "`import-job.md` has the complete tested job. It keeps the next two weeks of one person in step. Its spec:",
      json("sync"),
      "## Rules",
      "Give each event an `occurrence`. It must stay the same in every read of the source, also after the event moves:",
      [
        "- For an event that does not repeat, take its ID alone. Its start changes when it moves.",
        "- For an occurrence of a series, take the event ID and the original start, because all occurrences share the ID. In an iCal file, the original start is `RECURRENCE-ID`, or the start that the rule gives for an occurrence that nobody moved.",
        "- An event of several days is one piece for each day.",
        "- Do not match by day or by row number. An event that moves by one day is then booked twice.",
        "- When a person moves a whole series, or one event and all that follow it, the original starts change. `seriesOf` then says which events belong together. It must give the old and the new events the same series. Some calendars give the later part of a series a new ID: return the old one for it.",
        "- `seriesOf` pairs only the events that you pass. When a person accepts one week at a time, a monthly series can move to a week that is not open. `examples/calendar-import` finds such a move itself, in `src/lib/series.ts`. It also has a private address for each person and a plan that the person accepts.",
      ].join("\n"),
      "For each piece, store the occurrence, the day, the entry ID, a fingerprint of what the add-on wrote (`written`) and one of what an open write leaves behind (`sending`). The job does this:",
      [
        "- It reads the source completely or throws: an incomplete read removes entries.",
        "- It reads each stored entry that the list of the days lacks by its ID, because a person can move it to another day. An entry is deleted only when Clockify does not find it.",
        "- Before each write, it stores what the write leaves behind. A run that stops after the write, or loses its answer (`unresolved`), does not know whether Clockify applied it. The next run compares, so that it does not take the add-on's own change for one of the person.",
        "- An equal entry without such a row belongs to the person. The job adds no second one, and never changes or deletes it.",
        "- Before each send of a change or a delete, it reads the entry again (`read` of `writeOnce`).",
        "- Show `left` and `held` on a page: a person must decide about them.",
      ].join("\n"),
      "`planImport` from `@apet97/clockify-addon-sdk/define` compares the source, the stored pieces and the current Clockify entries:",
      [
        "| What happened | The plan |",
        "| --- | --- |",
        "| The source has a new piece, or an event covers one more day | `create` |",
        "| The piece moved inside its day, or its title or length changed | `update` of the same entry |",
        "| The event, or its whole series, moved to another day or hour | `update` of the same entry, so it keeps its project and tags. Store the piece in place of `was`. |",
        "| The event lost a day, or the source lost the piece | `remove` |",
        "| A person changed the entry in Clockify | `left`, by `changed`. The version of the person wins, also when the source changes or loses the piece later. |",
        "| A person deleted the entry in Clockify | `left`, by `deleted`. Keep the stored row, or the next run creates the entry again. |",
        "| The event moved, and a person changed or deleted its entry | `left` with `moved`, the new place. Store the row there and write no entry. A second entry would book the event twice. |",
        "| The event moved here from a day before the window | `held`. The old entry stays, so write no second one. |",
        "| A stored piece is outside the window | Nothing. |",
        "| An event has two pieces on one day | It throws. The occurrence lacks the original start. |",
      ].join("\n"),
      "## Undo the import",
      "An add-on undoes only its own change. The stored pieces say which entries it made, and `written` says what it wrote. An undo is the same plan with an empty source, for all days that have a stored piece:",
      [
        "| The entry now | The undo |",
        "| --- | --- |",
        "| It is as the add-on wrote it | `remove`: delete the entry, then its row. |",
        "| A person changed it, or moved it to another day | `left`, by `changed`. The entry stays with all its fields. Name it on the page, so that a person can delete it. |",
        "| A person deleted it | `left`, by `deleted`. Nothing to do. |",
        "| No stored piece has it | The add-on did not make it. Do not touch it, also when it looks equal. |",
      ].join("\n"),
      [
        "- Do not delete by description, tag or time: a person can have an equal entry.",
        "- Do not undo from a list that the page sends. Read the stored pieces.",
        "- Run the undo in the job that imports: a second job can delete while the import still creates.",
        "- With the job in `import-job.md`, an action for admins stores `undone: true` with the calendar and starts the job. Keep the rows in `left`. When a person takes the import up again without `undone`, the job creates the removed entries again. It leaves alone what the person changed or deleted.",
      ].join("\n"),
      "## Test these cases",
      [
        "- a second run, which changes nothing",
        "- a moved event, whose entry keeps the project that a person gave it",
        "- a whole series that moves to another hour or day, and one event with all that follow it",
        "- an event that lost a day",
        "- two occurrences of a series on one day",
        "- a create, a change and a delete whose answer is lost (`disconnect-after-write` in the emulator), and then another change of the event",
        "- an entry that a person changed, and then a move of its event or its series",
        "- an entry that a person deleted, and then a move of its event or its series",
        "- an equal entry that a person made first",
        "- an undo with an entry that a person changed, one that a person moved outside the days of the import, one that a person deleted and one that a person made",
        "- an undo of a past day, and the import after an undo",
      ].join("\n"),
    ]),
    "own-values.md": recipe("Change a value that people change too", [
      "Use this when the add-on writes a field that a person can also edit in Clockify, such as the rate of a project, a tag or a custom field. Clockify does not say who wrote a value, so the add-on knows only what it stored itself. For time entries that follow a calendar, `import-in-step.md` already does this.",
      "For each record and field, store a row before the first write:",
      [
        "- `before`: the value that Clockify showed then. An undo needs it.",
        "- `written`: the last value of the add-on that Clockify showed. Empty at first.",
        "- `sending`: the value of a write whose outcome is not known yet. Store it before you call `writeOnce`, so that a run that stops after the send leaves it behind.",
      ].join("\n"),
      "Read the record directly before each write, in `read` of `writeOnce`. Clockify has no write that only applies to an unchanged record. Then compare:",
      [
        "| Clockify shows | Whose value it is | The add-on |",
        "| --- | --- | --- |",
        "| `sending` | The add-on's: the write arrived, although its answer was lost. | sets `written` to it, clears `sending` and decides again. |",
        "| `written`, or `before` while `written` is empty | Nobody changed it since. | may write. |",
        "| Anything else | A person's. | writes nothing, and shows both values on a page. |",
      ].join("\n"),
      "The answer of `writeOnce` settles `sending`:",
      [
        "| Status | What to store |",
        "| --- | --- |",
        "| `applied` | `written` gets the value, `sending` is empty. |",
        "| `refused`, `rate-limited`, `not-sent`, `not-needed` | Nothing was applied: only clear `sending`. |",
        "| `unresolved` | Keep `sending`. The next run compares again and settles it. |",
      ].join("\n"),
      [
        "- Settle `sending` before anything else writes the same record. When two imports each believe that they wrote the value, the undo of both takes it back twice.",
        "- A person can allow the add-on to replace their value. The value stays the person's until Clockify shows the new one: the action that answered 200 only started the change, and Clockify can still refuse the write.",
        "- A value that was there before the first write is a person's, also when it is equal to the one that the add-on wants. Ask in the proposal whether the add-on may replace such values.",
        "- An uninstall deletes the rows. After a new installation, the add-on finds its old values as values of a person.",
      ].join("\n"),
      "To undo, write `before` where Clockify still shows `written`, and leave every other value alone. Not every value can go back to nothing: no operation of Clockify clears the first own rate of a person. Write the rate of the workspace instead, and say so on the page.",
      "Test these cases:",
      [
        "- a person changes the value, and then the add-on wants another one",
        "- a write whose answer is lost (`disconnect-after-write` in the emulator), and the next run",
        "- a write that Clockify refuses after a person allowed it",
        "- two imports of the same value, one of them with a lost answer, and the undo of both",
        "- an undo of a value that a person changed",
      ].join("\n"),
    ]),
    "import-job.md": recipe("The job that keeps an import in step", [
      "`import-in-step.md` has its spec and rules. Read your source where it reads `ctx.storage`.",
      stub("sync", "jobs.sync"),
    ]),
    "people.md": recipe("Find people: who works here, who left, who manages", [
      [
        "| Question | Read |",
        "| --- | --- |",
        '| Who works here now? | `listAll(ctx.clockify.users.list, { status: "ACTIVE", "include-roles": false })` |',
        "| Whose time counts? | Everyone who has entries, people who left included. `timeEntriesIn(ctx.clockify, window, { types })` reads them without `userId`. |",
        "| What is the person called? | `userNames(ctx.clockify)`, people who left included. |",
        '| Who is the owner or an admin? | `isWorkspaceAdmin(user)` for a person of `users.list` with `"include-roles": true`. The list calls the owner `WORKSPACE_OWN`. For the person who uses the page, `isAdmin(ctx)`. |',
        "| Who manages this project? | `projectManagers(ctx.clockify)`, then `managersOf(projectId)`. |",
        "| Who manages this person? | `teamManagers(ctx.clockify)`, then `await managersOf(userId)`. |",
        '| On which days does this person work? | `workingDays` of `ctx.clockify.memberProfiles.get({ userId })`, such as `["MONDAY", "TUESDAY"]`. |',
        '| Is the viewer a team manager? | The roles of `ctx.userId` in `users.list` with `"include-roles": true`. The token does not say it. |',
      ].join("\n"),
      "Do not use `userNames` as the list of employees: a reminder to people without entries then also goes to people who left. Do not use the list of active people for a total: it misses the hours of a person who left in the middle of the month. The answer to `people.inactiveUsers` in `decisions` tells which list the request means.",
      "A reminder on a working day needs `workingDays`: without it, a person who works part time gets a message on a free day. Each person takes one request, so read the profile only of those who would get the message.",
      "Two people can have the same name. Group and join by user ID, and use the name only as a label. `userNames` adds the email address to a shared name, so that a table shows two different rows.",
      'Clockify documents that the user list omits limited and deleted accounts, also with `status: "ALL"`. `listAll(ctx.clockify.users.list, { "account-statuses": "LIMITED" })` asks for the limited ones; no recording has such an account. No list has the deleted ones: Clockify refuses that status (measured). Show an unknown `userId` with `names.get(id) ?? id`, and do not drop the row. To read the entries of such a person, give the ID in `userIds` to `timeEntriesIn`.',
      "## The manager of a project or of a person",
      "`projectManagers` and `teamManagers` read the list of people once: two requests for 300 people. Call the helper once, before a loop, and then `managersOf` for each project or person.",
      json("managers"),
      stub("managers", "webhooks.timers"),
      "`people` is never empty. For a project or person without an active manager, it holds the owner and the admins, and `standIn` is true. Say this in the message. If the request wants no message in this case, test `standIn`. A workspace admin is not a manager of each project: the admins stand in only when no active manager exists.",
      "`projectManagers` reads the projects in `entities` of the role. Clockify gives the people of a team manager in this form (measured). No recording shows the projects of a project manager, so check one in a developer workspace first. The helper throws when a project manager comes without this list.",
      "The emulator starts with two people, the owner and a member, and without a manager. In a test, add the people that the rule needs:",
      block(
        "ts",
        `const twin = await startTwin(t);
const [project] = (await twin.user("GET", "/projects")).body;
const ivan = twin.addPerson({ name: "Ivan" });
const lea = twin.addPerson({ name: "Lea", manages: [ivan, project.id] });
twin.addPerson({ name: "Former lead", manages: [ivan], left: true });
twin.addPerson({ name: "Ada", role: "admin" });
// Each call returns the ID. Call the add-on as this person:
const page = await twin.call("/api/team", { user: lea });`,
      ),
      'Test a project with two managers, a project without a manager and a project whose manager is deactivated. To deactivate somebody in a test, set `membershipStatus: "INACTIVE"` in the `memberships` of the person and leave `status` at `ACTIVE`, as Clockify does (measured).',
      "## A view for team managers",
      '`ctx.claims.workspaceRole` is `OWNER`, `ADMIN` or `REGULAR_USER`. The token of a team manager says `REGULAR_USER`, like the token of a plain member (measured). So give the view or action `accessLevel: "EVERYONE"` and ask Clockify for the roles of the viewer. `entities` names the people of the team. The owner and the admins see everyone here:',
      json("team"),
      stub("team", "views.people"),
      'In a test, call it as a person: `call("/api/team", { user: userId })`. The emulator signs the role that this person has.',
    ]),
    "background-job.md": recipe("Add a background job with recovery", [
      "Use a job for work that is too long for one request, or that runs on a schedule. Declare it in `jobs`. Start it with `start` of an action or an installation, with `ctx.jobs.start(id)`, or with `every`. Jobs need a SQL store. See the [job fields](spec.md#job).",
      json("background"),
      exampleFile("src/handlers/jobs.backfill.ts"),
      "## Rules",
      [
        "- **Make each run safe to repeat.** Call `ctx.fence()` before each write outside the database. Write the rows of a page in one transaction. Give every loop, page walk and retry a named bound.",
        "- **Send a new record with `ctx.processRow`**, such as an expense or an entry. It stores the row key and a marker before the send, and sends at most once for each key of one `subjectId`. Its `send` makes the create with `runWrite`. After a lost answer, its `readBack` looks for the record. `src/handlers/jobs.import.ts` of the shape `import` and of `examples/csv-time-import` shows this.",
        "- **Send a change of a record with `writeOnce`** from `@apet97/clockify-addon-sdk/define`. `ctx.clockify` never repeats a write itself. `npm run verify` rejects a bare write when Clockify applies each repeat (`E_BARE_WRITE`), because a job runs again after an error. A `// bare-write: <reason>` comment accepts a write whose repeat does no harm.",
        "- **Read the answer of `ctx.jobs.start`.** `--check` reports `E_START_UNREAD` when nobody reads it.",
      ].join("\n"),
      "## A start that is refused",
      "The `status` of `ctx.jobs.start` is `refused` while a run of the same `subjectId` is open. With `concurrency` `one-per-job` or `one-per-workspace`, any open run refuses it. That run can be past the data that your handler just changed, so tell the person what happens next:",
      block(
        "ts",
        `const started = await ctx.jobs.start("backfill");
return {
  message:
    started.status === "started"
      ? "Saved. The add-on reads the entries now."
      : "Saved. A run is open. Start it again when it has ended.",
};`,
      ),
      "When a change must reach the open run, count the changes in `ctx.storage`. The run reads the count before its first page and again as its last step, and does the work once more when the count differs.",
      "## Rate limits, failures and lost runs",
      "`ctx.clockify` in a job:",
      [
        "- waits out a rate-limited read, also a report, which is a POST: as long as Clockify asks, at most `policy.addon.hintCap` milliseconds",
        "- checks the fence before it sends the read again",
        "- sends a read again after a failure that can pass, such as a 500",
        "- uses one budget of `policy.addon.waits` for all repeats of a call; read both values from `@apet97/clockify115-sdk/behavior`",
      ].join("\n"),
      "`writeOnce`:",
      [
        '- sends a write again after the rate-limit refusal of Clockify (a 429 whose `message` is "Too many requests!" or "Too many requests"), which comes before the write is applied: after the wait that it names, or 1 s doubling up to 10 s, at most 10 times, with a fence check before each send; then it returns `rate-limited`, safe to send in a later pass',
        "- sends a request again that never left the add-on",
        "- when Clockify says no (a 4xx with its message), returns `refused` with that `message` at once: store it for the person",
        "- reads back after a 429 with another body, a 5xx or a lost answer, and returns `applied` or `unresolved`",
      ].join("\n"),
      "While writes stay `unresolved`, work in bounded passes: list the records, send each missing change with `writeOnce`, list again and send only what is still missing. A fresh read decides each new write, so an update that is missing is safe to send again. A new record does not go in such a pass: send it with `ctx.processRow`.",
      "## Outside a job",
      "Somebody waits for the answer: a person 25 s for a page, view, action or link, and Clockify 7 s for a webhook or a lifecycle call. The kit starts no wait that ends later:",
      [
        "- a read (GET or HEAD) that gets a 429 is sent again after the pause, at most twice, only when there is time, and never in a webhook, which Clockify sends again",
        "- `writeOnce` returns `rate-limited`, `not-sent` or `unresolved` at once",
      ].join("\n"),
      "In a page or an action, throw `result.error`: the kit answers how much is saved and when to try again.",
      "The SDK keeps a lease on each run. If the process stops, the run is interrupted when its lease expires, and the job can start again. A start that the lease refuses runs once more right after it expires.",
      "To set up the workspace when the add-on is installed, read `installation-job.md`.",
      `The handler type is \`JobHandler<"jobs.<id>">\`. ${has("AddonJobContext")}`,
      "The signed test starts each job and waits until it succeeds. The `examples/e2e` tests of the SDK repository stop a job during a run and check the repair.",
    ]),
    "installation-job.md": recipe("Set up the workspace at the installation", [
      "Do not call Clockify in `lifecycle.installed`: Clockify refuses the new installation token with 401 until the add-on has answered, so the installation fails. It accepts the token 1 to 2 ms after the answer (measured on 2026-12-22 with two installations). Do the work in a job and name it in `start` of `installed`:",
      json("setup"),
      "## Rules",
      [
        "- The hook then has no handler file.",
        "- The subject ID is the job ID: when Clockify sends the installation again, only one run is open, and a later installation runs the job again. So make the job safe to repeat.",
        "- A run that returns has finished the set-up. So throw when something is missing, such as a write that `writeOnce` could not apply.",
        '- Give an admin page an action that calls `ctx.jobs.start("setup", { subjectId: "setup" })`. After a repair, an admin starts the job at once, and its success ends the retries. With `start` in the spec of the action, the job runs, but the retries continue.',
      ].join("\n"),
      "## What the SDK does",
      [
        "- When the first call comes before Clockify accepts the token, the SDK sends it again after 100 ms and then after longer pauses, for at most one minute.",
        "- A missing scope ends the run at once, and the error names the scope.",
        "- A run that throws is tried again after about 5 minutes, then after pauses that double, at most once a day, until a run succeeds or the add-on is removed. After a missing scope or plan feature, the next try is one day later.",
        "- When all places for jobs are taken, the job starts when a place is free.",
        "- A stopped process ends the run, and so does a Worker about [30 seconds after its answer](https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil). The SDK starts the job again when the lease of that run is over, at most two minutes later: at the next event of this installation (a page, an action, a webhook or a link) or at the next check of the schedules, every five minutes. The job needs no `every` for that.",
      ].join("\n"),
      "## Store something of the installation",
      'Only a handler gets the payload of the installation. To store something from it, leave out `start`, write the handler, and start the job in it with `ctx.jobs.start("setup", { subjectId: "setup" })`. Store it at the start of the job. The SDK does not start that run again when it fails or stops, so give the job `every` too: with `hour` it runs again one hour later.',
    ]),
    "projection.md": recipe("Keep a copy of time entries", [
      "Use a projection when the add-on needs many entries often: a total on each page view, a pace, an alert after a change. Do not write webhooks, a table and a reconcile job for that by hand. Late, repeated and lost webhooks, deletes and running timers each break such code in its own way, and the SDK handles all of them. An add-on that reads a few entries now and then needs no copy: use `timeEntriesIn` (`local-time.md`).",
      "Declare the copy in `projections`. Its name is also its table name. See the [projection fields](spec-parts.md#projection).",
      json("projection"),
      `The SDK adds the table, one webhook for each of ${list(copy.deliveries.map(({ event }) => event))}, and the hourly job \`projection.<name>\`, which reads every user's entries and corrects the table. It also adds the scopes of its own calls, ${list(copy.kept[0].uses)}. Do not list them in \`uses\` unless your handler calls them too. A projection needs a SQL store: \`sqlite\` or \`postgres\` on Node, \`d1\` on Workers. It takes these events for itself, so a webhook of the add-on cannot subscribe to them: react in \`changed\`.`,
      "Read the copy in any handler with `projections.<name>.rows(ctx, { startedFrom, startedBefore, where })` from `../generated/projections.js`. It returns the workspace's rows by start, typed by `fields`, with `startedAt` and `endedAt` in epoch milliseconds, and never a deleted entry. It has the entries of deactivated people too. SQL of your own on the table must say `gone = 0`, because the SDK keeps a deleted entry as a marked row. Do not write to the table.",
      stub("projection", "views.hours"),
      "`changed` runs after each delivery, when the table is already right. `before` and `after` are the entry's rows, `undefined` when the table has none. It also runs for a repeated delivery, so make it safe to run twice. Do not skip the work because `before` equals `after`: when your code fails, Clockify sends the delivery again, and then the two are equal. A lost webhook has no `changed`: the hourly job corrects the table, then `reconciled` runs with the number of corrected rows. So a value that must be right in the end needs `reconciled` too, or is computed from the rows when it is read.",
      stub("projection", "projections.entries.changed"),
      'The copy is empty until the first run of the hourly job, which starts at the first check for due jobs after the installation. To fill it at once, start that job at the installation with `"installed": { "start": "projection.<name>" }`, or from an action with `start: "projection.<name>"`. When you change `fields` after release, change the projection\'s name too: the table is made once, and the job fills the new one. Drop the old table in a migration with `DROP TABLE IF EXISTS`.',
      "The project gets `tests/projections.test.ts`. It creates, changes, deletes and restores entries as people do, loses and repeats webhooks, fails requests, and checks that the table equals Clockify's entries. Add the rules for your own tables to its `invariants`. In the request workflow, `workflow/invariants.ts` can use the same steps and faults: `steps: [...timeEntrySteps, …]` and `faults: timeEntryFaults`, both from `@apet97/clockify-addon-sdk/testing`.",
    ]),
    "offline-test.md": recipe("Write an offline test", [
      "`npm test` runs the tests offline, with no Clockify account, API key or server. A project with a page, a view or an action gets `tests/routes.test.ts`, one test for each of them. Fill in each test: seed, call, then check the exact reply, the workspace and the failure cases.",
      block(
        "ts",
        `test("POST /api/archive-tag", async (t) => {
  const twin = await startTwin(t);
  const tag = (await twin.user("POST", "/tags", { name: "Old" })).body;
  const { status, body } = await twin.call("/api/archive-tag", { method: "POST", body: { name: "Old" } });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, { archived: true, tagId: tag.id });
  assert.equal((await twin.user("GET", "/tags/" + tag.id)).body.archived, true);
  const missing = await twin.call("/api/archive-tag", { method: "POST", body: { name: "No such tag" } });
  assert.equal(missing.status, 404);
});`,
      ),
      'A view is a GET: `twin.call("/api/budget?projectId=" + project.id)`. The seeded workspace already holds users, projects, clients, tags and entries (`twin.user("GET", "/projects")` lists them). A handler that throws prints a `[clockify-addon]` line with the cause, and the reply is 500.',
      "A project with pages, views, actions, webhooks or jobs gets `tests/twin.ts`, on every runtime and store. `startTwin(t)` starts the add-on in the test process against the local Clockify emulator, with a fresh database of the project's store (SQLite in memory, a local D1 or a new schema of `CLOCKIFY_TEST_POSTGRES_URL`), installs it and returns:",
      [
        '- `call(path, { method, body, role })`: calls the route as the add-on\'s page does, with a fresh signed viewer token in `x-addon-token` and the same-origin headers. `role: "member"` or `"admin"` signs it for another role.',
        "- `user(method, path, body)`: acts as the workspace owner on the emulated Clockify API, under `/workspaces/{id}`, to seed what the handler reads and to read back what it changed. The emulator sends the webhooks of a change to the add-on before it answers, so the next line can check what a webhook handler did.",
        "- `anonymous(path)`: calls without a token or page headers. Expect 401.",
        "- `open(link, form)`: opens a [link page](link-page.md) or a feed as a person without an account does. With `form`, it sends the form of the page.",
        "- `addPerson({ name, manages, role, left })`: adds a person and returns the ID, for `user` of `call`. `manages` lists IDs of people and projects.",
        "- `runSchedules({ at })`: lets time pass until `at`, an ISO instant, then starts the scheduled jobs that are due, and a set-up that has not finished, and waits for each to end. It returns each job's `status`, `result` or `error`. Without `at`, one hour passes.",
        "- `advance(ms)` and `now()`: let time pass, and read the time that a handler gets from `ctx.now()`.",
        "- `finished(subjectId)`: waits for a job to end and returns its final state. It fails when the job takes more than 2 hours on the add-on's clock.",
        "- `app`, `db` and `errors`: the running add-on, its database and the errors that it reported.",
        "- `outside`: stands in for the add-on's [outside services](outside-service.md). `outside.calls` lists what the add-on sent, and a test replaces `outside.answer`. Each variable has an example value; the option `env: { variables }` sets another one.",
        "- `clock`: the emulator, with `clock.state` and the calls of `emulateAddon` (`emulator.md`).",
        "",
        '`startTwin(t, options)` takes the options of `emulateAddon` (`now`, `timeZone`, `role`, `seed`, `decisions`) and `transport(request, next)`, which stands between the add-on and Clockify: count the requests, change an answer, or never call `next`. A write that it answers itself never reaches the emulator, so `npm run ready` names that write in `twin.refusals`. An unknown option is an error. The defaults are those of `checkInvariants`: `decisions` is `"model"`, a fault hits the requests of the add-on, and one clock serves the add-on and the emulator.',
      ].join("\n"),
      block(
        "ts",
        `test("the nightly job waits out a rate limit", async (t) => {
  let requests = 0;
  const twin = await startTwin(t, {
    now: "2026-11-02T08:00:00Z",
    transport: (request, next) => {
      requests++;
      return next(request);
    },
  });
  twin.clock.inject({ kind: "clockify-429", retryAfter: 30, remaining: 1 });
  const [run] = await twin.runSchedules({ at: "2026-11-03T02:00:00Z" });
  assert.equal(run?.status, "succeeded", run?.error);
  assert.ok(requests > 1);
});`,
      ),
      "The clock does not run by itself. When the add-on waits (`ctx.sleep`, a pause after a 429, `writeOnce`, `setTimeout`), all other work runs first, then the clock goes to the end of the wait. So a test can check a pause of an hour. Do not wait in a test for time to pass on that clock: call `advance`. A file, a hash, a compressor, a child process or a request to a local server keeps its real time, and a deadline next to it does not come early. A page, action or hook that waits longer than Clockify does fails the test, and the error names the path, the wait and the missing answer of Clockify.",
      "The add-on runs in Node here on every runtime. For a Worker, `tests/addon.e2e.test.ts` runs it in workerd, and `npm run verify` refuses a Node global that Workers do not have, such as `Buffer` (`E_WORKER_GLOBAL`).",
      "For the generated end-to-end test, the records and clock of the emulator, faults and HTTP 501 answers, read `emulator.md`. For rules that must hold whatever people do, read `invariants.md`.",
    ]),
    "emulator.md": recipe(
      "Use the emulator: the generated test, records, clock and faults",
      [
        "The generator writes `tests/addon.e2e.test.ts`. It starts the add-on, connects it to the Clockify emulator of `@apet97/clockify115-testkit/addon` and sends signed lifecycle, page, action and webhook requests. `npm run regenerate` updates it and `tests/twin.ts` until you edit them, so put more tests beside them. `npm test` runs `tests/*.test.ts`.",
        "`fillWorkspace(clock, uses)` from `@apet97/clockify-addon-sdk/testing` gives the emulator more rows than one page of each list in `uses`, running timers, and people with no, one and two team managers. `exampleDeliveries` makes the deliveries of each webhook event: about a record of the workspace and, unless the event reports a new record, about a record that is gone.",
        "The generated test checks only that each request succeeds. To check a behaviour, act as a person in the emulator inside that test, after `INSTALLED`, then read the result. `clock.advance(0)` delivers the webhooks of the change. A failing handler prints a `[clockify-addon]` line with the cause.",
        block(
          "ts",
          `const entries = \`\${clock.backendUrl}/workspaces/\${clock.workspaceId}/time-entries\`;
const created = await clock.fetch(entries, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ start: "2026-11-02T09:00:00Z", end: "2026-11-02T10:00:00Z", description: "todo" }),
});
const { id } = (await created.json()) as { id: string };
await clock.advance(0);
const entry = (await (await clock.fetch(\`\${entries}/\${id}\`)).json()) as { description: string };
assert.equal(entry.description, "General work");`,
        ),
        'For a view or an action, call it as the script of the page does: `clock.sendFromComponent("/api/report?from=2026-11-01")` for a GET, or with `{ method: "POST", body }`, and read the JSON reply.',
        `\`emulateAddon({ manifest, role, handler, now })\` returns the emulator.\n\n${members(emulator, "It has")}`,
        "The emulator has its own clock. It starts at `now` (an ISO date or a timestamp with an offset), else at a fixed instant, not at the current time. Only `advance(ms)` moves it. Seeded time entries, approvals and time-off requests are relative to the UTC day of `now`: for example, the seeded entries are on the day before. So calculate expected dates from `now`, never from a fixed date.",
        "Under `startTwin`, `checkInvariants` and the local host, `ctx.now()` is the emulator clock. In the end-to-end test it is the real clock. Prefer `startTwin`. When you start the add-on yourself, pass `now: () => clock.now()`: then `ctx.sleep` fails and says so, because nothing moves that clock, and the emulator refuses the 51st request in one second of its clock until you advance it.",
        [
          "The workspace starts with these records. Take their IDs from `clock.state`:",
          "",
          "| In `clock.state` | Records |",
          "| --- | --- |",
          "| `users`, `groups` | `Mock User` owns the workspace and installed the add-on. `Other User` is a plain member. Both are in `Mock Group`. |",
          "| `projects`, `tasks`, `clients` | `Joined Project` and `Hidden Project`, which are private and have both people, and `Public Project`. Each has one task: `Joined Task`, `Hidden Task`, `Public Task`. `Joined Project` belongs to `Mock Client`. |",
          "| `entries` | One finished hour of each person on the day before `now`, without a project. |",
          "| `approvals` | The timesheet of `Other User` for the week before waits for a decision. |",
          "| `policies`, `timeOffRequests` | The policy `Mock Vacation`, in days. A request of `Other User` for one day waits for a decision. Clockify counts it as used, so the balance of `Other User` is 0 with 1 day used. |",
          "| `tags`, `expenseCategories` | `Mock Tag` and `Mock Travel`. |",
          "",
          "A rule about time off, approvals or totals meets these records too. The option `seed` adds records, and a test can change these through the API with `user`.",
        ].join("\n"),
        `\`inject({ kind, remaining })\` queues a fault for a bounded number of matching requests. The kinds: ${list(faults)}. By default, a fault takes the next matching request from any caller. Set \`caller: "addon"\` to hit only the add-on's own requests, which send \`X-Addon-Token\`. Set \`caller: "user"\` to hit only a person's requests. Then the simulated users of a test never get a fault meant for the add-on. Set \`operation\` to hit only requests of one Clockify operation, by its name in \`uses\`, such as \`operation: "timeEntries.update"\`. Without it, a fault for a write can hit another request than the one that the test means. The kinds ${list(unaimed)} do not take \`operation\`. \`checkInvariants\` aims its faults at the add-on unless a fault sets \`caller\`.`,
        'The emulator answers from responses recorded on a trial workspace. It answers an operation without a recording with HTTP 501 and the header `X-Clockify-Emulator: unknown`. For such a request of the add-on, a test prints `warning E_TWIN_REFUSAL <operation>`, and `--ready` and `--workflow verify` fail: the offline result says nothing about that operation, so compare it with a real workspace. `startTwin` and `checkInvariants` use `decisions: "model"` by default. Then the observed outcomes of the behaviour model for the role and plan decide the request, the reply has `X-Clockify-Emulator-Decision: model`, and the error of the add-on names the operation and reason. For recorded answers only, pass `decisions: "recorded"` to `startTwin`, or `emulator: { decisions: "recorded" }` to `checkInvariants`. The rate limit, retry timing and 429 bodies of the emulator are local choices. A passing simulation does not prove a permission on a real account.',
      ],
    ),
    "invariants.md": recipe("Write the invariants", [
      "`workflow/invariants.ts` exports `invariants = defineInvariants({ invariants, steps, faults, settled, upgrade })` from `@apet97/clockify-addon-sdk/testing`. Write one invariant for each promise of the request. An invariant checks the twin records (`world.clock.state`; its lists `entries`, `users` and `expenses` have the types `InvariantEntry`, `InvariantUser` and `InvariantExpense`) and the tables of the add-on (`world.db`), and returns a message when the rule is broken. Do not read the code or the stored settings of the add-on to decide what is correct.",
      `For a complete file, read \`node_modules/create-clockify-addon/shapes/team-report/workflow/invariants.ts\`. One rule and one step of the short-entries example of the SDK repository:`,
      invariantExample(),
      '- Each rule says how many records it compared: `world.compared(long.length, "an entry longer than the threshold")`. A rule that compared nothing in all runs proves nothing: the check fails and names the missing record. Then add a step or a record that gives the rule one. `propose` refuses a rule that never says it.\n- Keep what the steps did in a `WeakMap` keyed by `world.clock`.\n- Let your steps change only the records that they made.',
      'Steps act as users and Clockify do:\n\n| Call or hook | Does |\n| --- | --- |\n| `world.people()` | The IDs of the people who can log time now. |\n| `world.userFetch(userId)` | Calls the twin as a person, and the twin delivers the matching webhooks. It throws when the twin has no measured answer. Give the start and end of an entry in whole seconds. |\n| `world.clock.sendLifecycle("SETTINGS_UPDATED", { settings })` | Changes a setting. Draw 0 for a number too: an emptied field arrives as 0. |\n| `world.runSchedules()` | Moves the twin clock, which is also `ctx.now()`, an hour ahead and runs the due jobs. |\n| `world.advance(ms)` | Lets time pass. |\n| `world.now()` | The time that a handler reads from `ctx.now()`. Date the records of a step and a rule about "today" from it. |\n| `world.action(path, body, { user })` | Presses a page button, also as another person with their role. |\n| `world.finished(subjectId)` | Waits until a job ends and gives its last state. A button that starts a job answers before the job ends, so call this at the end of the step. |\n| `world.restart` | Restarts or crashes the process. |\n| `setup` | Prepares each run. |\n| `transport` | Stands between the add-on and Clockify. |\n| `removed` | Checks what removal leaves. |',
      'The harness adds records, steps and faults of its own, and injects the faults that you list between the steps: `clockify-429`, `proxy-429`, `repeat-page`, `skip-page`, `webhook-repeat` and the others in `emulator.md`. A twin fault hits only the requests of the add-on, never `world.userFetch` or `world.clock.fetch`. So a step can treat any error as a broken test. To aim a fault at people too, set `caller: "user"` or `"any"`. When a rule fails on a record or a step that you did not make, read `invariants-world.md`. The generated `tests/invariants.test.ts` passes the token codec, so the file needs no setup.',
      'The twin starts with a small seeded workspace (`emulator.md`). To add records that a rule needs, such as projects with budgets or entries with rates, give `defineInvariants` an option `emulator: { seed: { projects, entries, clients }, now }`. Seeded IDs must not repeat the default IDs. A request that no recording covers gets an answer from the behaviour model, not a 501. For recorded answers only, set `emulator: { decisions: "recorded" }`.',
      "The twin answers a report only when each entry of its period has a start and an end in whole seconds. When the report shows amounts, each entry also needs a whole number as `hourlyRate` and `costRate`, in the currency of the workspace.",
      "One virtual second passes before each step, so the rate limit of the twin applies to each step. A page, view or action sends a read answered 429 again at most twice. Its transport never sends a write again. `writeOnce` sends a write again only after Clockify's own refusal (`clockify-429`), never after `proxy-429`. So under repeated `clockify-429` faults, or after a `proxy-429` on a write, a page answers an error unless it handles it.",
    ]),
    "invariants-world.md": recipe("What the harness adds to the invariants", [
      "`checkInvariants({ addon, invariants, steps, faults, upgrade })` runs seeded random steps against the emulator, with faults, an upgrade from an earlier migration with stored data, and removal. It reports the first broken invariant and the seed that replays it. A misspelled option of the suite, a rule, a step or a call is an error.",
      "Each seed also chooses the world:\n\n- the time zone of the installing user (UTC, America/New_York, America/Los_Angeles, Europe/Belgrade, Asia/Kolkata or Pacific/Chatham)\n- a twin clock near a Monday 00:00 UTC or a daylight-saving change of that zone, so a time window sent as UTC instants fails on some seeds\n- the role of the installing user (owner or admin), the plan (at or above `minimalSubscriptionPlan`) and the currency (USD, EUR or JPY)\n- the first day of the week of the user and of the workspace, and the time zone of the process\n\nA rule reads these from `world.setting`. On a plan that refuses a value, the add-on must say so and must not show a wrong number. A failure names the simplest world that still fails and the parts it needs.",
      'To hold a part at one value, set `setting: { plan: "PRO" }`. To pin the zone or the clock, set `emulator: { timeZone, now }` in `defineInvariants`, or give a function `(seed, drawn) => options` that dates the seeded records around `drawn.now`. A pause of the add-on moves the twin clock and takes no real time.',
      [
        "The harness adds to every suite what people, Clockify and the network do. It takes only what fits the operations, events, jobs and settings of the add-on:",
        `- Records: ${defaults.filter((name) => name.includes("workspace")).join(", and ")}. They hold two people and two projects with one name, a person who left, a running timer, a break, entries over midnight and over the end of a week, and an archived project with time. The big one has 300 people and 5,000 entries, 500 of them alike.`,
        `- Steps and faults: ${defaults.filter((name) => !name.includes("workspace")).join("; ")}.`,
        "Each run has three default steps in its second half, every second one with a default fault. They change only records that the harness made. So a step of yours picks from its own records: `world.everyday(id)` tells which records the harness made. It lets a person from `world.people()` act, because `clock.state.users` also holds a person who left. A rule reads the state of Clockify, whoever changed it.",
        "Six things of this world break a rule or a step that looks right:",
        "- Two people have one name. Compare by ID, or expect the label of `userNames`, which adds the email address.",
        "- Some entries are older than the installation. An add-on that only follows deliveries never sees them. Keep their IDs in `setup`, and let the rule skip them until somebody changes them.",
        '- A break is a finished entry too, with `type: "BREAK"`. The request decides whether it counts.',
        "- Not everybody is a member of a private project, and Clockify refuses their entries on it. Choose a project that is `public` or has the person in `memberships`.",
        "- The big workspace has 300 people. A job that takes a part of them in each run needs several runs, so let `settle` run the schedules that often.",
        "- The installing user can move to another time zone and week start, and `world.setting` says where the user is now. When a step saves a time zone in the add-on, keep it for the rule.",
        "After a fault the harness waits for the redeliveries and checks `invariants`. When only a job can repair the damage, or time passed, it first calls `settle`, or runs the scheduled jobs when there is no `settle`, and also checks `settled`. At the end of a run without `settle`, the scheduled jobs run only when a rule in `settled` does not hold yet. Set `delivered: true` on a rule in `settled` that the deliveries alone must keep: it is checked before a job can repair the mistake. Built-in rules: every page answers, a page shows the name of a person, a project, a client, a task, a tag or a group and not the ID (beside a name that two of them have, the ID may stand), a record that fails stops no other record (go over the records of a job with `forEachRecord`), the add-on takes each event that Clockify sends (it does not answer each delivery of one with 4xx), an update after a 429 keeps what a person changed meanwhile, and a change of the add-on does not lead to the next one without end (Clockify reports the add-on's own changes too, so write only when the record is not yet right).",
        "Some things depend on what the request says, so the harness cannot add them. Write a step for each one that fits:",
        "- An admin changes a setting between the end of a period and its message, or after the message.",
        "- A person undoes what the add-on wrote.",
        "- A client or a project is deleted while the add-on holds numbers about it.",
        "- A person removes a receiver while a job sends its messages.",
        'Each write that a handler declares in `uses` must reach Clockify in one run at least. A rule says nothing about a write that never happened, so the check fails and names the handler and the operation. Add the step or the record after which the add-on makes the write. When no run can make it, say why, and the report and the proposal show the reason: `untriedWrites: { "jobs.close timeEntries.update": "The emulator has no answer to it" }`.',
        'To let one default come more often, set `defaults: { "a year passes": { weight: 3 } }`. To leave one out, give the reason: `defaults: { "a person splits an entry": { leaveOut: "The add-on reads no list" } }`. The report and the proposal show it. A page that shows IDs on purpose gets its reason in the same way: `showsIds: { "/settings": "The form asks for the ID of a project" }`. `report.steps`, `report.faults`, `report.compared` and `report.writes` say how often each step ran, how often a request or a delivery met each fault, how many records each rule compared, and how often Clockify took each write. `formatInvariantReport(report)` names in a few lines what never came, and what the emulator could not answer. Read it after a pass too.',
      ]
        .join("\n\n")
        .replaceAll(".\n\n- ", ".\n- "),
      "The harness checks the rules after the world settles: after each step, it lets virtual time pass until the twin made each scheduled webhook redelivery. The default gaps are the measured ones: 60 s, 11 min and 31 min after a refused attempt. Clockify stops 24 hours after the first attempt (owner-stated, not measured). The number of attempts in that window is unknown, so the twin repeats the 31-minute gap by its own choice. So a webhook handler can throw on a 429 and rely on the redelivery. A queued 429 fault whose `retryAfter` passed is dropped before the redelivery. A sustained fault, such as `server-error`, is not dropped. A handler that answers 2xx and drops the work still breaks the rules. The trace names each delivery that the twin gave up on.",
      "The harness also fails when a handler asks `jobs.progress` only for IDs that no job reported. It opens each page at the end of a run. When a page shows progress only while a job runs, open it in a step at that time. Set `immediate: true` on a rule that must also hold directly after a step, before a redelivery. The SDK repository has a complete example: `examples/time-ledger/tests/invariants.ts`.",
    ]),
    "readiness.md": recipe("Run the readiness check", [
      "Run `npm run ready` before you submit a version. It checks the spec and generated files, that each question of the spec has an answer, the source for fixed hosts, secrets, IDs and token logs, the plan of each operation, storage and deployment settings, the manifest key, the listing fields, and then runs the add-on in the emulator. It exits with code 1 if a check fails. Add `--json` for a report that a tool can read. Fix each `fail` line, then run it again.",
      "It also checks that each handler calls exactly the operations in its `uses` list and that each manifest scope is needed, that no table holds the installation token in plain text, that removal leaves no row holding the workspace's ID in any table of the database, and that each request answers within 2 seconds. Each failed check names the Marketplace guidance that it enforces.",
      'It uses the add-on in a workspace that has records. It fills in and sends each form of a page as a person does, lets the jobs work on what was saved, and presses the buttons that the pages show then. It opens the links that the add-on made as a person who has only the link, and sends the form of the page. It does the same in a second workspace with the same database, and looks for records of the other one. The names in the emulator hold `&lt;b&gt;` and quotes, and a page must show them as they are. It opens each page and view once more in a workspace with 300 people, and names one that asks Clockify about once for each person: whoever opens it waits. For a Worker it runs the jobs there too: one run may send at most 1,000 queries to D1. When an action refuses a field in `errors`, it corrects the field by what the message says, so name the wanted format there, as in "Enter a month as YYYY-MM." It calls the views and actions that no page shows with example values, sends each webhook event about a record that exists and, unless the event reports a new record, about one that is gone, sends wrong input, and opens each page while Clockify fails. The pauses of the add-on pass on the emulator\'s clock. A `warn` line names what this run could not show: no write to Clockify and no job at work at all, an action that it could not judge, a job that failed or returned before its first call to Clockify, a list that was read to its first page only or not at all, an answer of an outside service that the add-on needed, a table without a row. Write a test for each, or make sure that the add-on is meant to do so. An action that refused all that the check sent needs a test of your own that gets the wanted answer: the check runs your tests and counts the routes that answered them with success.',
      "The list of checks is in the Readiness section of `node_modules/create-clockify-addon/README.md`. `npm run studio` shows the same checks after each change.",
      "The checker never contacts the Marketplace. Enter the descriptions, privacy policy, screenshots and pricing in the Developer Portal yourself.",
    ]),
    "deploy.md": recipe("Deploy", [
      "## Variables",
      `On Node, \`npm start\` runs \`${scripts.start}\`. Set the variables in the host environment, or in \`.env\` on Node and \`.dev.vars\` on Workers.`,
      [
        "| Variable | Runtime | Meaning |",
        "| --- | --- | --- |",
        ...Object.entries(variables).map(
          ([name, meaning]) =>
            `| ${code(name)} | ${read[name].join(", ")} | ${meaning} |`,
        ),
        "| `ADDON_KEY` | Node, Worker | 32 random bytes in base64. It encrypts the stored tokens of SQL stores. Keep it stable, in a secret store. |",
        "| `OUTSIDE_LOCAL_ORIGIN` | Node, Worker | A loopback origin that gets every call to an outside service. Tests and local runs only. |",
      ].join("\n"),
      "`.env.example` lists the variables of the spec: those in `variables` and those of the services in `outside`. The add-on does not start while one is missing or malformed.",
      "## Deploy a Workers project",
      "Keep the cron trigger in `wrangler.toml`, or scheduled jobs do not run and a failed set-up waits for the next event. One run of it serves about 75 installations with a small job: `scheduled-job.md` says how to get more. Never put `ADDON_KEY` in `wrangler.toml`.",
      [
        "1. Sign in with `wrangler login`. The deploy goes to that Cloudflare account.",
        "2. Set each secret and service address from `.env.example` in the environment of the deploy command. The command stores them as Worker secrets.",
        "3. Set the other variables of `.env.example` under `[vars]` in `wrangler.toml`.",
        "4. Run `npm run deploy`.",
      ].join("\n"),
      "`npm run deploy` does this:",
      [
        "- It refuses the placeholder `key` in the spec.",
        "- It runs `npm run verify` and stops when that fails. `npm run deploy -- --force` deploys without it.",
        "- With the `d1` store, the first deploy creates the D1 database and writes its ID over the placeholder in `wrangler.toml`.",
        "- It applies a `migrations/` folder with `wrangler d1 migrations apply`. The SDK applies the `migrations` of the spec on the first request of the Worker.",
        "- With a database store, if the Worker has no `ADDON_KEY` secret, it sets one from the environment or from new random bytes.",
        "- If `PUBLIC_BASE_URL` is not set under `[vars]`, it writes the `workers.dev` URL there.",
        "- It checks that the deployed `/manifest` answers 200 and validates. Then it prints the URL to install in Clockify.",
        "- It never prints a secret.",
      ].join("\n"),
      "Without `CLOCKIFY_PARENT_ORIGIN` under `[vars]`, the Worker runs for a developer workspace.",
      "Cloudflare limits the queries, the requests and the time of one run. `scheduled-job.md` has the numbers. The free plan allows 50 D1 queries in one run, and a job soon needs more.",
      "## Deploy a Node project",
      "A Node project has no deploy command.",
      [
        "1. Run `npm run verify`.",
        "2. Bundle `src/index.ts` with esbuild (`--platform=node --format=esm`).",
        "3. Start the bundle on your host with the variables above.",
      ].join("\n"),
      "`docs/guides/deployment-and-operations.md` in the repository `apet97/addon-ts-sdk` has the exact commands.",
      "## Install in Clockify",
      "In the Developer Portal, add `${PUBLIC_BASE_URL}/manifest`. Clockify reads the manifest over public HTTPS, so give a local server a tunnel. In a developer workspace, set `CLOCKIFY_PARENT_ORIGIN=https://developer.clockify.me` and `DEVELOPER_MODE=true`.",
      "## Request limit",
      "Clockify allows an add-on 50 requests per second in one workspace, for all isolates and processes together. The default request budget (`requestBudget`) is 40 per second:",
      [
        "- On D1 and PostgreSQL, the database shares the budget, so any number of Worker isolates or Node processes stay under it.",
        "- On SQLite, the budget is per process. Run one process per database file, or set `requestBudget: { shared: true }` when several processes share it.",
      ].join("\n"),
      "## Failures and keys",
      `Without \`onError\`, the runtime writes each failure to stderr as one redacted line (\`${types.name(observability, "logAddonError")}\`). It hides a text that has a word such as \`token\` or \`key\`, but keeps a code at the end of a text, such as \`token_revoked\`. To send failures elsewhere, pass \`onError\` to \`serve\` or \`worker\`. An \`${types.name(storageErrors, "AddonStorageError")}\` is a storage failure that the SDK describes, such as stored credentials that the codec cannot read.`,
      `To change \`ADDON_KEY\`, pass \`${types.name(installations, "createRotatingClockifyTokenCodec")}(newCodec, oldCodec)\` as the codec. It writes with the new key and reads with either key.`,
    ]),
    "request-workflow.md": recipe("Take a request to a verified add-on", [
      "Use this workflow when a person describes an add-on in plain language. It makes a spec, invariants and a plan of API effects, and a person approves them. Then it generates, completes, verifies, audits and packages the add-on. No step contacts Clockify or deploys.",
      "Each step is `create-clockify-addon <dir> --workflow <step>`. `--workflow run` does the steps in order. It stops at the first step that is not done and prints the next command. Add `--json` to a step for a report that a tool reads.",
      '## 1. Write the spec\n\nRun `create-clockify-addon <dir> --workflow start --request "<text>"` (or `--request @file`). It writes the request word for word to `workflow/request.md`, with a starter `addon.spec.json` and `workflow/invariants.ts`. It prints the shapes. Start from the one that fits, or without one.\n\nRead `spec.md`. Map each sentence of the request to the spec:\n\n| Question | Spec field |\n| --- | --- |\n| Who sees the result? | A component and its `accessLevel` |\n| Which Clockify changes feed it? | Webhook `events`: every event that reports the change. `propose` names the missing ones. Leave `mode` out, and let the handler read the record again. |\n| Does it need many time entries often? | `projections` keeps a copy of them: `projection.md` |\n| What else does it store? | `migrations`. Give each table a `workspace_id` column, so that uninstall removes the rows. Select the rows of each query by it: one database holds the rows of every workspace (`E_ROWS_UNSCOPED`). |\n| What does an admin set? | `settings` |\n| What runs in the background? | `jobs` |\n| What must it do in Clockify at installation? | A job, named in `start` of `lifecycle.installed` |\n| Where does it run? | `runtime` and `store`: `worker` with `d1` for Cloudflare, `node` with `sqlite` or `postgres` for a server |\n| Does it use a mail service, chat or calendar? | `outside`, with what the add-on sends or reads there |\n\nIn the `uses` list of each handler, put exactly the Clockify operations that it calls, by their names in `@apet97/clockify115-sdk/operations`. Each of them becomes a scope, so build the smallest add-on that meets the request. Set `description`, and `key` when you know the Developer Portal key.',
      "## 2. Write the invariants\n\nIn `workflow/invariants.ts`, put one rule for each promise of the request, and the steps that people take. Read `invariants.md` first.",
      "## 3. Answer the open questions\n\nRun `--workflow propose` as soon as the spec names its operations. It prints the questions that the request leaves open. `open-questions.md` says which of them you may answer yourself, and how to record an answer.",
      "## 4. Propose, then stop for approval\n\nRun `--workflow propose` again. It formats the invariants, checks the spec and writes `workflow/PROPOSAL.md`: the request, the questions with their answers, the spec, the plan of API effects, the invariants and the risks. The plan gives each operation its request, effect (read, create, update, delete or action), retry safety from the behaviour model with the evidence label, and scope. An operation that names no record, such as a timer stop, says so in place of a retry safety. The risks list:\n\n- each operation that deletes or overwrites a record, with who can start it\n- each write that a retry could apply twice\n- each operation without evidence of add-on access\n- each field that needs a higher plan than `minimalSubscriptionPlan`, such as `billable: true` on FREE: when the add-on sends it, raise the plan\n\nFix what the risks show, then propose again.",
      "`propose` refuses with `E_WORKFLOW_FINDINGS` what a later step refuses:\n\n- an operation above the lowest plan\n- a webhook or job that adds or changes the time of other people on FREE\n- memory storage, or the placeholder key\n- a migration that fails\n- a type error or a wrong option in the invariants\n- a step that calls an action, view, page, webhook or setting that the spec does not have\n\nIt lists each finding with its advice and writes no proposal. Correct all of them, then propose again. `approve` checks the files again.",
      "`propose` also runs `setup()` of the invariants in each seeded world, up to the point where it needs the add-on. It runs no step and no rule, because no handler exists yet. The invariants can import packages, types and `src/generated/*`, also before `generate`. Put all other code into `workflow/invariants.ts`: the approval covers no other file. For a PostgreSQL add-on, set `CLOCKIFY_TEST_POSTGRES_URL`, or its migrations do not run here.",
      '**Then stop.** Show `workflow/PROPOSAL.md` to the person. Ask them to run `create-clockify-addon <dir> --workflow approve --by "<their name>"` in their own terminal. An agent never approves its own proposal. The command shows the proposal digest and the questions that were not asked, and asks for a one-time code. It refuses without an interactive terminal, or when an agent or CI variable is set (such as `CLAUDECODE`, `CODEX_SANDBOX`, `OPENCODE`, `AI_AGENT` or `CI`). The result, `workflow/approval.json`, binds the reviewer to the digest of the request, spec, invariants and proposal, with `mode: "attended"`.',
      '`--unattended` records an approval without a person, marked `mode: "unattended"`. Use it only when the person explicitly tells you to, and say so in your report. The audit warns about it, and the preview lists it as a blocker.',
      "The terminal check is not a security boundary against a process that fakes a terminal or writes `approval.json`. A team that needs proof keeps `approval.json` under review in version control.",
      "The approval covers exactly the reviewed files. After a change of the request, spec or invariants, `generate`, `verify`, `audit` and `preview` refuse with `E_WORKFLOW_UNAPPROVED` until the person approves the new proposal.",
      "## 5. Generate and complete\n\nRun `--workflow generate`, then `npm install` (not when `node_modules` links to an SDK checkout). `generate` also adds `tests/invariants.test.ts`. The generator owns `src/generated/`, `manifest.json` and the skill copies. It refuses a directory that holds more than `workflow/`, the spec and `node_modules`, so write `src/lib/` after it.\n\nThe step lists the handlers that still hold the generated stub. Write each one that calls Clockify or handles a webhook, job, action, view, link or projection. Recipes: `webhook-handler.md`, `scheduled-job.md`, `setting.md`, `link-page.md`, `ui-block.md`, `background-job.md`. For a service outside Clockify, `outside-service.md`. For days, weeks and months in the time zone of the user, `local-time.md`. Put shared code in `src/lib/`. Make each write safe to repeat. Then run `npm run format`.",
      "## 6. Verify, audit and package\n\nRun `--workflow verify`, then `--workflow audit`, then `--workflow preview --dry-run`. When one of them stops, or when an approved add-on changes, read `workflow-verify.md`.",
    ]),
    "open-questions.md": recipe("Answer the open questions", [
      `A request such as "Show managers who logged under their expected hours last week" has more than one valid reading. Whose time zone? Which day starts the week? Do running timers count? Who is a manager? What if somebody logs time for last week tomorrow? An add-on built on the wrong reading passes its own tests.

Run \`--workflow propose\` as soon as the spec names its operations, also before you write the invariants. It prints the open questions. The proposal shows each one with example data and with what each option does to it.

1. Look for the answer in the request. When the request states it, record it as \`answered\`, with the words of the request as the \`reason\`.
2. The proposal offers a usual value for ${usualDecisions}. When the request says nothing about one of them, you may take that value: record it as \`defaulted\` with its \`reason\`. Ask the person every other question, in one message, with the example and the options of the proposal.
3. Record what they say as \`answered\`. Some choices, such as \`custom\`, need a \`reason\` that states the rule. When they tell you to choose, or nobody can answer, record your choice as \`defaulted\` with a \`reason\`. The proposal shows the reviewer which answers are yours. Never record a guess as \`answered\`.
4. Read "Not asked" in the proposal (\`propose\` prints it too). Those questions miss only a word in the request. The words are English, so read the list with care for a request in another language. Record an answer when the add-on does one of those things.
5. Look for words that need a figure, such as "far below", "forgotten" or "a normal working day". \`request.measure\` asks about the common ones when no number setting of the spec gives the figure. Ask about each other one yourself.

Write the answers in \`addon.spec.json\`:

\`\`\`json
{
  "decisions": {
    "period.timeZone": { "choice": "viewer", "by": "answered" },
    "period.runningTimers": {
      "choice": "skipped",
      "by": "defaulted",
      "reason": "Last week is over, and a timer that still runs has no length."
    }
  }
}
\`\`\`

While a question has no entry, the approval refuses with \`E_WORKFLOW_UNDECIDED\`. An answer is part of the spec, so a changed answer needs a new approval. The generator writes the choices to \`src/generated/decisions.ts\`. Read them there (\`decisions["period.timeZone"]\`), and do not write a choice again. \`npm run spec:check\` reports \`E_DECISION_CONTRADICTED\` when the code shows another answer. It compares:

- \`period.timeZone\` with the time zone of \`ctx.days\`, \`dayWindow\`, \`startOfDayIn\`, \`localPeriod\` and a report request. For \`user\`, it also accepts the time zone of the viewer, which is right only when the viewer reads their own entries.
- \`period.weekStart\` with \`weekStart\` of \`localPeriod\` (without it, Monday) and of a report request.
- \`period.runningTimers\` with the timers that the code reads, and with the clock in place of the end that a timer lacks.
- \`period.entryTypes\` with the \`types\` of \`timeEntriesIn\`. For \`work\`, code that reads the rows of a detailed report must look at their \`type\`.
- \`period.rounding\` and \`records.archivedProjects\` with \`rounding\` and \`archived\` of a report request.

It judges what the code writes out, not a value that the code gets later. It cannot check the other answers, so write an invariant for each one that changes a result. Its steps need the record that tells the answers apart: an entry that still runs for \`period.runningTimers\`, an archived project for \`records.archivedProjects\`, an entry for an ended period for \`period.lateTime\`, new settings while a message waits for \`settings.change\`. \`propose\` prints each answer that no rule and no step tries, with the record that is missing. \`npm run ready\` warns while no test has it either.`,
    ]),
    "workflow-verify.md": recipe(
      "Verify, audit and package, and change an approved add-on",
      [
        "`--workflow verify` does these steps in order:\n\n1. It checks that `package.json` still holds the generated verify scripts.\n2. It runs `npm run verify` (types, spec, scopes, lint, format, the tests). Its last step, `npm run planted -- --within 60`, changes one thing in a copy of the project and runs the tests on it: the period one week early, the last entry lost, a length that is always 0. The `planted` check of the workflow also tries the bugs that the time limit left out, and fails for a bug that no test notices. Write the check that the message names, with expected values that the test works out itself. Do not weaken a test. List your own bugs in `tests/planted.json` as `{ bug, file, from, to }`.\n3. It runs the approved `workflow/invariants.ts` against the twin with faults, from its own runner, so an edited `tests/invariants.test.ts` cannot hide a broken rule. The hash of the file must match the approval.\n4. It runs the local host with `--offline`: it installs, opens and screenshots each page, uninstalls and must find no data left.",
        "The `twin` check fails when the twin refused a request of the add-on with 501. When an invariant fails, the report shows the steps, faults and seed that broke it. Fix the code. When the invariant itself is wrong, change it and get a new approval. Never weaken an approved invariant to make a run pass. In an outer sandbox where `sandbox-exec` cannot nest (`sandbox_apply: Operation not permitted`), add `--no-offline`.",
        "`--workflow audit` runs the readiness audit, with the static scope check and the invariants of the project. Fix each `fail` line (see `readiness.md`). Its `approval` check warns about an unattended approval. A passing verify records `workflow/verified.json`, and a passing audit after it adds to the file.",
        "`--workflow preview --dry-run` builds `dist/preview`: a self-contained Node bundle with a Dockerfile, or a Worker bundle with its `wrangler.toml`, and `preview.json` with the approval digest, bundle hash, deploy commands and blockers. A blocker is a placeholder key or D1 ID, an unattended approval, or code that has not passed verify and then audit since the approval. The preview fails until both pass for the current code. The dry run starts a Node bundle offline with throwaway settings and compares its manifest with `manifest.json`. The workflow never deploys. A person runs the deploy commands, then installs the preview from `<preview-url>/manifest` in a developer workspace.",
        [
          "| It stops at | Because | Do this |",
          "| --- | --- | --- |",
          "| proposal | A file is missing, or the invariants name no rule or no step | Write the file that the message names, then propose. |",
          "| proposal | `E_WORKFLOW_UNDECIDED` or `E_WORKFLOW_FINDINGS` | Answer each question in `decisions` and correct each finding, then propose. |",
          "| approval | No approval, or the files changed since it | Show `workflow/PROPOSAL.md` to the person and wait. |",
          "| install | The SDK, client or testkit does not load | `npm install` |",
          "| complete | A handler is still the generated stub | Write it. |",
          "| verify | `npm run verify`, the approved invariants or the local host failed | Fix the code: the message has the output. Never edit the invariants test or the verify scripts to pass. |",
          "| verify | `planted` | Write the check that the message names. A changed invariant needs a new approval. |",
          "| verify | `scripts`: `package.json` changes the generated verify scripts | Restore the scripts that the message names. |",
          "| verify | `sandbox-exec could not apply the offline profile` | Run again with `--no-offline`. |",
          '| verify | `twin has no recording for <operation>` | Neither a recording nor the behaviour model decides that request, or the invariants set `decisions: "recorded"`. Use a request that the twin answers. When none does the job, keep the invariant, test that path with a wrapped `fetch` and report the gap. |',
          "| audit | A readiness check failed | Fix each failed check. |",
          "| preview | The bundle did not build or serve its manifest | Fix the error that it shows. |",
          "| preview | Verify or the audit has not passed for the current code | Run `--workflow verify`, then `--workflow audit`. |",
        ].join("\n"),
        '## Change an approved add-on\n\nEdit the spec, the invariants or the request, then run `--workflow propose` again. "Changes since the approval" in `workflow/PROPOSAL.md` lists each new, dropped and changed scope, operation, webhook, handler, job state, migration, invariant, decision and spec field. Show this list to the person first. `Migration needed` marks stored data that the change would break: write that migration, then propose again. The new proposal needs a new approval. When nothing changed, the command prints a line that starts with `Nothing changed since`, and the approval stays valid.\n\nWhen Clockify changes an operation, find the code that uses it: `create-clockify-addon <dir> --impact projects.create`, or `--impact @drift-report.json` for the drifted operations of a drift report. `<dir>` is one project or a folder of projects. It prints each handler, what runs it, and the file and line of each call, also through a helper such as `timeEntriesIn`. When a line says that no call was found, read that handler: the command does not see a call on a client typed as `any`. Add `--json` for a tool.',
      ],
    ),
  };
}

function skillEntry(scripts) {
  for (const name of new Set([
    ...Object.keys(scripts),
    ...Object.keys(commands),
  ]))
    if (!scripts[name] || !commands[name])
      fail(
        `Describe npm run ${name} in scripts/agent-docs.mjs, or remove it there.`,
      );
  return `---
name: build-clockify-addon
description: Build a Clockify Marketplace add-on with create-clockify-addon and @apet97/clockify-addon-sdk. Use it to turn an add-on idea into addon.spec.json, generate the project, write handlers, jobs, pages and settings, test offline in the Clockify emulator, check Marketplace readiness and deploy to Node or Cloudflare Workers.
---

# Build a Clockify add-on

\`create-clockify-addon\` compiles \`addon.spec.json\` into the manifest, the exact scopes, typed handler signatures and a signed offline test. Write the handlers in \`src/handlers/\` and shared code in \`src/lib/\`. The generator owns \`src/generated/\`, \`manifest.json\` and the copies of this skill, so do not edit them.

## Done means

Before you report, run \`npm run format\`, then \`npm run verify\` in the project. The add-on is done only when \`npm run verify\` passes: \`npm test\` is only a part of it. When it fails, fix the code and run both again. When you cannot run it, say so in the report.

## Recipes

The recipes are in \`${recipesPath}\`. Read only the ones for the current task, each with a command of its own: a shell cuts a long answer.

## Start from a shape

\`create-clockify-addon <directory> --shape <shape> --request "<text>"\` writes a working add-on of one kind: the spec, handlers, page, invariants and tests that plant bugs. \`npm run verify\` passes as it is. When no shape fits, start with the workflow below.

${shapeRows.map(({ name, take, leave }) => `- \`${name}\`: ${take} ${leave}`).join("\n")}

The spec holds each question that a request must answer, with \`"by": "open"\`, its options and what the code does now. \`npm run verify\` only counts the open ones. \`npm run ready\` lists them and refuses until each one has an answer, and so do \`npm run deploy\` and the approval. Answer them before you call the work done:

1. When the request gives the answer, set \`by\` to \`answered\` and quote the request in \`reason\`.
2. When it does not, you may decide ${usualDecisions} yourself: take the usual value, set \`by\` to \`defaulted\` and write a \`reason\`.
3. Ask the person who made the request every other question, in one message. Only that person knows whose time counts, who sees it and what is sent. When they tell you to choose, or nobody can answer, record your choice as \`defaulted\` with a \`reason\`. Never record a guess as \`answered\`.

Where an answer is not what the code does now, change the code and \`workflow/invariants.ts\` too.

## Workflow

When a person must approve the add-on before you write it, follow \`request-workflow.md\`. It adds a proposal, an approval, the audit and a preview bundle.

1. Describe the add-on: who uses it, where Clockify shows it, which events change its data, what it stores and what runs in the background. Pick \`runtime\` and \`store\` from \`deploy.md\`.
2. Write \`addon.spec.json\`. \`spec.md\` lists the fields. A view or an action needs no component: put it in \`views\` or \`actions\`. Declare a component only when you write its page. In a handler's \`uses\` list, put each Clockify operation that it calls, by its name in \`@apet97/clockify115-sdk\`.
3. Generate. For a new project, run \`npx -p create-clockify-addon -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk create-clockify-addon ./my-addon --spec ./addon.spec.json\`, then \`npm install\` in \`my-addon\`. Until version 2 is on npm, run \`npm run local:new\` in \`apet97/addon-ts-sdk\` instead. In a project, run \`npm run regenerate\`, then \`npm run doctor\`, and \`npm install\` if \`package.json\` changed.
4. Write each new handler file. Its stub shows how to call each operation in \`uses\` on \`ctx.clockify\`, or the helper of the SDK to use instead. Recipes: \`webhook-handler.md\`, \`scheduled-job.md\`, \`setting.md\`, \`link-page.md\`, \`ui-block.md\`, \`background-job.md\`. For a copy of the time entries, \`projection.md\`. For mail, chat or another service, \`outside-service.md\`. For totals by day, week or month, \`local-time.md\`. To end a running timer, \`stop-timer.md\`. For names, managers and people who left, \`people.md\`. For a source outside Clockify that changes, \`import-in-step.md\`. For a value that people change too, such as a rate, \`own-values.md\`.
5. Test offline: \`npm test\` runs the signed tests against the emulator in seconds. For each view and action, fill in its test in \`tests/routes.test.ts\`: seed the workspace with \`twin.user\`, call the route with a signed token with \`twin.call\`, and check the reply and the workspace, including the success path. Recipe: \`offline-test.md\`.
6. Finish: run \`npm run format\`, then \`npm run verify\`. It fails while a handler that calls Clockify, or a webhook, job, action, view, link or projection, is still the generated stub. It prints \`warning E_PLANTED_BUG\` for each planted bug that no test notices: write the check that the message names. \`npm run ready\` tries every bug. Do not change the generated scripts: \`npm run spec:check\` fails on a changed one.
7. Check readiness with \`npm run ready\`. Recipe: \`readiness.md\`.
8. Deploy to Node or Workers. Recipe: \`deploy.md\`.

## Commands

${Object.keys(scripts)
  .map((name) => `- \`npm run ${name}\`: ${commands[name]}`)
  .join("\n")}

\`grep <code> node_modules/create-clockify-addon/README.md\` explains a refusal code. \`npx create-clockify-addon --help\` lists the commands and options. The recipes \`spec.md\` and \`spec-parts.md\` list the spec fields.

## Limits

- The emulator answers from recordings of a trial workspace, and with HTTP 501 where it has none. It cannot prove a permission, a plan limit or a rate limit.
- Only a live developer workspace shows the installation, the pages in the real Clockify frame and real webhook deliveries.
- A handler gets only the operations in its \`uses\` list. An operation without evidence of add-on token access needs \`acceptUnverifiedOperations\`.
- \`lifecycle.installed\` and \`lifecycle.deleted\` cannot call Clockify. Set up the workspace in a job: \`installation-job.md\`.
`;
}

const creatorReadme = "create-clockify-addon/README.md";
/** The decisions with a usual value, which the author may take without asking. */
const usualDecisions = new Intl.ListFormat("en-GB").format(
  decisionPoints
    .filter(({ suggestion }) => suggestion)
    .map(({ id }) => `\`${id}\``),
);
/** The table of the shapes in the creator's README. The skill has the same rows as a list. */
const shapeTable = [
  "| Shape | Take it for | Do not take it |",
  "| --- | --- | --- |",
  ...shapeRows.map(
    ({ name, take, leave }) => `| \`${name}\` | ${take} | ${leave} |`,
  ),
].join("\n");
const verifySkill = ".claude/skills/verify-clockify-addon-invariants/SKILL.md";
const verifySkillCopy =
  ".agents/skills/verify-clockify-addon-invariants/SKILL.md";
const raw = "https://raw.githubusercontent.com/apet97/addon-ts-sdk/main/";
const clientLlms =
  "https://raw.githubusercontent.com/apet97/clockify-ts-sdk/main/llms.txt";
// Hand-written pages the index links to, each with the one line an agent reads.
const llmsReference = [
  [
    "Quick start",
    "docs/quick-start.md",
    "the shortest path from a request to an installed add-on",
  ],
  [
    "How an add-on works",
    "docs/how-an-addon-works.md",
    "lifecycle, signed requests and who owns what",
  ],
  [
    "Calling Clockify",
    "docs/guides/calling-clockify.md",
    "the bound client, retries, pagination and rate limits",
  ],
  [
    "Webhooks and idempotency",
    "docs/guides/webhooks-and-idempotency.md",
    "verification, deduplication and leases",
  ],
  [
    "Installation and storage",
    "docs/guides/installation-and-storage.md",
    "storing tokens and installation state",
  ],
  [
    "Production kit",
    "docs/guides/production-kit.md",
    "request budget, migrations, job progress and webhook replay",
  ],
  [
    "Local host",
    "docs/guides/local-host.md",
    "running an add-on against the emulator",
  ],
  [
    "Creator reference",
    creatorReadme,
    "every refusal code. `create-clockify-addon --help` lists the commands and options; spec.md and spec-parts.md list the spec fields",
  ],
  [
    "SDK README",
    "addon-sdk/README.md",
    "entry points of @apet97/clockify-addon-sdk",
  ],
];

const firstSentence = (text) =>
  (/^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text).replace(/\s+/g, " ");

function frontMatter(text, name) {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  const field = (key) =>
    new RegExp(`^${key}:\\s*(.+)$`, "m").exec(head)?.[1]?.trim();
  if (!field("name") || !field("description"))
    fail(`${name} needs name and description front matter.`);
  return { name: field("name"), description: field("description") };
}

/** Render llms.txt from the skills, the public API, the examples and the client's behaviour model. */
export async function renderLlms(
  files,
  {
    read = (name) => readFileSync(join(repository, name), "utf8"),
    model = JSON.parse(
      readFileSync(
        createRequire(import.meta.url).resolve(
          "@apet97/clockify115-sdk/behavior-model.json",
        ),
        "utf8",
      ),
    ),
    scopes,
  } = {},
) {
  scopes ??= (await import("@apet97/clockify115-sdk/addon-scopes"))
    .ADDON_SCOPE_OPERATIONS;
  const policies = new Map(model.policies.policies.map((p) => [p.id, p]));
  const value = (id) =>
    policies.get(id)?.value ?? fail(`The behaviour model has no policy ${id}.`);
  const claims = new Map(
    [model.shared.claims].flat(2).map((claim) => [claim.id, claim]),
  );
  const claim = (id) =>
    claims.get(id) ?? fail(`The behaviour model has no shared claim ${id}.`);
  const statuses = {};
  for (const { addonScope } of scopes)
    statuses[addonScope.status] = (statuses[addonScope.status] ?? 0) + 1;
  const skills = readdirSync(join(repository, ".claude/skills"))
    .sort()
    .map((dir) => `.claude/skills/${dir}/SKILL.md`)
    .map((path) => ({
      path,
      ...frontMatter(files[path] ?? read(path), path),
    }));
  const recipes = Object.keys(files)
    .filter((name) => name.startsWith(`${skill}/references/`))
    .sort()
    .map((name) => ({
      name,
      title:
        /^# (.+)$/m.exec(files[name])?.[1] ?? fail(`${name} has no title.`),
    }));
  for (const [, name] of llmsReference)
    if (!existsSync(join(repository, name)))
      fail(`llms.txt links to the missing ${name}.`);
  const exports = Object.keys(
    JSON.parse(read("addon-sdk/package.json")).exports,
  ).filter((entry) => entry !== "." && !entry.endsWith(".json"));
  const examples = readdirSync(join(repository, "examples"))
    .sort()
    .filter((dir) =>
      existsSync(join(repository, "examples", dir, "addon.spec.json")),
    )
    .map((dir) => ({
      dir,
      spec: JSON.parse(read(`examples/${dir}/addon.spec.json`)),
    }));
  const link = (title, name, description) =>
    `- [${title}](${raw}${name}): ${description}`;
  const limit = claim("rate.addon.limit").value;
  return [
    "# Clockify add-on SDK and create-clockify-addon",
    "",
    "> Build Clockify Marketplace add-ons: `addon.spec.json` declares the add-on, `create-clockify-addon` compiles it into the",
    "> manifest, exact scopes and typed handlers, and `@apet97/clockify-addon-sdk` runs it. Not affiliated with CAKE.com or Clockify.",
    "",
    `Calls to Clockify go through \`@apet97/clockify115-sdk\`; its own index is at ${clientLlms}.`,
    "",
    "## Rules an agent must follow",
    "",
    "Values come from the client's behaviour model (`@apet97/clockify115-sdk/behavior-model.json`); the SDK applies them.",
    "",
    `- Never send a write again after Clockify may have applied it (AM-4): transport repeats after a 429 are ${value("addon.replayAfter429")}.`,
    "  In a job, send a new record with `ctx.processRow`, which sends at most once for each key of a `subjectId`. Send a change with `writeOnce`",
    "  (`@apet97/clockify-addon-sdk/define`). It resends a request that never left the add-on, and a",
    '  write Clockify refused with its own 429 (`message` "Too many requests!" or "Too many requests"), which applies nothing:',
    `  after \`Retry-After\` or ${value("retry.refusedWritePause")} ms doubling to ${value("retry.refusedWritePause") * value("retry.refusedWriteCap")} ms with jitter, at most ${value("retry.refusedWrites")} times, with the job's fence (or`,
    "  `beforeResend`) checked before each resend. Refused every time, it returns `rate-limited`, safe to send later. When Clockify",
    "  says no (a 4xx with its message), it returns `refused` with that `message` at once: show it. After any other 429, a timeout",
    "  or a 5xx it reads back and returns `applied` or `unresolved`; never resend those.",
    "- A start or a stop of a timer and the delete of an invoice line do not name the record that they change. After the pause",
    "  of a rate limit that can be a timer that the person started since. So the kit sends these writes once. `writeOnce` sends",
    "  them again only with `read`, which looks at the running timer or the lines before each send (`stopTimer` has it). Without",
    "  it, decide again in the next run of the job, or tell the person.",
    "- `ctx.clockify` does not send a write that breaks a measured input limit, such as a description that is too long. `writeOnce`",
    "  returns `refused` with Clockify's `message`: show it and do not send the same input again. A page action that lets the",
    "  error through answers 400 with that message.",
    "- To leave every record right when some writes get a 429, reconcile in passes instead of resending: read the records, send",
    "  each change still missing with `writeOnce`, then read again and send only what the fresh read still shows missing (bound",
    "  the passes). An update that sets fields is safe to send again once a fresh read shows it missing.",
    "  For an update, pass `read`: it runs before each send, and the write builds its body",
    "  (`timeEntryUpdate.body`) from what it returns, so a resend never overwrites a person's edit. `read` reads the record",
    "  last: another Clockify call after it can wait as long as a resend.",
    "- Somebody waits for the answer to a request: a person 25 s for a page, view, action or link, Clockify 7 s for a webhook or a",
    "  lifecycle call. The kit starts no wait that ends later. A read (GET or HEAD) answered 429 is sent again after the pause, at",
    "  most twice, except in a webhook, which Clockify sends again. Give work that needs longer, such as changes of many records",
    "  after a setting changed, to a job that the handler starts (`ctx.jobs.start`). In a job a rate-limited read waits at most",
    `  ${value("addon.hintCap")} ms and repeats up to ${value("addon.waits")} times. Clockify allows ${limit.limit} requests per ${limit.seconds} s per add-on and workspace.`,
    "- Walk lists with `iterPages` or `iterAll` from `@apet97/clockify115-sdk/iter` and give every walk a page bound. The first",
    `  page index is ${claim("rest.page-origin").label} per operation, so never treat a short or truncated walk as proof of absence.`,
    "- Count days, weeks and months in the user's own time zone and week start (`viewerCalendar(ctx.clockify, ctx.claims)`):",
    "  build the period with `localPeriod` from `@apet97/clockify115-sdk/dates` and read entries with `timeEntriesIn`, which",
    "  asks which types count: breaks, holidays and time off are entries too (recipe `local-time.md`). Never send a local period's own instants as list bounds:",
    "  `npm run verify` rejects a direct `timeEntries.listForUser` call that can send `start` or `end` (`E_RAW_TIME_WINDOW`).",
    "- Read the time from `ctx.now()` and give it to library code as an argument. Never call `Date.now()` or `new Date()`",
    "  without an argument: `checkInvariants` and the local host run the add-on on Clockify's clock, at week starts and",
    "  daylight-saving changes, and only `ctx.now()` follows it. `npm run verify` rejects a raw clock read (`E_RAW_CLOCK`).",
    "- Find a clock hour of a local day with `clockHourIn(day, hour, timeZone)` (`@apet97/clockify-addon-sdk/define`), never by",
    "  adding hours to the start of a day or taking them off: a day with a clock change has 23 or 25 hours (`E_RAW_DAY_HOUR`).",
    "- Read the money of a detailed report row with `detailedAmount` (`@apet97/clockify115-sdk/reports`), never from `row.amount`:",
    "  Clockify rounds that field, so its sum differs from the total (`E_ROUNDED_AMOUNT`).",
    "- Keep every amount with its currency and never add amounts in different currencies. Rates, invoice and report amounts are in",
    "  minor units: 5000 is 50.00. The `amount` of an expense that you write is in major units, and its `total` in minor units:",
    "  `@apet97/clockify115-sdk/money` converts them. A total across several currencies is",
    `  ${claim("data.currency-scalar").label} in the model.`,
    "- List in a handler's `uses` exactly the operations it calls; the manifest scopes are derived from them and `npm run ready`",
    `  fails on a missing or extra scope. Of ${scopes.length} operations, ${statuses.recorded ?? 0} have a recorded add-on scope, ${statuses.unverified ?? 0} are unverified (they`,
    `  need \`acceptUnverifiedOperations\`) and ${statuses.unreachable ?? 0} are unreachable with an add-on token.`,
    "- Verify every lifecycle, component and webhook request before using it, and keep tokens out of logs and the browser.",
    "- Add-on tokens, as measured on developer.clockify.me: a call outside the manifest's scopes answers 401 (not 403) `Addon with id",
    "  <id> does not have permission <SCOPE>.`; the component (iframe) token lives 30 minutes and carries no time zone; uninstall",
    "  revokes the installation token at once; a reinstall issues a new token with a new `addonId`. Store the token from every",
    "  `INSTALLED` and never key data by `addonId` alone ([token facts](" +
      raw +
      "addon-sdk/docs/token-validation.md)).",
    "- Plans and roles change what Clockify answers. `npm run ready -- --plan PLAN` checks the operations against a plan; in code,",
    "  `planGuard` from `@apet97/clockify115-sdk` refuses a call the plan or a setting would refuse, and `checkRole` gives the measured role answer. A timer",
    "  started without a required project, task, tag or description cannot be stopped later, so supply them when you start it.",
    "- Test webhooks with the local host (`create-clockify-addon --host`, `--trigger <event>`): it makes the twin send every one of the",
    "  manifest schema's webhook events. Deploy a Workers spec project with `npm run deploy`, which runs `npm run verify` first.",
    "",
    "## Skills",
    "",
    ...skills.map((s) => link(s.name, s.path, firstSentence(s.description))),
    "",
    "## Recipes",
    "",
    ...recipes.map((r) => link(r.name.split("/").pop(), r.name, r.title)),
    "",
    "## Reference",
    "",
    ...llmsReference.map(([title, name, description]) =>
      link(title, name, description),
    ),
    "",
    "## SDK entry points",
    "",
    `\`@apet97/clockify-addon-sdk\` exports the root and ${exports.length} subpaths: ${exports.map((entry) => "`" + entry.slice(2) + "`").join(", ")}.`,
    "",
    "## Examples",
    "",
    ...examples.map(({ dir, spec }) =>
      link(
        dir,
        `examples/${dir}/addon.spec.json`,
        spec.description ?? spec.name,
      ),
    ),
    "",
    "Generated by `npm run docs:agents`; `npm run verify:docs` and `node scripts/agent-docs.mjs --check` fail when it is stale.",
    "",
  ].join("\n");
}

/** The files of each recipe project, with the written handlers in place of the stubs. */
export function recipeProjects() {
  const projects = Object.fromEntries(
    Object.entries(specs).map(([name, spec]) => [name, compile(spec)]),
  );
  for (const [name, files] of Object.entries(written))
    for (const [file, text] of Object.entries(files)) {
      if (!projects[name][file])
        fail(`The generator wrote no ${file} for the ${name} recipe.`);
      projects[name][file] = text;
    }
  return projects;
}

/** The creator's README with the rows of the shapes in its table. */
function readmeWithShapes() {
  const readme = readFileSync(join(repository, creatorReadme), "utf8");
  const table = /^\| Shape .*?(?=\n\n)/ms;
  if (!table.test(readme)) fail(`${creatorReadme} has no table of the shapes.`);
  return readme.replace(table, () => shapeTable);
}

/** Refuse a page that names a missing recipe, and a recipe that no other page tells the reader to open. */
export function checkRecipeNames(files) {
  const pages = Object.entries(files).filter(([name]) =>
    name.startsWith(`${skill}/`),
  );
  const recipes = pages
    .map(([name]) => name.slice(`${skill}/references/`.length))
    .filter((name) => Object.hasOwn(files, `${skill}/references/${name}`));
  const named = new Set();
  for (const [name, text] of pages)
    for (const [, page] of text.matchAll(/[`(]([a-z-]+\.md)\b/g)) {
      if (!recipes.includes(page)) fail(`${name} names the missing ${page}.`);
      if (!name.endsWith(`/${page}`)) named.add(page);
    }
  for (const page of recipes)
    if (!named.has(page))
      fail(`No page says when to read ${page}. Name it in the page before it.`);
}

/** Render the skill, its references, the repository copies of the skill and llms.txt. */
export async function renderAgentDocs() {
  const projects = recipeProjects();
  const types = loadTypes(projects);
  const { scripts } = JSON.parse(compile({})["package.json"]);
  // npm runs these after typecheck and test, so they are no commands for the agent.
  delete scripts.posttypecheck;
  delete scripts.posttest;
  const files = {
    [`${skill}/SKILL.md`]: skillEntry(scripts),
    ...Object.fromEntries(
      Object.entries(references(types, scripts, projects)).map(
        ([name, text]) => [`${skill}/references/${name}`, text],
      ),
    ),
  };
  for (const copy of skillFiles) files[copy] = files[`${skill}/SKILL.md`];
  files[creatorReadme] = readmeWithShapes();
  for (const [name, text] of Object.entries(files))
    files[name] = await format(text, {
      ...(await resolveConfig(join(repository, name))),
      filepath: name,
    });
  checkRecipeNames(files);
  files["llms.txt"] = await renderLlms(files);
  // A shape has copies of the files that it shares with an example.
  for (const { name, shared } of shapes)
    for (const [dir, copies] of Object.entries(shared))
      for (const file of copies)
        files[`create-clockify-addon/shapes/${name}/${file}`] = readFileSync(
          join(repository, "examples", dir, file),
          "utf8",
        );
  Object.assign(files, postgresExample());
  // The verification skill is hand-written in .claude/skills; .agents/skills holds a generated copy.
  files[verifySkillCopy] = readFileSync(join(repository, verifySkill), "utf8");
  return files;
}

/** The example on PostgreSQL is the SQLite one with another store: its spec, its own code and its tests of both. */
function postgresExample() {
  const read = (file) => readFileSync(join(repository, example, file), "utf8");
  const files = ["src/handlers", "src/lib"]
    .flatMap((folder) =>
      readdirSync(join(repository, example, folder)).map(
        (name) => `${folder}/${name}`,
      ),
    )
    .concat("tests/invariants.ts", "tests/routes.test.ts")
    .map((file) => [file, read(file)]);
  files.push([
    "addon.spec.json",
    read("addon.spec.json").replace('"store": "sqlite"', '"store": "postgres"'),
  ]);
  return Object.fromEntries(
    files.map(([file, text]) => [`${examplePg}${file}`, text]),
  );
}

/** List the rendered agent docs that differ under root, and stray recipe files. */
export function staleAgentDocs(files, root = repository) {
  const at = (name) => join(root, name);
  const stray = readdirSync(at(`${skill}/references`))
    .map((name) => `${skill}/references/${name}`)
    .filter((name) => !Object.hasOwn(files, name));
  return [
    ...Object.keys(files).filter(
      (name) =>
        !existsSync(at(name)) || readFileSync(at(name), "utf8") !== files[name],
    ),
    ...stray,
  ];
}

/** Name each page of the skill that is too long for one answer of an agent's shell. */
export function longAgentDocs(files) {
  return Object.entries(files).flatMap(([name, text]) => {
    const limit =
      name === `${skill}/SKILL.md`
        ? longest.entry
        : name.startsWith(`${skill}/references/`)
          ? longest.recipe
          : Infinity;
    const bytes = Buffer.byteLength(text);
    return bytes > limit
      ? [
          `${name}: ${bytes} bytes, and the limit is ${limit}. An agent's shell cuts an answer above about 12,000 characters to 2 KB, so the agent does not see this page. In scripts/agent-docs.mjs, delete what another page says, or move a topic that few readers need to a page of its own and name that page here.`,
        ]
      : [];
  });
}

/** Everything that npm run docs:agents:check refuses under root. */
export function agentDocProblems(files, root = repository) {
  return [
    ...staleAgentDocs(files, root).map(
      (name) => `${name}: stale agent doc. Run npm run docs:agents.`,
    ),
    ...longAgentDocs(files),
  ];
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const files = await renderAgentDocs();
  if (process.argv.includes("--check")) {
    const problems = agentDocProblems(files);
    for (const problem of problems) console.error(problem);
    if (problems.length) process.exit(1);
    console.log(`${Object.keys(files).length} agent docs match the code.`);
    process.exit(0);
  }
  for (const problem of longAgentDocs(files)) console.error(problem);
  rmSync(join(repository, skill), { recursive: true, force: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repository, name)), { recursive: true });
    writeFileSync(join(repository, name), text);
  }
  const examples = readdirSync(join(repository, "examples"))
    .map((name) => join(repository, "examples", name))
    .filter((directory) => existsSync(join(directory, "addon.spec.json")));
  for (const directory of examples) {
    const { kept } = await generateFromSpec({ directory });
    for (const { item, message } of kept)
      console.log(
        `${relative(repository, directory)}: kept ${item}: ${message}`,
      );
  }
  console.log(
    `Wrote ${Object.keys(files).length} agent docs. Regenerated ${examples.length} examples.`,
  );
}
