import {
  OUTSIDE_LOCAL_ORIGIN,
  operatorVariables,
  type OutsideDeclarations,
  type VariableDeclarations,
} from "../define/outside";

/** A call of the add-on to an outside service, as the receiver got it. */
export interface OutsideCall {
  readonly method: string;
  /** The path and query of the service's address, without its host. */
  readonly path: string;
  readonly headers: Headers;
  readonly body: string;
}

export interface OutsideReceiver {
  /** The loopback origin that gets every call to an outside service. */
  readonly origin: string;
  /** A valid example value for each operator variable, and `OUTSIDE_LOCAL_ORIGIN`. Pass it to the add-on as its `env` or `variables`. */
  readonly variables: Readonly<Record<string, string>>;
  /** The calls so far, oldest first. */
  readonly calls: readonly OutsideCall[];
  /** How the receiver answers. Replace it in a test. The default is HTTP 200 with `{}`. */
  answer: (call: OutsideCall) => Response | Promise<Response>;
  close(): Promise<void>;
}

const examples = {
  address: "https://service.example.com",
  secret: "example-secret-value",
  email: "addon@example.com",
  text: "Example",
} as const;

/** Stand in for every outside service of an add-on on this machine, so that a test sends nothing to the internet. `variables` are the declarations of the add-on's own variables. */
export async function outsideReceiver(
  outside: OutsideDeclarations | undefined,
  variables?: VariableDeclarations,
): Promise<OutsideReceiver> {
  // A variable, so that a bundler of the portable testing entry leaves the Node module alone.
  const name: string = "node:http";
  const { createServer } = (await import(name)) as typeof import("node:http");
  const calls: OutsideCall[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const call = {
        method: request.method ?? "GET",
        path: request.url ?? "/",
        headers: new Headers(
          Object.entries(request.headers).map(([key, value]): [string, string] => [
            key,
            String(value),
          ]),
        ),
        body: Buffer.concat(chunks).toString("utf8"),
      };
      calls.push(call);
      const answer = await receiver.answer(call);
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      response.end(Buffer.from(await answer.arrayBuffer()));
    })().catch(() => response.destroy());
  });
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The receiver has no port.");
  const origin = `http://127.0.0.1:${address.port}`;
  const receiver: OutsideReceiver = {
    origin,
    variables: {
      ...Object.fromEntries(
        operatorVariables(outside, variables).map(({ name, type }) => [name, examples[type]]),
      ),
      [OUTSIDE_LOCAL_ORIGIN]: origin,
    },
    calls,
    answer: () => new Response("{}", { headers: { "content-type": "application/json" } }),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return receiver;
}
