import type { ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * How a test receiver answers one request: an HTTP status, a status with `Retry-After` or `Location`, or a fault. `broken-body`
 * answers 200 and breaks the connection inside the body. `drop` takes the request and closes the connection without an
 * answer. `no-answer` takes the request and never answers.
 */
export type ReceiverAnswer =
  | number
  | {
      readonly status: number;
      readonly retryAfter?: number | string;
      readonly location?: string;
    }
  | "broken-body"
  | "drop"
  | "no-answer";

/** One request that a test receiver got. */
export interface ReceivedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

/** A local server that stands for a service outside Clockify. */
export interface TestReceiver extends AsyncDisposable {
  /** The origin, such as `http://127.0.0.1:49152`. Pass it to `ctx.deliver` as `localOrigin`. */
  readonly origin: string;
  /** Every request, oldest first. */
  readonly received: readonly ReceivedRequest[];
  /** Answer the next requests in this order. After them, `reply` answers, or 200. */
  answer(...answers: ReceiverAnswer[]): void;
  /** Close the server and every connection that still waits. */
  close(): Promise<void>;
}

const HTTP = "node:http";

function respond(response: ServerResponse, answer: ReceiverAnswer) {
  switch (answer) {
    case "broken-body":
      response.writeHead(200, { "content-type": "text/plain", "content-length": "1000" });
      response.write("The first part", () => setImmediate(() => response.destroy()));
      return;
    case "drop":
      response.destroy();
      return;
    case "no-answer":
      return;
    default:
      if (typeof answer === "number") response.writeHead(answer).end();
      else {
        const { status, retryAfter, location } = answer;
        response
          .writeHead(status, {
            ...(retryAfter !== undefined && { "retry-after": String(retryAfter) }),
            ...(location !== undefined && { location }),
          })
          .end();
      }
  }
}

/**
 * Start a server on a loopback port for the tests of an add-on that sends to an outside address. `reply` chooses the
 * answer of each request that `answer` does not cover.
 */
export async function testReceiver(
  options: { readonly reply?: (request: ReceivedRequest) => ReceiverAnswer } = {},
): Promise<TestReceiver> {
  // Loaded by name, so the portable `testing` entry never reaches node:http in a bundle.
  const name: string = HTTP;
  const { createServer } = (await import(name)) as typeof import("node:http");
  const received: ReceivedRequest[] = [];
  const answers: ReceiverAnswer[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      const { method = "", url: path = "", headers } = request;
      const item = { method, path, headers, body };
      received.push(item);
      respond(response, answers.shift() ?? options.reply?.(item) ?? 200);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
    answer: (...next) => void answers.push(...next),
    close,
    [Symbol.asyncDispose]: close,
  };
}
