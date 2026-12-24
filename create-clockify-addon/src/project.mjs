import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { cronLine } from "./cron.mjs";
import {
  answersTest,
  answerTests,
  zonesOf,
  e2e,
  projectionTest,
  recordedAnswers,
  routeTests,
  twinHelper,
} from "./e2e.mjs";
import { projectNode } from "./node-version.mjs";
import { envExample, envExampleText, operatorVariables } from "./outside.mjs";
import {
  answerRequests,
  header,
  routeSamples,
  sources,
} from "./typescript.mjs";
import { WRANGLER_COMPATIBILITY_DATE } from "./wrangler-date.mjs";

const sdk = "@apet97/clockify-addon-sdk";
const client = "@apet97/clockify115-sdk";
const kit = "@apet97/clockify115-testkit";
/** The packages of clockify-ts-sdk in every project. npm run release:preflight checks that npm has them. */
export const clockifyRanges = { [client]: "^0.15.0", [kit]: "^0.5.0" };
export const skillFiles = [
  ".claude/skills/build-clockify-addon/SKILL.md",
  ".agents/skills/build-clockify-addon/SKILL.md",
];
export const dependencyOptions = {
  sdkSpec: sdk,
  clientSpec: client,
  testkitSpec: kit,
  creatorSpec: pkg.name,
};
export const settingsFile = ".claude/settings.json";
/**
 * Ignore lines for the folders that a run writes into the project root and removes when it ends: the invariants
 * run of --workflow verify, and the copies of the project that --planted makes. A killed run leaves its folder.
 */
const temporaryFolders = ".workflow-invariants-*/\n.planted-*/\n";
/**
 * The Stop hooks of the generated Claude settings. The hook formats the files that the agent wrote, then checks
 * them. Exit code 2 sends the output back to the agent. Prettier lists every file unless it logs warnings only.
 */
const stopHooks = [
  {
    hooks: [
      {
        type: "command",
        command:
          "(npm run --silent format -- --log-level warn && npm run --silent verify:fast && npm run --silent lint) 1>&2 || exit 2",
      },
    ],
  },
];

/** The last line of the generator, of the type check and of the tests. Agents stopped after one of these. */
export const finish = "The add-on is done only when npm run verify passes.";

/**
 * The npm scripts that a command runs, with the scripts that those run, by name in the order reached.
 * `create-clockify-addon --verify` starts verify:steps itself (last-verify.mjs).
 */
export function reachedScripts(scripts, command, found = new Map()) {
  for (const [, name = "verify:steps"] of command.matchAll(
    /\bnpm (?:run )?(?:-\S+ )*([\w:-]+)|\bcreate-clockify-addon --verify\b/g,
  )) {
    if (found.has(name) || scripts[name] === undefined) continue;
    found.set(name, scripts[name]);
    reachedScripts(scripts, scripts[name], found);
  }
  return found;
}

/**
 * The names of the generated scripts that a project keeps as written: each script that `npm run verify` or the
 * Stop hook runs. `test` is not one of them, because a project can add flags to its test command.
 */
export function pinnedScripts(scripts) {
  const reached = reachedScripts(
    scripts,
    [
      "npm run verify",
      ...stopHooks[0].hooks.map(({ command }) => command),
    ].join("\n"),
  );
  return [...reached.keys()].filter((name) => name !== "test");
}

const codec = `import {createClockifyAesGcmTokenCodec, type ClockifyTokenCodec} from "${sdk}";
import {AddonDefinitionError} from "${sdk}/define";

export function tokenCodec(secret:unknown): ClockifyTokenCodec {
  const text = typeof secret === "string" ? secret.trim() : "";
  if (!/^[A-Za-z0-9+/]{43}=?$/.test(text))
    throw new AddonDefinitionError("Set ADDON_KEY to 32 random bytes in base64, for example from: openssl rand -base64 32");
  const bytes = Uint8Array.from(atob(text), char=>char.charCodeAt(0));
  let pending:Promise<ClockifyTokenCodec> | undefined;
  const load=()=>pending ??= crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["encrypt","decrypt"])
    .then(key=>createClockifyAesGcmTokenCodec(key));
  return {
    encode: async (...args)=>(await load()).encode(...args),
    decode: async (...args)=>(await load()).decode(...args),
  };
}`;

/**
 * The rule that needs the types, beside the recommended ones of typescript-eslint. `propose` lints the invariants with
 * the same. no-unnecessary-condition is left out: it rejects a guard on a field that the types call never null, and
 * they were wrong about some fields, in which Clockify sends null.
 */
export const lintRules = {
  "@typescript-eslint/switch-exhaustiveness-check": "error",
};

export const eslintConfig = `import tseslint from "typescript-eslint";
export default [
  ...tseslint.configs.recommended,
  {
    files:["**/*.ts"],
    languageOptions:{parserOptions:{projectService:true,tsconfigRootDir:import.meta.dirname}},
    rules:${JSON.stringify(lintRules)}
  }
];`;

export const tsconfig = {
  compilerOptions: {
    // What Node has from projectNode on. workerd has it too.
    target: "ES2025",
    module: "NodeNext",
    lib: ["ES2025", "DOM", "DOM.Iterable", "ESNext.Disposable"],
    types: ["node"],
    strict: true,
    // An index can miss: without this the type says that it never does.
    noUncheckedIndexedAccess: true,
    noEmit: true,
    skipLibCheck: true,
    resolveJsonModule: true,
  },
  include: ["src/**/*.ts", "tests/**/*.ts"],
};

function packageJson(
  { name, worker, postgres, once, store, invariants, answers },
  options,
) {
  const fields = {
    engines: { node: ">=" + projectNode },
    scripts: {
      dev: "node --import tsx --watch --test tests/addon.e2e.test.ts",
      start: worker
        ? "wrangler dev"
        : "node --env-file-if-exists=.env --import tsx src/index.ts",
      typecheck: "tsc --noEmit",
      // npm runs it after a type check that passed, and posttest after tests that passed. verify and verify:fast leave
      // both out with --ignore-scripts. The line has no quotes, as the hint of format:check.
      posttypecheck: `echo ${finish}`,
      "spec:check": "create-clockify-addon --check",
      doctor: "create-clockify-addon --doctor",
      ready: "create-clockify-addon --ready",
      studio: "create-clockify-addon --studio",
      regenerate: "create-clockify-addon --regenerate",
      lint: `eslint src tests${invariants ? " workflow" : ""} --max-warnings=0`,
      format: "prettier --write .",
      // The hint has no quotes, so that sh and cmd.exe print the same line.
      "format:check":
        "prettier --check . || (echo Run npm run format to fix the formatting. >&2 && exit 1)",
      planted: "create-clockify-addon --planted",
      test: "node --import tsx --test tests/*.test.ts",
      posttest: `echo ${finish}`,
      ...(answers && {
        // The hint has no quotes, as the one of format:check.
        answers: `node --import tsx --test --test-update-snapshots ${answersTest} && echo Read ${recordedAnswers}. Is each answer right for the request.`,
      }),
      "verify:fast": "npm run typecheck --ignore-scripts && npm run spec:check",
      // verify:fast lists an unwritten handler as pending, so that the Stop hook passes while the work goes on.
      // verify:steps runs the same checks and fails on it. verify runs the steps and keeps the result for --ready.
      verify: "create-clockify-addon --verify",
      "verify:steps":
        "npm run typecheck --ignore-scripts && npm run spec:check -- --strict && npm test --ignore-scripts && npm run lint && npm run format:check && npm run planted -- --within 60",
      ...(worker && { deploy: "create-clockify-addon --deploy" }),
    },
    dependencies: {
      [sdk]: options.sdkSpec ?? pkg.peerDependencies[sdk],
      [client]: options.clientSpec ?? clockifyRanges[client],
      ...(postgres && { pg: "^8.23.1" }),
      ...(once && { "@noble/hashes": "^2.5.1" }),
    },
    devDependencies: {
      [pkg.name]: options.creatorSpec ?? "^" + pkg.version,
      [kit]: options.testkitSpec ?? clockifyRanges[kit],
      "@types/node": "^24.0.0",
      eslint: "^10.8.1",
      prettier: pkg.dependencies.prettier,
      tsx: "^4.23.12",
      typescript: "^6.0.3",
      "typescript-eslint": "^8.67.0",
      ...(postgres && { "@types/pg": "^8.23.1" }),
      ...(worker && {
        wrangler: "^4.0.0",
        miniflare: "^5.20261210.0",
        esbuild: "^0.28.2",
        "@cloudflare/workers-types": "^5.20261217.1",
      }),
    },
  };
  return {
    name,
    private: true,
    type: "module",
    clockifyAddon: { runtime: worker ? "worker" : "node", store, name },
    ...fields,
  };
}

function instructions({ runtime, store }, routes, variables) {
  const database = {
    sqlite: ["DATABASE_PATH: the SQLite file."],
    postgres: ["DATABASE_URL: the PostgreSQL database of the service."],
  };
  const settings = [
    "PUBLIC_BASE_URL and CLOCKIFY_PARENT_ORIGIN: exact HTTPS origins.",
    "DEVELOPER_MODE=true: with the parent origin https://developer.clockify.me, and only with it.",
    ...(database[store] ?? []),
    ...(store === "memory"
      ? []
      : [
          "ADDON_KEY: 32 random bytes in base64. Keep it stable, in the host secret store.",
        ]),
    ...(variables
      ? [
          "The variables in .env.example, which the generator writes from the spec.",
        ]
      : []),
  ];
  const note = {
    memory: "Memory storage is for local use only.",
    postgres:
      "For tests, set a separate CLOCKIFY_TEST_POSTGRES_URL. Its user needs permission to create and drop schemas.",
    d1: "npm run deploy creates the D1 database and writes its ID to wrangler.toml. Keep the placeholder there until then.",
  }[store];
  return `# Clockify add-on

The add-on is done only when npm run verify passes, also when it already does what was asked. After each change, run npm run format, then npm run verify. It stops at the first check that fails: repair that one, and run both again. If it still fails when you stop, say so first.

Use the build-clockify-addon skill in .claude/skills/build-clockify-addon/SKILL.md (copy in .agents/skills). Its recipes are in node_modules/create-clockify-addon/skill/references.

## Change the add-on

1. Edit addon.spec.json.
2. Run npm run regenerate.
3. Write the new files in src/handlers. Keep shared code in src/lib.

An entry with "by": "open" in addon.spec.json is a question that nobody has answered, so the work is not done yet. Before you submit a version for review, run npm run ready, which lists these questions too.

Do not edit src/generated, manifest.json or the skill copies: the generator owns them. It also updates its other files, such as tests/twin.ts, until you edit them.
${routes ? "\nTest each page, view and action in tests/routes.test.ts, which the generator writes once the spec has one. Seed the emulated workspace with twin.user. Call the route with a signed token with twin.call. Check the reply and the workspace. npm test needs no Clockify account.\n" : ""}
## Run the add-on

This project runs on ${runtime} with the ${store} store. For npm start, set these in ${runtime === "node" ? ".env" : ".dev.vars"} or in the host environment:

${settings.map((setting) => `- ${setting}`).join("\n")}
${note ? `\n${note}\n` : ""}
Keep credentials and tokens out of logs and browser responses.
`;
}

export function project(plan, options) {
  const { manifest, slots, spec } = plan;
  const worker = spec.runtime === "worker";
  const d1 = spec.store === "d1";
  const memory = spec.store === "memory";
  const postgres = spec.store === "postgres";
  const once = slots.some((s) => s.descriptor.mode === "once");
  const name =
    spec.key
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "clockify-addon";
  const variables = operatorVariables(spec, plan.directory);
  // A project of the request workflow: its lint and its type check read the invariants too.
  const invariants = existsSync(join(plan.directory, "workflow/invariants.ts"));
  const start = worker ? "worker" : "serve";
  const pages = [
    ...(manifest.components ?? []),
    ...(typeof manifest.settings === "string"
      ? [{ path: manifest.settings, accessLevel: "ADMINS" }]
      : []),
  ];
  const routeTested = pages.length > 0 || routeSamples(slots).length > 0;
  // The test of a webhook or a job needs the same harness: tests/twin.ts starts the add-on and acts as a user.
  const harness =
    routeTested ||
    plan.kept.length > 0 ||
    slots.some(({ type }) => type === "Webhook" || type === "Job");
  const modules = [
    sdk + "/define",
    sdk + "/runtime/" + spec.runtime,
    sdk + "/clockify115",
    sdk + "/ui/component",
    ...(!memory ? [sdk + "/stores/" + spec.store, sdk + "/jobs"] : []),
    client + "/addon-scopes",
    client + "/webhook-events",
    client + "/webhook-codecs",
    kit + "/addon",
  ];
  return {
    "addon.spec.json": JSON.stringify({
      ...spec,
      $schema: "./node_modules/create-clockify-addon/addon.spec.schema.json",
    }),
    "manifest.json": JSON.stringify(manifest),
    "package.json": JSON.stringify(
      packageJson(
        {
          name,
          worker,
          postgres,
          once,
          store: spec.store,
          invariants,
          answers: harness,
        },
        options,
      ),
    ),
    "tsconfig.json": JSON.stringify({
      ...tsconfig,
      compilerOptions: {
        ...tsconfig.compilerOptions,
        ...(worker && { types: ["node", "@cloudflare/workers-types"] }),
      },
      include: [
        ...tsconfig.include,
        ...(invariants ? ["workflow/**/*.ts"] : []),
      ],
    }),
    "eslint.config.mjs": eslintConfig,
    ".gitignore": `node_modules/\n.env*\n.dev.vars*\n.wrangler*/\n*.sqlite*\n/coverage/\ndist/\nworkflow/verified.json\n${temporaryFolders}${variables.length ? `!${envExample}\n` : ""}`,
    ...(variables.length && {
      [envExample]: envExampleText(variables, worker),
    }),
    ".prettierignore": `package-lock.json\n${temporaryFolders}`,
    "AGENTS.md": instructions(spec, !worker && !postgres, variables.length > 0),
    "CLAUDE.md": "@AGENTS.md\n",
    "llms.txt": modules.join("\n") + "\n",
    ...Object.fromEntries(
      skillFiles.map((name) => [
        name,
        readFileSync(new URL("../skill/SKILL.md", import.meta.url), "utf8"),
      ]),
    ),
    [settingsFile]: JSON.stringify({ hooks: { Stop: stopHooks } }),
    ...(worker && {
      "wrangler.toml": `name = "${name}"
main = "src/index.ts"
compatibility_date = "${WRANGLER_COMPATIBILITY_DATE}"
${
  d1
    ? `
[[d1_databases]]
binding = "DB"
database_name = "${name}"
database_id = "00000000-0000-0000-0000-000000000000"

[triggers]
${cronLine(spec)}
`
    : ""
}
[observability]
enabled = true
`,
    }),
    "src/index.ts": `import {${start}} from "${sdk}/runtime/${spec.runtime}";
      import {addon} from "./generated/addon.js";
      ${d1 ? 'import {env} from "cloudflare:workers";' : ""}
      ${memory ? "" : 'import {tokenCodec} from "./generated/codec.js";'}
      ${worker ? "export default" : "await"} ${start}(addon${memory ? "" : `, {codec:()=>tokenCodec(${d1 ? 'Reflect.get(env,"ADDON_KEY")' : "process.env.ADDON_KEY"})}`});`,
    ...(!memory && { "src/generated/codec.ts": header + codec }),
    "tests/addon.e2e.test.ts": e2e(plan),
    ...(harness && { "tests/twin.ts": twinHelper(spec) }),
    ...(plan.kept.length > 0 && {
      "tests/projections.test.ts": projectionTest(spec),
    }),
    ...(routeTested && {
      "tests/routes.test.ts": routeTests(routeSamples(slots), pages),
    }),
    ...(harness && {
      [answersTest]: answerTests(
        answerRequests(slots, pages),
        plan.kept.length > 0 || slots.some(({ type }) => type === "Job"),
        zonesOf(spec),
      ),
    }),
    ...(plan.icon && { [plan.icon.file]: plan.icon.body }),
    ...sources(plan),
  };
}
