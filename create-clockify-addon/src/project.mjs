import pkg from "../package.json" with { type: "json" };
import { e2e } from "./e2e.mjs";
import { header, sources } from "./typescript.mjs";
import { WRANGLER_COMPATIBILITY_DATE } from "./wrangler-date.mjs";

const sdk = "@apet97/clockify-addon-sdk";
const client = "@apet97/clockify115-sdk";
const kit = "@apet97/clockify115-testkit";
export const dependencyOptions = {
  sdkSpec: sdk,
  clientSpec: client,
  testkitSpec: kit,
  creatorSpec: pkg.name,
};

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

const tsconfig = {
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    lib: ["ES2022", "DOM", "DOM.Iterable", "ESNext.Disposable"],
    types: ["node"],
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    resolveJsonModule: true,
  },
  include: ["src/**/*.ts", "tests/**/*.ts"],
};

function packageJson({ name, worker, postgres, once, store }, options) {
  const fields = {
    ...(!worker && { engines: { node: ">=24.15.0" } }),
    scripts: {
      dev: "tsx --watch --test tests/addon.e2e.test.ts",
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
      "format:check": "prettier --check .",
      test: "tsx --test tests/*.test.ts",
      "verify:fast": "npm run typecheck && npm run spec:check",
      verify:
        "npm run verify:fast && npm run lint && npm run format:check && npm test",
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

function instructions({ runtime, store }) {
  const config = {
    memory: "Memory storage is for local use only.",
    sqlite: "Set DATABASE_PATH to the SQLite file.",
    postgres:
      "Set DATABASE_URL for the service. Use a separate CLOCKIFY_TEST_POSTGRES_URL for tests. The test user needs permission to create and drop schemas.",
    d1: "Replace the D1 database ID in wrangler.toml and bind the database as DB.",
  };
  return `# Clockify add-on

Edit addon.spec.json. Run npm run regenerate. Implement the new files in src/handlers. Run npm run doctor and review each unused file. Keep shared code in src/lib. Keep user code out of src/generated and manifest.json. The generator owns both.

Pages return HTML. Spread page(id) from src/generated/pages.js into defineComponent for the title, the default style and one button per page action. A button shows a readable result. To show your own text, return { message } from the action handler. An action with start runs generated code and has no handler file. Set icon to serve an SVG from the add-on at iconPath, by default /icon.svg. Without icon, serve iconPath files from your host.

A job with every starts once per hour or day for each active installation${runtime === "worker" ? " from the cron trigger in wrangler.toml" : ""}.

Run npm install if package.json changed, then npm run verify. Use npm run dev to repeat the signed offline test on changes. Use npm run studio to preview pages and send lifecycle events, webhooks and jobs to the add-on at a local URL, with its state, logs and readiness checks; it restarts on each change. No Clockify account is needed. For a new operation, add it to the handler's uses list. Omit scopes to derive the exact list. Use reconcile for entity changes. The once mode treats identical payloads as one business event.

For npm start set PUBLIC_BASE_URL and CLOCKIFY_PARENT_ORIGIN in ${runtime === "node" ? ".env" : ".dev.vars"} or the host environment. Use exact HTTPS origins. Add DEVELOPER_MODE=true for the parent origin https://developer.clockify.me. ${config[store]} ${store === "memory" ? "" : "Keep ADDON_KEY stable in the host secret store. Use 32 random bytes encoded as base64."}

Keep credentials and tokens out of logs and browser responses. DELETED runs after the SDK removes the installation. This hook cannot call Clockify.

Before you submit a version for review, run npm run ready. It runs the add-on in the emulator and checks the Marketplace rules that local code can show. Fix each fail line.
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
  const start = worker ? "worker" : "serve";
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
  const agent = {
    hooks: {
      Stop: [
        {
          hooks: [
            {
              type: "command",
              command: "npm run --silent verify:fast 1>&2 || exit 2",
            },
          ],
        },
      ],
    },
  };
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
    ".gitignore":
      "node_modules/\n.env*\n.dev.vars*\n.wrangler*/\n*.sqlite*\ncoverage/\ndist/\n",
    ".prettierignore": "package-lock.json\n",
    "AGENTS.md": instructions(spec),
    "CLAUDE.md": "@AGENTS.md\n",
    "llms.txt": modules.join("\n") + "\n",
    ".claude/skills/verify-addon/SKILL.md": `---
name: verify-addon
description: Verify the Clockify add-on after a spec or handler change.
---

After a spec change, run npm run regenerate and implement the new files in src/handlers. Run npm run doctor and review each unused file against addon.spec.json. Run npm install if package.json changed. Run npm run verify from the project root. Check the signed lifecycle, page, action and webhook results. Before a release, run npm run ready and fix each fail line.
`,
    ".claude/settings.json": JSON.stringify(agent),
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
crons = ["*/5 * * * *"]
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
    ...(plan.icon && { [plan.icon.file]: plan.icon.body }),
    ...sources(plan),
  };
}
