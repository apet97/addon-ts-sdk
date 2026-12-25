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
import { recordSpecs } from "./agent-recipes.mjs";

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
  first: {
    views: { tags: { path: "/api/tags", uses: ["tags.list"] } },
    actions: {
      addTag: {
        path: "/api/tags",
        accessLevel: "ADMINS",
        body: { name: "string" },
        uses: ["tags.create"],
        calledBy: "A script of the team.",
      },
    },
  },
  daily: { jobs: { digest: { every: "day", uses: ["users.list"] } } },
  monthly: {
    jobs: {
      report: {
        every: "hour",
        uses: ["timeEntries.listForUser", "users.list"],
      },
    },
  },
  exact: {
    actions: {
      plan: {
        body: { id: "string", at: "string" },
        calledBy: "A script of the team.",
      },
    },
    jobs: { watch: { every: "5 minutes" }, act: {} },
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
    settings: {
      kind: "hosted",
      uses: ["workspaces.get", "users.list"],
      actions: { backfill: { start: "backfill" } },
    },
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
        uses: [
          "workspaces.get",
          "users.list",
          "timeEntries.listForUser",
          "timeEntries.get",
        ],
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

/** The sources of the skill: `skill.md`, `pages/`, and `handlers/<project>/` with the written handlers. */
const recipes = join(repository, "scripts/recipes");
/** The written handlers of each recipe project. Each replaces the generated stub, so the recipe shows it and it is type-checked. */
const written = Object.fromEntries(
  readdirSync(join(recipes, "handlers")).map((name) => [
    name,
    Object.fromEntries(
      readdirSync(join(recipes, "handlers", name)).map((file) => [
        `src/handlers/${file}`,
        readFileSync(join(recipes, "handlers", name, file), "utf8"),
      ]),
    ),
  ]),
);
/** The lines between `// #region <name>` and `// #endregion` of a written handler, for a page that shows a part. */
function region(text, name) {
  const [, indent, lines] =
    new RegExp(`^( *)// #region ${name}\\n(.*?)\\n *// #endregion`, "ms").exec(
      text,
    ) ?? fail(`No written handler has the region ${name}.`);
  return lines.replaceAll(new RegExp(`^${indent}`, "gm"), "");
}

/** What each script of a project does. An empty text is for a name that says it all. */
const commands = {
  dev: "",
  start: "Start the add-on. It needs the variables in `deploy.md`.",
  typecheck: "",
  "spec:check": "Check that the spec, handlers and generated files agree.",
  doctor: "Check the spec and list missing or unused handler files.",
  ready: "",
  studio:
    "Serve the add-on and the emulator at a local URL, with state, logs and checks.",
  regenerate:
    "Rebuild the generated files and add missing handlers. A `kept` line names a file that you edited and that the generator now writes differently.",
  lint: "",
  format: "",
  "format:check": "",
  test: "",
  "verify:fast":
    "Type-check and check the generated files. It lists an unwritten handler as `pending`. The Claude Stop hook runs `format`, this and `lint`.",
  verify:
    "Run all checks and tests. Its last step is `planted`, for at most 60 s.",
  planted: "",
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
  ADDON_KEY_NEW:
    "The next `ADDON_KEY`, only while you change the key: the start saves all stored tokens and secrets with it.",
  PORT: "The listen port. The default is 8080. `0` takes a free port.",
  LISTEN_HOST:
    "The address to listen on. The default is `127.0.0.1`. Set `0.0.0.0` in a container, or behind a proxy on another machine.",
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
  ["Action", Object.values(schema.definitions.actions.patternProperties)[0]],
  ["View", Object.values(schema.definitions.views.patternProperties)[0]],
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
  "Action",
  "View",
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
  actions: "Action",
  views: "View",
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

/** The patterns of an ID that the first lines of `spec.md` describe. The name of an input can also start with `_`. */
const plainIds = [
  "^[A-Za-z][A-Za-z0-9_-]{0,63}$",
  "^[A-Za-z_][A-Za-z0-9_-]{0,63}$",
];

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
  if (node.patternProperties) {
    const [[pattern, value]] = Object.entries(node.patternProperties);
    const id = plainIds.includes(pattern) ? "ID" : `ID (${code(pattern)})`;
    return `map of ${node.propertyNames ? "event" : id} to ${typeOf(value, page)}`;
  }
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

\`addon.spec.json\` has these fields. The schema \`node_modules/create-clockify-addon/addon.spec.schema.json\` holds the same text for editor completion. IDs start with a letter and have up to 64 letters, digits, \`_\` or \`-\`, unless the field shows another pattern.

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

/** What `ctx` has in one kind of handler. */
const contextRows = (types, name) =>
  types
    .members(define, name)
    .map((row) =>
      row.doc ? row : fail(`Describe ${name} ${row.name} with JSDoc.`),
    );

/** The page about `ctx`: each member once, with the handlers that have it. `context(type)` gives the members of a type. */
function contextReference(types) {
  const rows = [];
  for (const [type, handler] of Object.entries(contexts))
    for (const { name, doc } of contextRows(types, type)) {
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
  return `From the required-fields-audit example, \`${file}\`. What it imports from \`../lib/entries.js\` is in \`${example}src/lib/entries.ts\` of the SDK repository.\n\n${block("ts", readFileSync(join(repository, example, file), "utf8"))}`;
}

function recipe(title, lines) {
  return `# ${title}\n\n${lines.filter(Boolean).join("\n\n")}\n`;
}

/** The types of which a page lists the fields, with the words before the fields that have no description. */
const fieldsOf = {
  AddonEmulator: [testkit + "index.d.mts", "It has"],
  AddonLinks: [links, "`ctx.links` has"],
  DeliveryMessage: [deliver, ""],
  OutsideService: [outsideTypes, ""],
  TypedOutsideService: [outsideTypes, ""],
};
/** The exports that a page names, so that a new name fails here. */
const exportedBy = {
  AddonStorageError: storageErrors,
  createRotatingClockifyTokenCodec: installations,
  logAddonError: observability,
};

/** What the texts in `scripts/recipes` take from the code: the value of each `{{name}}`, or its function for `{{name argument}}`. */
function placeholders(types, scripts, projects) {
  /** The names of what `ctx` has in a handler. The descriptions stand once, in context.md. */
  const has = (name) =>
    `\`ctx\` has ${list(contextRows(types, name).map((row) => row.name))}. \`context.md\` says what each of them is.`;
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
  const handler = (name, slot, part) => {
    const text =
      projects[name][`src/handlers/${slot}.ts`] ??
      fail(`The generator wrote no handler for ${slot}.`);
    return block("ts", part ? region(text, part) : text);
  };
  const copy = planOf(specs.projection);
  const cron =
    projects.worker["wrangler.toml"].match(/crons = .*/)?.[0] ??
    fail("No cron in wrangler.toml.");
  for (const name of new Set([
    ...Object.keys(scripts),
    ...Object.keys(commands),
  ]))
    if (!scripts[name] || commands[name] === undefined)
      fail(
        `Describe npm run ${name} in scripts/agent-docs.mjs, or remove it there.`,
      );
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
  const faults = types.kinds(testkit + "emulator.d.mts", "EmulatorFault");
  const unaimed = types.kindsWithout(
    testkit + "emulator.d.mts",
    "EmulatorFault",
    "operation",
  );
  return {
    commands: Object.keys(scripts)
      .filter((name) => commands[name])
      .map((name) => `- \`npm run ${name}\`: ${commands[name]}`)
      .join("\n"),
    cron,
    defaultRecords: defaults
      .filter((name) => name.includes("workspace"))
      .join(", and "),
    defaultSteps: defaults
      .filter((name) => !name.includes("workspace"))
      .join("; "),
    example: (handler) => exampleFile(`src/handlers/${handler}.ts`),
    faults: list(faults),
    fields: (name) => {
      const [file, intro] = fieldsOf[name];
      return members(types.members(file, name), intro);
    },
    handler,
    has,
    invariants: invariantExample(),
    json: (name) => block("json", JSON.stringify(specs[name], null, 2)),
    // The whole file. Prettier keeps an object on one line when it fits there.
    specFile: (name) =>
      block("json", JSON.stringify({ ...base, ...specs[name] })),
    linkDays: days(expiry.value),
    longestLinkDays: days(longest.value),
    margin,
    minutes,
    name: (name) => types.name(exportedBy[name], name),
    projectionCalls: list(copy.kept[0].uses),
    projectionEvents: list(copy.deliveries.map(({ event }) => event)),
    receiptDays: kept,
    recipes: recipesPath,
    schedule: schedule.doc,
    shapes: shapeRows
      .map(({ name, take, leave }) => `- \`${name}\`: ${take} ${leave}`)
      .join("\n"),
    start: scripts.start,
    step,
    unaimedFaults: list(unaimed),
    usualDecisions,
    variables: [
      "| Variable | Runtime | Meaning |",
      "| --- | --- | --- |",
      ...Object.entries(variables).map(
        ([name, meaning]) =>
          `| ${code(name)} | ${read[name].join(", ")} | ${meaning} |`,
      ),
      "| `ADDON_KEY` | Node, Worker | 32 random bytes in base64. It encrypts the stored tokens of SQL stores. Keep it stable, in a secret store. |",
      "| `OUTSIDE_LOCAL_ORIGIN` | Node, Worker | A loopback origin that gets every call to an outside service. Tests and local runs only. |",
    ].join("\n"),
  };
}

/** The skill and its pages: the texts in `scripts/recipes` with their placeholders filled in, and the pages made from types. */
function skillPages(types, scripts, projects) {
  const values = placeholders(types, scripts, projects);
  const page = (file) =>
    readFileSync(join(recipes, file), "utf8").replaceAll(
      /\{\{(.*?)\}\}/g,
      (_, words) => {
        const [name, ...args] = words.split(" ");
        const value =
          values[name] ?? fail(`${file} has the unknown {{${words}}}.`);
        return typeof value === "function" ? value(...args) : String(value);
      },
    );
  return {
    "SKILL.md": page("skill.md"),
    ...Object.fromEntries(
      Object.entries({
        ...specReference(),
        "context.md": contextReference(types),
        ...Object.fromEntries(
          readdirSync(join(recipes, "pages")).map((name) => [
            name,
            page(`pages/${name}`),
          ]),
        ),
      }).map(([name, text]) => [`references/${name}`, text]),
    ),
  };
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
  // The steps of `npm run verify`. Nobody runs them alone.
  delete scripts["verify:steps"];
  delete scripts.posttest;
  const files = {
    ...Object.fromEntries(
      Object.entries(skillPages(types, scripts, projects)).map(
        ([name, text]) => [`${skill}/${name}`, text],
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
