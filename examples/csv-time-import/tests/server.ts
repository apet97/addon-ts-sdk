import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { tokenCodec } from "../src/generated/codec.js";
import {
  addons,
  isEntryWrite,
  manifest,
  openDatabase,
  type Store,
} from "./lab.js";

/** What the test passes to a child add-on process. */
export interface ServerConfig {
  readonly store: Store;
  readonly location: string;
  readonly secret: string;
  readonly publicKey: string;
  /** The loopback origin of the emulator. */
  readonly origin: string;
  /** Added to the time of the process, so that it starts as a process that starts this much later. */
  readonly laterMs: number;
  /** Send this time entry write, counting from 1, and never return its answer. The job waits there until the test kills the process. */
  readonly holdWrite?: number;
}

/** A line that a child add-on process writes to standard output. */
export type ServerMessage =
  | { readonly lab: "listening"; readonly url: string }
  | { readonly lab: "held"; readonly description: string };

function report(message: ServerMessage) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

const config = JSON.parse(process.env.LAB_SERVER ?? "") as ServerConfig;
let writes = 0;
const twinFetch = refusalLog().watch(fetch);
const server = await serve(addons[config.store], {
  env: {},
  port: 0,
  publicOrigin: manifest.baseUrl,
  parentOrigin: config.origin,
  developer: true,
  localEmulatorOrigin: config.origin,
  publicKey: config.publicKey,
  db: openDatabase(config.store, config.location),
  codec: tokenCodec(config.secret),
  now: () => Date.now() + config.laterMs,
  fetch: async (input, init) => {
    const request = new Request(input, init);
    if (isEntryWrite(request) && ++writes === config.holdWrite) {
      const { description } = (await request.clone().json()) as {
        readonly description: string;
      };
      await twinFetch(request);
      report({ lab: "held", description });
      return new Promise<Response>(() => undefined);
    }
    return twinFetch(request);
  },
});
report({ lab: "listening", url: server.url });
