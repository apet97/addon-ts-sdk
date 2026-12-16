import * as path from "node:path";
import {
  AddonResponse,
  ClockifyAddon,
  ClockifyAddonClaims,
  ClockifyComponent,
  ClockifyInstallationStore,
  InMemoryClockifyInstallationStore,
  normalizeClockifyWebhookPath,
  createClockifyComponentHtmlResponse,
  withClockifyDeletedLifecycleRequest,
  ClockifyLifecycleEvent,
  ClockifyManifest,
  ClockifySignatureParser,
  ClockifyWebhook,
  CreateClockifySignatureParserOptions,
  createClockifySignatureParser,
  isClockifyAdminRole,
  withClockifyInstalledLifecycleRequest,
  withClockifyVerifiedComponentRequest,
  withClockifyVerifiedWebhookRequest,
} from "../../src";
import { createNodeHttpAddonServer } from "../../src/adapters";

const EXPENSE_CREATED_WEBHOOK_PATH = "/webhooks/expense-created";

interface SecureServerOptions {
  key: string;
  name: string;
  baseUrl: string;
  store: ClockifyInstallationStore;
  parentOrigin?: string;
  parser?: ClockifySignatureParser;
  publicKey?: CreateClockifySignatureParserOptions["publicKey"];
  expectedWorkspaceId?: string;
  expectedAddonId?: string;
  renderComponent?: (claims: ClockifyAddonClaims) => AddonResponse | Promise<AddonResponse>;
  onExpenseCreated?: (payload: unknown, claims: ClockifyAddonClaims) => void | Promise<void>;
}

export function createSecureServerAddon(
  options: SecureServerOptions,
): ClockifyAddon<ClockifyManifest<"1.5">> {
  const parser =
    options.parser ?? createClockifySignatureParser(options.key, { publicKey: options.publicKey });
  const expectedContext = {
    expectedWorkspaceId: options.expectedWorkspaceId,
    expectedAddonId: options.expectedAddonId,
  };
  const manifest = ClockifyManifest.v1_5Builder()
    .key(options.key)
    .name(options.name)
    .baseUrl(options.baseUrl)
    .requireProPlan()
    .build();

  const addon = new ClockifyAddon(manifest);

  addon.registerComponent(
    ClockifyComponent.v1_5Builder()
      .activityTab()
      .allowAdmins()
      .path("/component")
      .label("Secure component")
      .build(),
    withClockifyVerifiedComponentRequest(
      parser,
      async (_request, claims) => {
        if (!isClockifyAdminRole(claims.workspaceRole)) {
          return { status: 403, body: "Admins only" };
        }
        const page = createClockifyComponentHtmlResponse(
          "<html><body>Secure Clockify component</body></html>",
          {
            parentOrigin:
              options.parentOrigin ??
              process.env.CLOCKIFY_PARENT_ORIGIN ??
              new URL(options.baseUrl).origin,
          },
        );
        const response = (await options.renderComponent?.(claims)) ?? page;
        return {
          ...response,
          headers: { ...response.headers, ...page.headers, "content-type": "text/html" },
        };
      },
      expectedContext,
    ),
  );

  addon.registerLifecycleEvent(
    ClockifyLifecycleEvent.v1_5Builder().path("/lifecycle/installed").onInstalled().build(),
    withClockifyInstalledLifecycleRequest(
      parser,
      async (_request, payload, claims) => {
        await options.store.save({
          ...payload,
          backendUrl: claims.backendUrl,
          installedAt: Date.now(),
        });
        return { status: 204 };
      },
      expectedContext,
    ),
  );

  addon.registerLifecycleEvent(
    ClockifyLifecycleEvent.v1_5Builder().path("/lifecycle/deleted").onDeleted().build(),
    withClockifyDeletedLifecycleRequest(
      parser,
      async (_request, { workspaceId, addonId }) => {
        await options.store.delete({ workspaceId, addonId });
        return { status: 204 };
      },
      expectedContext,
    ),
  );

  addon.registerWebhook(
    ClockifyWebhook.v1_5Builder().onExpenseCreated().path(EXPENSE_CREATED_WEBHOOK_PATH).build(),
    withClockifyVerifiedWebhookRequest(
      parser,
      {
        expectedEventType: "EXPENSE_CREATED",
        ...expectedContext,
        async getExpectedWebhookAuthToken({ workspaceId, addonId }) {
          const record = await options.store.load(workspaceId, addonId);
          if (record?.workspaceId !== workspaceId || record.addonId !== addonId) return undefined;
          return record.webhooks?.find(
            ({ path }) =>
              normalizeClockifyWebhookPath(path, { baseUrl: options.baseUrl }) ===
              EXPENSE_CREATED_WEBHOOK_PATH,
          )?.authToken;
        },
      },
      async (request, claims) => {
        await options.onExpenseCreated?.(request.body, claims);
        return { status: 204 };
      },
    ),
  );

  return addon;
}

export function createInMemorySecureServerStore(_baseUrl?: string): ClockifyInstallationStore {
  return new InMemoryClockifyInstallationStore();
}

export function startSecureServerExample(): void {
  const baseUrl = "https://example.com/addon";
  const addon = createSecureServerAddon({
    key: "secure-addon",
    name: "Secure Addon Example",
    baseUrl,
    store: createInMemorySecureServerStore(baseUrl),
  });

  createNodeHttpAddonServer(addon).listen(3000, () => {
    console.log("Secure addon server listening on http://localhost:3000");
  });
}

function isSecureServerExampleEntrypoint(): boolean {
  const entrypoint = process.argv.at(1);
  return (
    entrypoint !== undefined &&
    path.basename(path.dirname(entrypoint)) === "secure-server" &&
    path.basename(entrypoint).startsWith("index.")
  );
}

if (isSecureServerExampleEntrypoint()) {
  startSecureServerExample();
}
