import { readFileSync } from "node:fs";
import pkg from "../package.json" with { type: "json" };
import { cronLine } from "./cron.mjs";
import { e2e, routeTests, twinHelper } from "./e2e.mjs";
import { projectNode } from "./node-version.mjs";
import { envExample, envExampleText, operatorVariables } from "./outside.mjs";
import { header, routeSamples, sources } from "./typescript.mjs";
import { WRANGLER_COMPATIBILITY_DATE } from "./wrangler-date.mjs";

const sdk = "@apet97/clockify-addon-sdk";
const client = "@apet97/clockify115-sdk";
const kit = "@apet97/clockify115-testkit";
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
 * run of --workflow verify, and the copies of src that a planted-bug test makes. A killed run leaves its folder.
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

/** The npm scripts that a command runs, with the scripts that those run, by name in the order reached. */
export function reachedScripts(scripts, command, found = new Map()) {
  for (const [, name] of command.matchAll(
    /\bnpm (?:run )?(?:-\S+ )*([\w:-]+)/g,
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

export function tokenCodec(secret:unknown): ClockifyTokenCodec {
  if (typeof secret !== "string" || !secret) throw new Error("Set ADDON_KEY to a base64-encoded 32-byte secret.");
  const bytes = Uint8Array.from(atob(secret), char=>char.charCodeAt(0));
  if(bytes.length !== 32) throw new Error("ADDON_KEY must decode to 32 bytes.");
  let pending:Promise<ClockifyTokenCodec> | undefined;
  const load=()=>pending ??= crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["encrypt","decrypt"])
    .then(key=>createClockifyAesGcmTokenCodec(key));
  return {
    encode: async (...args)=>(await load()).encode(...args),
    decode: async (...args)=>(await load()).decode(...args),
  };
}`;

const lint = `import tseslint from "typescript-eslint";
export default [
  ...tseslint.configs.recommended,
  {
    files:["**/*.ts"],
    languageOptions:{parserOptions:{projectService:true,tsconfigRootDir:import.meta.dirname}},
    rules:{
      "@typescript-eslint/switch-exhaustiveness-check":"error",
      "@typescript-eslint/no-unnecessary-condition":"error"
    }
  }
];`;

export const tsconfig = {
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    lib: ["ES2022", "DOM", "DOM.Iterable", "ESNext.Disposable"],
    types: ["node"],
    strict: true,
    // An index can miss: without this the type says that it never does, and the lint rule rejects the guard.
    noUncheckedIndexedAccess: true,
    noEmit: true,
    skipLibCheck: true,
    resolveJsonModule: true,
  },
  include: ["src/**/*.ts", "tests/**/*.ts"],
};

function packageJson({ name, worker, postgres, once, store }, options) {
  const fields = {
    engines: { node: ">=" + projectNode },
    scripts: {
      dev: "node --import tsx --watch --test tests/addon.e2e.test.ts",
      start: worker
        ? "wrangler dev"
        : "node --env-file-if-exists=.env --import tsx src/index.ts",
      typecheck: "tsc --noEmit",
      "spec:check": "create-clockify-addon --check",
      doctor: "create-clockify-addon --doctor",
      ready: "create-clockify-addon --ready",
      studio: "create-clockify-addon --studio",
      regenerate: "create-clockify-addon --regenerate",
      lint: "eslint src tests --max-warnings=0",
      format: "prettier --write .",
      // The hint has no quotes, so that sh and cmd.exe print the same line.
      "format:check":
        "prettier --check . || (echo Run npm run format to fix the formatting. >&2 && exit 1)",
      test: "node --import tsx --test tests/*.test.ts",
      "verify:fast": "npm run typecheck && npm run spec:check",
      // verify:fast lists an unwritten handler as pending, so that the Stop hook passes while the work goes on.
      // verify runs the same checks and fails on it.
      verify:
        "npm run typecheck && npm run spec:check -- --strict && npm test && npm run lint && npm run format:check",
      ...(worker && { deploy: "create-clockify-addon --deploy" }),
    },
    dependencies: {
      [sdk]: options.sdkSpec ?? pkg.peerDependencies[sdk],
      [client]: options.clientSpec ?? "^0.15.0",
      ...(postgres && { pg: "^8.23.1" }),
      ...(once && { "@noble/hashes": "^2.0.1" }),
    },
    devDependencies: {
      [pkg.name]: options.creatorSpec ?? "^" + pkg.version,
      [kit]: options.testkitSpec ?? "^0.5.0",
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
        "@cloudflare/workers-types": "^5.20261210.1",
      }),
    },
  };
  const generated = Object.fromEntries(
    Object.entries(fields).map(([field, values]) => [
      field,
      Object.keys(values),
    ]),
  );
  return {
    name,
    private: true,
    type: "module",
    clockifyAddon: {
      runtime: worker ? "worker" : "node",
      store,
      once,
      name,
      generated,
    },
    ...fields,
  };
}

// AGENTS.md depends on the target only, never on the routes, so switching targets can tell an edited copy from a generated one.
function instructions({ runtime, store }, routes, variables) {
  const config = {
    memory: "Memory storage is for local use only.",
    sqlite: "Set DATABASE_PATH to the SQLite file.",
    postgres:
      "Set DATABASE_URL for the service. Use a separate CLOCKIFY_TEST_POSTGRES_URL for tests. The test user needs permission to create and drop schemas.",
    d1: "Replace the D1 database ID in wrangler.toml and bind the database as DB.",
  };
  return `# Clockify add-on

Use the build-clockify-addon skill in .claude/skills/build-clockify-addon/SKILL.md, also in .agents/skills. It covers the spec, the handlers, offline tests, readiness and deployment. Its recipes are in node_modules/create-clockify-addon/skill/references.

Edit addon.spec.json, run npm run regenerate and write the new files in src/handlers. Keep shared code in src/lib. The generator owns src/generated, manifest.json and the skill copies. After each change, run npm run format, then npm run verify. The work is done only when npm run verify passes. Before you submit a version for review, run npm run ready.
${routes ? "\nTest each view and action in tests/routes.test.ts, which the generator writes once the spec has one: seed the emulated workspace with twin.user, call the route with a signed token with twin.call and check the reply and the workspace. npm test runs it with no Clockify account.\n" : ""}
This project runs on ${runtime} with the ${store} store. For npm start set PUBLIC_BASE_URL and CLOCKIFY_PARENT_ORIGIN in ${runtime === "node" ? ".env" : ".dev.vars"} or the host environment. Use exact HTTPS origins. Add DEVELOPER_MODE=true for the parent origin https://developer.clockify.me. ${config[store]} ${store === "memory" ? "" : "Keep ADDON_KEY stable in the host secret store. Use 32 random bytes encoded as base64."}${variables ? " The add-on also needs the variables in .env.example, which the generator writes from outside in the spec." : ""}

Keep credentials and tokens out of logs and browser responses.
`;
}

export function project(plan, options, previous) {
  const { manifest, slots } = plan;
  const spec = previous
    ? { ...plan.spec, runtime: previous.runtime, store: previous.store }
    : plan.spec;
  const worker = spec.runtime === "worker";
  const d1 = spec.store === "d1";
  const memory = spec.store === "memory";
  const postgres = spec.store === "postgres";
  const once =
    previous?.once ?? slots.some((s) => s.descriptor.mode === "once");
  const name =
    previous?.name ??
    (spec.key
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") ||
      "clockify-addon");
  const variables = operatorVariables(spec.outside, plan.directory);
  const start = worker ? "worker" : "serve";
  const routeTested = routeSamples(slots).length > 0;
  // A webhook test needs the same harness as a route test: tests/twin.ts starts the add-on and acts as a user.
  const harness = routeTested || slots.some((s) => s.type === "Webhook");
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
      packageJson({ name, worker, postgres, once, store: spec.store }, options),
    ),
    "tsconfig.json": JSON.stringify(
      worker
        ? {
            ...tsconfig,
            compilerOptions: {
              ...tsconfig.compilerOptions,
              types: ["node", "@cloudflare/workers-types"],
            },
          }
        : tsconfig,
    ),
    "eslint.config.mjs": lint,
    ".gitignore": `node_modules/\n.env*\n.dev.vars*\n.wrangler*/\n*.sqlite*\ncoverage/\ndist/\nworkflow/verified.json\n${temporaryFolders}${variables.length ? `!${envExample}\n` : ""}`,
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
${cronLine}
`
    : ""
}`,
    }),
    "src/index.ts": `import {${start}} from "${sdk}/runtime/${spec.runtime}";
      import {addon} from "./generated/addon.js";
      ${d1 ? 'import {env} from "cloudflare:workers";' : ""}
      ${memory ? "" : 'import {tokenCodec} from "./generated/codec.js";'}
      ${worker ? "export default" : "await"} ${start}(addon${memory ? "" : `, {codec:tokenCodec(${d1 ? 'Reflect.get(env,"ADDON_KEY")' : "process.env.ADDON_KEY"})}`});`,
    ...(!memory && { "src/generated/codec.ts": header + codec }),
    "tests/addon.e2e.test.ts": e2e(spec),
    ...(harness && { "tests/twin.ts": twinHelper(spec) }),
    ...(routeTested && {
      "tests/routes.test.ts": routeTests(routeSamples(slots)),
    }),
    ...(plan.icon && { [plan.icon.file]: plan.icon.body }),
    ...sources(plan),
  };
}
