import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { openDatabase, projects, type Store } from "./harness.js";

/** What the test passes to a child add-on process. */
export interface ServerConfig {
  readonly store: Store;
  readonly location: string;
  readonly secret: string;
  readonly publicKey: string;
  /** The loopback origin of the emulator. */
  readonly origin: string;
  readonly leaseMs: number;
  readonly renewIntervalMs: number;
  /** Never answer this page of a time-entry list: the job stops there until the test kills the process. */
  readonly holdAtPage?: number;
}

/** A line that a child add-on process writes to standard output. */
export type ServerMessage =
  | { readonly lab: "listening"; readonly url: string }
  | { readonly lab: "held"; readonly page: number };

function report(message: ServerMessage) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

const config = JSON.parse(process.env.LAB_SERVER ?? "") as ServerConfig;
const { addon, codec, manifest } = projects[config.store];
const twinFetch = refusalLog().watch(fetch);
const server = await serve(addon, {
  env: {},
  port: 0,
  publicOrigin: manifest.baseUrl,
  parentOrigin: config.origin,
  developer: true,
  localEmulatorOrigin: config.origin,
  publicKey: config.publicKey,
  db: openDatabase(config.store, config.location),
  codec: codec(config.secret),
  jobOptions: {
    leaseMs: config.leaseMs,
    renewIntervalMs: config.renewIntervalMs,
  },
  fetch: (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const page = Number(url.searchParams.get("page"));
    if (url.pathname.endsWith("/time-entries") && page === config.holdAtPage) {
      report({ lab: "held", page });
      return new Promise<Response>(() => undefined);
    }
    return twinFetch(input, init);
  },
});
report({ lab: "listening", url: server.url });
