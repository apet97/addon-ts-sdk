// The stage of a dry run: Clockify's twin from the testkit installs the add-on, sends its events and uninstalls it.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { outsideReceiver } from "@apet97/clockify-addon-sdk/testing";
import {
  host,
  postgresSchema,
  readExample,
  storeOf,
  WITHHELD,
} from "./host.mjs";

export async function twinStage(example, { onRequest, ownEntriesOnly }) {
  const project = await readExample(example);
  const { spec, manifest } = project;
  const secret = Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64");
  const scratch = await mkdtemp(join(tmpdir(), "live-smoke-"));
  const schema =
    spec.store === "postgres"
      ? await postgresSchema(
          process.env.CLOCKIFY_TEST_POSTGRES_URL ??
            "postgres://localhost:5432/addon_test",
          `live_smoke_${crypto.randomUUID().replaceAll("-", "")}`,
        )
      : undefined;
  const place = schema?.url ?? join(scratch, "addon.sqlite");
  const outside =
    spec.outside && (await outsideReceiver(spec.outside, spec.variables));
  let addon;
  // The add-on runs on this machine's clock, so its workspace does too. The clock of the twin stands still, so its limit
  // of requests in one second is off.
  const clock = emulateAddon({
    manifest,
    role: "owner",
    now: new Date().toISOString(),
    rateLimit: false,
    decisions: "model",
    async handler(request) {
      const response = await addon.handle(request);
      const event = request.headers.get("clockify-webhook-event-type");
      if (response.status !== WITHHELD)
        onRequest({
          path: new URL(request.url).pathname,
          ...(event && { event }),
          status: response.status,
          verified: response.ok,
        });
      return response;
    },
  });
  addon = await host(project, {
    env: {
      ADDON_KEY: secret,
      DATABASE_PATH: place,
      DATABASE_URL: place,
      PUBLIC_BASE_URL: manifest.baseUrl,
      CLOCKIFY_PARENT_ORIGIN: "https://app.clockify.me",
      ...outside?.variables,
    },
    publicKey: clock.publicKeyPem,
    fetch: clock.fetch,
    schedule: "manual",
    ownEntriesOnly,
  });
  const store = storeOf(spec.store, addon.d1 ?? place);
  const lifecycle = async (type) => {
    const response = await clock.sendLifecycle(type);
    if (!response.ok)
      throw new Error(`The add-on answered ${response.status}.`);
  };
  return {
    project,
    url: manifest.baseUrl,
    api: clock.url,
    environment: "twin",
    patience: 40_000,
    workspaceId: clock.workspaceId,
    outside,
    fetch: clock.fetch,
    visit: (request) => addon.handle(request),
    install: () => lifecycle("INSTALLED"),
    uninstall: () => lifecycle("DELETED"),
    installation: () => store.installation(clock.workspaceId, secret),
    rows: store.rows,
    jobs: store.jobs,
    check: addon.check,
    async close() {
      await addon.close();
      await clock.close();
      await outside?.close();
      await schema?.drop();
      await rm(scratch, { recursive: true, force: true });
    },
  };
}
