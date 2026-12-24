import type { ServerResponse } from "node:http";
import { cloneOf } from "../shared/clone";
import {
  OUTSIDE_LOCAL_ORIGIN,
  OUTSIDE_SERVICE_HEADER,
  operatorVariables,
  type OutsideDeclarations,
  type VariableDeclarations,
} from "../define/outside";
import { holdCall } from "./virtual-time";

/** A call of the add-on to an outside service, as the receiver got it. */
export interface OutsideCall {
  /** The ID of the service in `outside`. A call that the add-on did not make has none. */
  readonly service?: string;
  readonly method: string;
  /** The path and query of the service's address, without its host. */
  readonly path: string;
  readonly headers: Headers;
  readonly body: string;
}

/**
 * How the receiver answers one call: a response, an HTTP status, a status with `Retry-After`, or a fault. `broken-body`
 * answers 200 and breaks the connection inside the body. `drop` takes the call and closes the connection without an
 * answer. `no-answer` takes the call and never answers.
 */
export type OutsideAnswer =
  | Response
  | number
  | { readonly status: number; readonly retryAfter: number | string }
  | "broken-body"
  | "drop"
  | "no-answer";

export interface OutsideReceiver extends AsyncDisposable {
  /** The loopback origin that gets every call to an outside service. */
  readonly origin: string;
  /** A valid example value for each operator variable, and `OUTSIDE_LOCAL_ORIGIN`. Pass it to the add-on as its `env` or `variables`. */
  readonly variables: Readonly<Record<string, string>>;
  /** The calls so far, oldest first. */
  readonly calls: readonly OutsideCall[];
  /** Answer the next calls with these, in this order. After them, `answer` answers. */
  answerNext(...answers: OutsideAnswer[]): void;
  /**
   * How the receiver answers each call that `answerNext` does not cover. Replace it in a test. The default is HTTP 200
   * with the example in `answers` of the service, or with `{"ok":true}`, which is also what the Slack Web API says about
   * a message that it took. In `checkInvariants` a default fault can answer a call in its place, and then this function
   * does not get the call. `calls` has every one.
   */
  answer: (call: OutsideCall) => OutsideAnswer | Promise<OutsideAnswer>;
  /**
   * What `answer` threw, such as an assertion of the test, and why an answer could not be sent. The add-on only sees a
   * lost answer. `close` throws the first one, and `checkInvariants` fails with it. Empty the list when a test wants the
   * error.
   */
  readonly errors: unknown[];
  /** Close the server and every connection that still waits. */
  close(): Promise<void>;
}

const examples = {
  address: "https://service.example.com",
  secret: "example-secret-value",
  email: "addon@example.com",
  text: "Example",
} as const;

async function respond(response: ServerResponse, answer: OutsideAnswer) {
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
      else if ("retryAfter" in answer)
        response.writeHead(answer.status, { "retry-after": String(answer.retryAfter) }).end();
      else {
        // A clone, because a test can give one Response to several calls.
        const body = Buffer.from(await cloneOf(answer).arrayBuffer());
        response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(body);
      }
  }
}

/** The example answer that the declaration of the service has for this call. */
function exampleAnswer(
  { service = "", path }: OutsideCall,
  outside: OutsideDeclarations = {},
): Response {
  const answers = new Map(Object.entries(outside)).get(service)?.answers ?? {};
  const found = Object.entries(answers)
    .filter(([part]) => path.includes(part))
    .sort(([one], [other]) => other.length - one.length)
    .at(0);
  const body = found ? found[1] : { ok: true };
  return typeof body === "string" ? new Response(body) : Response.json(body);
}

/** Stand in for every outside service of an add-on on this machine, so that a test sends nothing to the internet. `variables` are the declarations of the add-on's own variables. */
export async function outsideReceiver(
  outside: OutsideDeclarations | undefined,
  variables?: VariableDeclarations,
): Promise<OutsideReceiver> {
  // A variable, so that a bundler of the portable testing entry leaves the Node module alone.
  const name: string = "node:http";
  const { createServer } = (await import(name)) as typeof import("node:http");
  const calls: OutsideCall[] = [];
  const next: OutsideAnswer[] = [];
  const errors: unknown[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const headers = new Headers(
        Object.entries(request.headers).map(([key, value]): [string, string] => [
          key,
          String(value),
        ]),
      );
      const service = headers.get(OUTSIDE_SERVICE_HEADER) ?? undefined;
      headers.delete(OUTSIDE_SERVICE_HEADER);
      const call = {
        ...(service !== undefined && { service }),
        method: request.method ?? "GET",
        path: request.url ?? "/",
        headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      calls.push(call);
      try {
        // Until it answers, or the add-on has gone, only the test has something to do.
        const answered = holdCall();
        response.once("close", answered);
        const answer = next.shift() ?? (await receiver.answer(call));
        if (answer !== "no-answer") answered();
        await respond(response, answer);
      } catch (error) {
        errors.push(error);
        response.destroy();
      }
    })().catch(() => response.destroy());
  });
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The receiver has no port.");
  const origin = `http://127.0.0.1:${address.port}`;
  const close = async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    if (errors.length) throw errors[0];
  };
  const receiver: OutsideReceiver = {
    origin,
    variables: {
      ...Object.fromEntries(
        operatorVariables(outside, variables).map(({ name, type }) => [name, examples[type]]),
      ),
      [OUTSIDE_LOCAL_ORIGIN]: origin,
    },
    calls,
    errors,
    answerNext: (...answers) => void next.push(...answers),
    answer: (call) => exampleAnswer(call, outside),
    close,
    [Symbol.asyncDispose]: close,
  };
  return receiver;
}
