import { lstat, mkdir, open, readdir, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { placeholderKey } from "./ready.mjs";
import { WRANGLER_COMPATIBILITY_DATE } from "./wrangler-date.mjs";

export { AddonSpecError } from "./schema.mjs";
export {
  generateFromSpec,
  checkGeneratedAddon,
  doctorAddonSpec,
} from "./spec.mjs";
export { checkAddonReadiness, readinessGuidance } from "./ready.mjs";
export { checkAddonScopes } from "./scopes.mjs";
export { decisionPoints } from "./decisions.mjs";
export { startAddonStudio } from "./studio.mjs";
export {
  startLocalHost,
  openHostSession,
  hideSecrets,
  runLocalHost,
  HOST_TRIGGERS,
} from "./host.mjs";
export { findChrome } from "./browser.mjs";
export { startAddonTunnel } from "./tunnel.mjs";
export { deployAddon } from "./deploy.mjs";
export {
  approveAddon,
  auditAddon,
  buildPreview,
  generateApprovedAddon,
  proposeAddon,
  runWorkflow,
  startAddonRequest,
  verifyAddon,
  workflowFiles,
  workflowSteps,
} from "./workflow.mjs";

const builders = new Map([
  ["1.5", "v1_5Builder"],
  ["1.5.1", "v1_5_1Builder"],
  ["1.6", "v1_6Builder"],
]);

function packageName(directory) {
  const cleaned = basename(directory)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+/, "");
  return cleaned.slice(0, 63).replace(/[-_]+$/g, "") || "clockify-addon";
}

function assertScaffoldOptions(options) {
  if (!options || typeof options !== "object")
    throw new TypeError("options must be an object.");
  if (typeof options.directory !== "string" || !options.directory.trim()) {
    throw new TypeError("directory must be a non-empty string.");
  }
  if (
    options.sdkSpec !== undefined &&
    (typeof options.sdkSpec !== "string" || !options.sdkSpec.trim())
  ) {
    throw new TypeError("sdkSpec must be a non-empty string when provided.");
  }
  if (!["node", "worker"].includes(options.runtime))
    throw new Error("runtime must be node or worker");
  if (!["all", "minimal"].includes(options.features))
    throw new Error("features must be all or minimal");
  if (
    options.schemaVersion !== undefined &&
    !builders.has(options.schemaVersion)
  ) {
    throw new Error("schemaVersion must be 1.5, 1.5.1 or 1.6");
  }
  if (
    options.plan !== undefined &&
    !["FREE", "BASIC", "STANDARD", "PRO", "ENTERPRISE"].includes(options.plan)
  ) {
    throw new Error("plan must be FREE, BASIC, STANDARD, PRO or ENTERPRISE");
  }
  for (const [field, minimum] of [
    ["key", 2],
    ["name", 1],
  ]) {
    const value = options[field];
    if (
      value !== undefined &&
      (typeof value !== "string" ||
        !value.trim() ||
        [...value].length < minimum ||
        [...value].length > 50)
    ) {
      throw new Error(
        `${field} must be a non-blank string of ${minimum} to 50 characters`,
      );
    }
  }
}

function lifecycleSource(builder) {
  return `
  const ephemeral = environment.ALLOW_EPHEMERAL_STORAGE === "true";
  const installationStore = dependencies.installationStore ??
    (ephemeral ? new InMemoryClockifyInstallationStore() : undefined);
  const idempotencyStore = dependencies.idempotencyStore ??
    (ephemeral ? new InMemoryClockifyIdempotencyLeaseStore(Date.now, {
      completedTtlMs: 7 * 24 * 60 * 60 * 1000,
      maxCompletedEntries: 10_000,
    }) : undefined);
  addon.registerLifecycleEvent(
    ClockifyLifecycleEvent.${builder}().path("/lifecycle/installed").onInstalled().build(),
    withClockifyInstalledLifecycleRequest(parser, async (_request, payload, claims) => {
      if (!installationStore) return { status: 503 };
      await installationStore.save({
        ...payload,
        backendUrl: claims.backendUrl,
        installedAt: Date.now(),
      });
      return { status: 204 };
    }),
  );
  addon.registerLifecycleEvent(
    ClockifyLifecycleEvent.${builder}().path("/lifecycle/deleted").onDeleted().build(),
    withClockifyDeletedLifecycleRequest(parser, async (_request, payload, claims) => {
      if (!installationStore) return { status: 503 };
      const { workspaceId, addonId } = payload;
      await installationStore.delete({ workspaceId, addonId });
      await dependencies.onDeleted?.(payload, claims);
      return { status: 204 };
    }),
  );
  // Clockify reports a finished entry with NEW_TIME_ENTRY, and the entry of a stopped timer only with TIMER_STOPPED.
  for (const webhook of [
    ClockifyWebhook.${builder}().onNewTimeEntry().path("/webhooks/time-entry").build(),
    ClockifyWebhook.${builder}().onTimerStopped().path("/webhooks/timer-stopped").build(),
  ]) addon.registerVerifiedWebhook(
    webhook,
    {
      parser,
      getExpectedWebhookAuthToken: installationStore
        ? createClockifyInstallationWebhookTokenLookup(installationStore, webhook.path, { baseUrl: origin })
        : () => undefined,
    },
    async (request, claims, { eventType }) => {
      if (!idempotencyStore?.claimState || (!dependencies.onWebhook && !ephemeral)) return { status: 503 };
      const body = request.body;
      const id = (body as { readonly id?: unknown } | null)?.id;
      if (typeof id !== "string" || !id.trim()) return { status: 400 };
      const key = JSON.stringify([claims.workspaceId, claims.addonId, eventType, id]);
      const leaseMs = 30_000;
      const work = async () => (await dependencies.onWebhook?.(body, claims)) ?? { status: 204 };
      if (eventType === "TIMER_STOPPED") {
        // A stopped timer can run again and stop with a body that was sent before, so every delivery reaches onWebhook.
        // The lease only keeps two deliveries for one entry from running at the same time.
        const owner = crypto.randomUUID();
        if ((await idempotencyStore.claimState(key, owner, leaseMs)) !== "acquired") return { status: 503 };
        try {
          return await work();
        } finally {
          await idempotencyStore.release(key, owner);
        }
      }
      // An entry is created once, so a second NEW_TIME_ENTRY for it is a repeated delivery.
      const result = await runClockifyIdempotentWebhook(
        idempotencyStore,
        { key, leaseMs, distinguishInProgress: true },
        work,
      );
      if (result.status === "completed") return result.value;
      return { status: result.duplicateReason === "completed" ? 204 : 503 };
    },
  );`;
}

function commonSource({ features, schemaVersion, key, name, plan }) {
  const builder = builders.get(schemaVersion);
  const all = features === "all";
  const featureImports = all
    ? `
  ClockifyLifecycleEvent,
  ClockifyWebhook,
  InMemoryClockifyInstallationStore,
  InMemoryClockifyIdempotencyLeaseStore,
  createClockifyInstallationWebhookTokenLookup,
  runClockifyIdempotentWebhook,
  withClockifyInstalledLifecycleRequest,
  withClockifyDeletedLifecycleRequest,
  type AddonResponse,
  type ClockifyAddonClaims,
  type ClockifyDeletedLifecyclePayload,
  type ClockifyInstallationStore,
  type ClockifyIdempotencyLeaseStore,`
    : "";
  const featureDependencies = all
    ? `
  readonly installationStore?: ClockifyInstallationStore;
  readonly idempotencyStore?: Required<ClockifyIdempotencyLeaseStore>;
  readonly onWebhook?: (
    payload: unknown,
    claims: ClockifyAddonClaims,
  ) => void | AddonResponse | Promise<void | AddonResponse>;
  readonly onDeleted?: (payload: ClockifyDeletedLifecyclePayload, claims: ClockifyAddonClaims) => void | Promise<void>;`
    : "";
  const health = `
  addon.registerHealthEndpoint("/healthz", async () => {
    if (!parentOrigin${all ? " || !installationStore || !idempotencyStore?.claimState || (!dependencies.onWebhook && !ephemeral)" : ""}) return false;
    return dependencies.readinessCheck ? dependencies.readinessCheck() : true;
  });`;
  return `import {
  ClockifyAddon,
  ClockifyComponent,
  ClockifyManifest,
  createClockifyComponentHtmlResponse,
  createClockifySignatureParser,
  escapeClockifyHtmlText,
  finalizeClockifyAddon,
  resolveClockifyPublicOrigin,
  withClockifyVerifiedComponentRequest,
  type ClockifySignatureParser,${featureImports}
} from "@apet97/clockify-addon-sdk";

export interface AddonEnvironment {
  readonly PUBLIC_BASE_URL?: string;
  readonly CLOCKIFY_PARENT_ORIGIN?: string;
  readonly ALLOW_LOCAL_REQUEST_ORIGIN?: string;
  readonly ALLOW_EPHEMERAL_STORAGE?: string;
}

export interface AddonDependencies {
  readonly signatureParser?: ClockifySignatureParser;
  readonly readinessCheck?: () => boolean | Promise<boolean>;${featureDependencies}
}

export function createAddon(
  environment: AddonEnvironment,
  dependenciesOrUrl: AddonDependencies | string = {},
  requestUrl?: string,
) {
  const dependencies = typeof dependenciesOrUrl === "string" ? {} : dependenciesOrUrl;
  const parentOrigin = environment.CLOCKIFY_PARENT_ORIGIN;
  const origin = resolveClockifyPublicOrigin({
    publicBaseUrl: environment.PUBLIC_BASE_URL,
    requestUrl: typeof dependenciesOrUrl === "string" ? dependenciesOrUrl : requestUrl,
    allowLocalRequestOrigin: environment.ALLOW_LOCAL_REQUEST_ORIGIN === "true",
  });
  const manifest = ClockifyManifest.${builder}()
    .key(${JSON.stringify(key)})
    .name(${JSON.stringify(name)})
    .baseUrl(origin)
    .minimalSubscriptionPlan(${JSON.stringify(plan)})
    .build();
  const addon = new ClockifyAddon(manifest);
  const parser = dependencies.signatureParser ?? createClockifySignatureParser(manifest.key);
  addon.registerComponent(
    ClockifyComponent.${builder}().sidebar().allowEveryone().path("/component").label(manifest.name).build(),
    withClockifyVerifiedComponentRequest(parser, (_request, claims) => {
      if (!parentOrigin) return { status: 503, body: "CLOCKIFY_PARENT_ORIGIN is not configured." };
      const theme = claims.theme?.toLowerCase() === "dark" ? "dark" : "light";
      const language = claims.language?.toLowerCase() ?? "en";
      const lang = ["en", "de", "es", "fr", "pt", "ja"].includes(language) ? language : "en";
      return createClockifyComponentHtmlResponse(
        \`<!doctype html><html lang="\${escapeClockifyHtmlText(lang)}" data-theme="\${escapeClockifyHtmlText(theme)}"><body><main>Clockify add-on ready.</main></body></html>\`,
        { parentOrigin },
      );
    }),
  );${all ? lifecycleSource(builder) : ""}${health}
  finalizeClockifyAddon(addon);
  return addon;
}
`;
}

function nodeSource() {
  return `import { pathToFileURL } from "node:url";
import { createNodeHttpAddonServer } from "@apet97/clockify-addon-sdk/adapters/node";
import { createAddon, type AddonDependencies, type AddonEnvironment } from "./addon.js";

export interface NodeAddonEnvironment extends AddonEnvironment {
  readonly PORT?: string;
}

function parsePort(value: string | undefined): number {
  if (value !== undefined && !/^\\d+$/.test(value)) {
    throw new Error("PORT must be an integer between 0 and 65535.");
  }
  const port = Number(value ?? 8080);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
    throw new Error("PORT must be an integer between 0 and 65535.");
  }
  return port;
}

function loadOptionalEnvFile() {
  try {
    process.loadEnvFile?.();
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

export function startNodeAddon(
  environment: NodeAddonEnvironment = process.env,
  dependencies: AddonDependencies = {},
) {
  const port = parsePort(environment.PORT);
  let draining = false;
  const addon = createAddon(environment, {
    ...dependencies,
    readinessCheck: async () => !draining && (await dependencies.readinessCheck?.() ?? true) && !draining,
  });
  const server = createNodeHttpAddonServer(addon);
  const shutdown = () => {
    if (draining) return;
    draining = true;
    const deadline = setTimeout(() => server.closeAllConnections(), 10_000);
    deadline.unref();
    server.close(() => clearTimeout(deadline));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  server.once("close", () => {
    process.off("SIGTERM", shutdown);
    process.off("SIGINT", shutdown);
  });
  return server.listen(port, () => {
    const address = server.address();
    const listeningPort = address && typeof address === "object" ? address.port : port;
    console.log(\`Clockify add-on listening on http://localhost:\${listeningPort}\`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadOptionalEnvFile();
  startNodeAddon();
}
`;
}

function workerSource() {
  return `import { resolveClockifyPublicOrigin } from "@apet97/clockify-addon-sdk";
import { handleFetchRequest } from "@apet97/clockify-addon-sdk/adapters/fetch";
import { createAddon, type AddonDependencies, type AddonEnvironment } from "./addon.js";

export function createWorker(dependencies: AddonDependencies = {}) {
  let cached: { key: string; addon: ReturnType<typeof createAddon> } | undefined;
  return {
    fetch(request: Request, environment: AddonEnvironment): Promise<Response> {
      const key = JSON.stringify([
        resolveClockifyPublicOrigin({
          publicBaseUrl: environment.PUBLIC_BASE_URL,
          requestUrl: request.url,
          allowLocalRequestOrigin: environment.ALLOW_LOCAL_REQUEST_ORIGIN === "true",
        }),
        environment.CLOCKIFY_PARENT_ORIGIN,
        environment.ALLOW_LOCAL_REQUEST_ORIGIN,
        environment.ALLOW_EPHEMERAL_STORAGE,
      ]);
      if (cached?.key !== key) {
        cached = { key, addon: createAddon(environment, dependencies, request.url) };
      }
      return handleFetchRequest(cached.addon, request);
    },
  };
}

export default createWorker();
`;
}

function projectReadme(runtime, features, schemaVersion) {
  const node = runtime === "node";
  const all = features === "all";
  return `# Clockify Add-on

## Run locally

1. Install dependencies with \`npm install\`. Copy \`.env.example\` to \`${node ? ".env" : ".dev.vars"}\`.
2. Open a public HTTPS tunnel with \`ngrok http ${node ? "8080" : "8787"}\` and set \`PUBLIC_BASE_URL\` to its origin.
3. Set \`CLOCKIFY_PARENT_ORIGIN\` to the exact HTTPS origin of the Clockify web app embedding the component (typically \`https://developer.clockify.me\` in the developer workspace).${all ? " Set `ALLOW_EPHEMERAL_STORAGE=true` for a local install. Restarting the process or Worker isolate discards local installation records and leases." : ""}
4. Run \`npm start\`${node ? "" : " (Wrangler runs `wrangler dev`)"} and open the public \`/manifest\` URL.

## Configure Clockify

Choose a unique add-on key when generating this project (\`--key\`). If you kept the default \`${placeholderKey}\`, set the unique key in \`src/addon.ts\` before installation. Open **Test accounts** in the developer portal and sign in to the test workspace as an administrator. Under **Workspace settings → Add-ons**, paste the public HTTPS URL ending in \`/manifest\`, click **Install**, then open the new sidebar component.

## Request flow

- \`GET /manifest\` serves the validated schema ${schemaVersion} manifest.
- \`/component\` verifies the signed component token before rendering embedded HTML.
${
  all
    ? `- \`INSTALLED\` persists the installation credentials and signed Marketplace URL together.
- \`NEW_TIME_ENTRY\` and \`TIMER_STOPPED\` report a finished time entry: Clockify sends only \`TIMER_STOPPED\` when a timer stops. Each route verifies the stored webhook token and claims a lease for the installation and time entry, and a concurrent delivery receives 503. A repeated \`NEW_TIME_ENTRY\` receives 204 and does not reach \`onWebhook\` again. Every \`TIMER_STOPPED\` reaches it, also when Clockify delivers one twice, because a timer can run again and stop with the same body: store what the entry is now, and do not add up deliveries.
- \`DELETED\` removes the installation and invokes the optional cleanup hook.`
    : "Lifecycle and webhook routes were not generated for this minimal project."
}

## Before production

- Terminate TLS at the public origin and set both origins in your hosting platform.
- Request only the least-privilege scopes required by your features.
- \`src/index.ts\` is the ${node ? "Node HTTP" : "Fetch/Worker"} runtime entry point.${
    all
      ? ` Pass dependencies to \`${node ? "startNodeAddon(environment, dependencies)" : "createWorker(dependencies)"}\` to configure a persistent encrypted installation store (\`installationStore\`), a durable lease store with \`claimState\` (\`idempotencyStore\`), and an \`onWebhook(payload, claims)\` handler. It must finish or durably enqueue work within the 30-second lease. Throw on failure so delivery can retry. Use \`onDeleted(payload, claims)\` for repeatable application cleanup.
- Set \`ALLOW_EPHEMERAL_STORAGE=false\` in production.`
      : ""
  }
${node ? "- Monitor `/healthz` and allow ten seconds for shutdown after SIGTERM or SIGINT." : ""}
- To deploy, follow [Deployment and operations](https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/deployment-and-operations.md#${node ? "node-recipe" : "deploy-a-workers-project"}).${node ? "" : " A spec project with the `d1` store (`--spec`) has `npm run deploy`, which verifies, creates the D1 database, deploys with Wrangler and checks the deployed `/manifest`."}

## Learn more

- [Getting started](https://github.com/apet97/addon-ts-sdk/blob/main/docs/getting-started.md)
- [How a Clockify add-on works](https://github.com/apet97/addon-ts-sdk/blob/main/docs/how-an-addon-works.md)
`;
}

async function writeProject(directory, files) {
  await mkdir(dirname(directory), { recursive: true });
  let createdRoot = false;
  let createdSource = false;
  const owned = [];
  try {
    try {
      await mkdir(directory);
      createdRoot = true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if ((await readdir(directory)).length)
        throw new Error("Target directory must be empty.", { cause: error });
    }
    await mkdir(join(directory, "src"));
    createdSource = true;
    const results = await Promise.allSettled(
      Object.entries(files).map(async ([name, content]) => {
        const path = join(directory, name);
        const handle = await open(path, "wx");
        const file = { path, handle, identity: undefined };
        owned.push(file);
        file.identity = await handle.stat({ bigint: true });
        await handle.writeFile(content);
      }),
    );
    const writeFailure = results.find((result) => result.status === "rejected");
    if (writeFailure) throw writeFailure.reason;

    const closed = await Promise.allSettled(
      owned.map(({ handle }) => handle.close()),
    );
    const closeFailure = closed.find((result) => result.status === "rejected");
    if (closeFailure) throw closeFailure.reason;
  } catch (error) {
    const cleanup = await Promise.allSettled(
      owned.map(async ({ path, handle, identity }) => {
        try {
          const original = identity ?? (await handle.stat({ bigint: true }));
          const current = await lstat(path, { bigint: true });
          if (current.dev === original.dev && current.ino === original.ino)
            await unlink(path);
        } finally {
          await handle.close();
        }
      }),
    );
    for (const path of [
      createdSource && join(directory, "src"),
      createdRoot && directory,
    ].filter(Boolean)) {
      cleanup.push(...(await Promise.allSettled([rmdir(path)])));
    }
    const errors = cleanup.filter(
      (result) =>
        result.status === "rejected" &&
        !["ENOENT", "ENOTEMPTY", "EEXIST"].includes(result.reason.code),
    );
    if (errors.length)
      throw new AggregateError(
        [error, ...errors.map((result) => result.reason)],
        "Project creation and cleanup failed.",
        { cause: error },
      );
    throw error;
  }
}

export async function scaffoldClockifyAddon(options) {
  assertScaffoldOptions(options);
  const directory = resolve(options.directory);
  const {
    runtime,
    features,
    schemaVersion = "1.5",
    key = placeholderKey,
    name = "Clockify Add-on",
    plan = "BASIC",
  } = options;
  const sdkSpec = options.sdkSpec ?? "^1.4.0";
  const worker = runtime === "worker";
  const pkg = {
    name: packageName(directory),
    version: "0.1.0",
    private: true,
    type: "module",
    scripts: {
      typecheck: "tsc --noEmit",
      start: worker ? "wrangler dev" : "node --import tsx src/index.ts",
    },
    dependencies: { "@apet97/clockify-addon-sdk": sdkSpec },
    devDependencies: {
      typescript: "^6.0.3",
      ...(worker
        ? { wrangler: "^4.0.0" }
        : { "@types/node": "^22.20.0", tsx: "^4.23.0" }),
    },
  };
  const tsconfig = {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      lib: ["ES2022", worker ? "WebWorker" : "DOM"],
      types: worker ? [] : ["node"],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    },
    include: ["src/**/*.ts"],
  };
  await writeProject(directory, {
    "package.json": JSON.stringify(pkg, null, 2) + "\n",
    "tsconfig.json": JSON.stringify(tsconfig, null, 2) + "\n",
    ".env.example":
      "PUBLIC_BASE_URL=https://your-addon.example\nCLOCKIFY_PARENT_ORIGIN=https://app.clockify.me\nALLOW_LOCAL_REQUEST_ORIGIN=false\nALLOW_EPHEMERAL_STORAGE=false\n",
    ".gitignore":
      ".env\n.env.*\n!.env.example\n.dev.vars\n.dev.vars.*\nnode_modules/\ndist/\n.wrangler/\n",
    "src/addon.ts": commonSource({ features, schemaVersion, key, name, plan }),
    "src/index.ts": worker ? workerSource() : nodeSource(),
    "README.md": projectReadme(runtime, features, schemaVersion),
    ...(worker && {
      "wrangler.toml": `name = "${pkg.name.replaceAll("_", "-")}"\nmain = "src/index.ts"\ncompatibility_date = "${WRANGLER_COMPATIBILITY_DATE}"\n`,
    }),
  });
  return directory;
}
