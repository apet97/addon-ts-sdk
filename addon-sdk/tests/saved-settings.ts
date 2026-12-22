import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { onTestFinished, vi } from "vitest";
import {
  component,
  defineAddon,
  json,
  managedSettings,
  tab,
  type CompiledAddon,
} from "../src/define";
import type { SqlDatabase } from "../src/stores/sql";

type Settings = Parameters<typeof tab>[0]["settings"];

/** One installation of an add-on whose versions declare other settings, all on one database. */
export function installedVersions(db: SqlDatabase, store: "sqlite" | "d1") {
  const version = (settings: Settings): CompiledAddon =>
    defineAddon({
      key: "updated",
      name: "Updated",
      baseUrl: "https://updated.example",
      runtime: store === "d1" ? "worker" : "node",
      store,
      settings: managedSettings({ tabs: { main: tab({ name: "Main", settings }) } }),
      components: { home: component.sidebar({ handler: (ctx) => json(ctx.settings) }) },
    });
  let emulator: ReturnType<typeof emulateAddon> | undefined;
  let serving: Awaited<ReturnType<CompiledAddon["instantiate"]>>;
  onTestFinished(() => emulator?.close());

  /** Start an instance of the add-on with these settings. Its first start installs the add-on. */
  async function start(settings: Settings) {
    const addon = version(settings);
    const { manifest } = await addon.compile();
    const first = !emulator;
    emulator ??= emulateAddon({ manifest, handler: (request) => serving.fetchHandler(request) });
    const { sendComponent, sendLifecycle, publicKeyPem: publicKey, fetch } = emulator;
    const onError = vi.fn<(error: unknown) => void>();
    const app = await addon.instantiate({
      parentOrigin: "https://app.clockify.me",
      publicKey,
      fetch,
      db,
      onError,
    });
    onTestFinished(() => app.shutdown());
    serving = app;
    if (first) await sendLifecycle("INSTALLED");
    return {
      onError,
      stores: app.stores,
      /** What the owner of the add-on read, as text. */
      told: () => onError.mock.calls.map(([error]) => (error as Error).message),
      /** The settings that a page of this instance reads. */
      async read(): Promise<unknown> {
        serving = app;
        const response = await sendComponent();
        return response.ok ? response.json() : response.status;
      },
      /** An admin saves these values, and only these. */
      async save(values: Readonly<Record<string, unknown>>) {
        serving = app;
        const settings = Object.entries(values).map(([id, value]) => ({ id, name: id, value }));
        const response = await sendLifecycle("SETTINGS_UPDATED", { settings });
        return { status: response.status, body: await response.text() };
      },
    };
  }
  return { start, workspaceId: () => emulator!.workspaceId };
}
