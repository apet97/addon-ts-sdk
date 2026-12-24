import { operationAt } from "./operations";
import { cloneOf } from "../shared/clone";

/** The header that the Clockify twin puts on each answer of its own. */
export const TWIN_HEADER = "X-Clockify-Emulator";
/** The twin refused the request, because it has no measured answer. */
export const isRefusal = (response: Response) =>
  response.status === 501 && response.headers.get(TWIN_HEADER) === "unknown";
/** Whether the twin answered from its behaviour model or by inference. Its header says so. */
const isInferred = ({ headers }: Response) =>
  headers.get(`${TWIN_HEADER}-Decision`) === "model" ||
  headers.get(`${TWIN_HEADER}-Evidence`) === "inferred";
/** The header that an add-on's requests carry, and a person's do not. */
export const TOKEN = "X-Addon-Token";
/** An ID in a path: 24 hexadecimal digits, as Clockify writes them. */
const ID = /\b[0-9a-f]{24}\b/gi;

/**
 * A request of the add-on that the Clockify twin refused with HTTP 501, because no recording and no rule says what
 * Clockify answers. An add-on that uses the operation was not tested there, whatever its tests say.
 */
export interface TwinRefusal {
  /** The operation ID, such as `timeEntries.listForUser`, or null when the request matched no operation. */
  readonly operation: string | null;
  readonly method: string;
  /** The request's path with `{id}` for each ID. */
  readonly path: string;
  /** The twin's own explanation. */
  readonly reason: string;
}

/** The distinct refusals of a test: one entry for each operation and parameter that decided it. */
export interface RefusalLog {
  readonly refusals: readonly TwinRefusal[];
  /**
   * The operations, such as `projects.setMembers`, that the twin answered from its behaviour model or by inference. No
   * recording shows such an answer, so try the operation in a real workspace. Nothing is written about them.
   */
  readonly inferred: readonly string[];
  /**
   * Give the add-on the result in place of the twin's `fetch`. It answers the same. Each refusal that is new to the
   * log is added and written as a warning. A request without an add-on token is a person's and is not logged, and
   * neither is one that comes while `quiet` says so.
   */
  watch(fetch: typeof globalThis.fetch, quiet?: () => boolean): typeof globalThis.fetch;
  /**
   * Put the result in the place of a test's `transport`. It answers the same. When the transport itself answers a write
   * of the add-on with a success, the twin never gets the write, so no refusal can say that its answer is not measured.
   * Each such operation is written as a warning, once.
   */
  standIns<T extends readonly unknown[]>(transport: Transport<T>): Transport<T>;
}

type Transport<T extends readonly unknown[]> = (
  request: Request,
  ...others: T
) => Promise<Response>;

/** Collect the requests of an add-on that the twin refuses. */
export function refusalLog(): RefusalLog {
  const refusals = new Map<string, TwinRefusal>();
  const inferred = new Set<string>();
  const replaced = new Set<string>();
  /** How often each request came to the twin through its watched `fetch`. */
  const arrived = new Map<string, number>();
  return {
    get refusals() {
      return [...refusals.values()];
    },
    get inferred() {
      return [...inferred];
    },
    watch: (fetch, quiet) => async (input, init) => {
      const request = new Request(input, init);
      if (!request.headers.has(TOKEN)) return fetch(request);
      const { method } = request;
      const { pathname } = new URL(request.url);
      const path = pathname.replace(ID, "{id}");
      const place = `${method} ${pathname}`;
      arrived.set(place, (arrived.get(place) ?? 0) + 1);
      const isQuiet = quiet?.();
      const response = await fetch(request);
      if (isQuiet) return response;
      if (isInferred(response))
        inferred.add((await operationAt(method, pathname))?.name ?? `${method} ${path}`);
      if (!isRefusal(response)) return response;
      const body = (await cloneOf(response).json()) as {
        operation: string | null;
        parameter: string | null;
        reason: string;
      };
      const key = JSON.stringify([body.operation ?? `${method} ${path}`, body.parameter]);
      if (!refusals.has(key)) {
        const refusal = {
          operation: body.operation,
          method,
          path,
          reason: body.reason.replace(/\s+/g, " "),
        };
        refusals.set(key, refusal);
        console.warn(formatRefusal(refusal));
      }
      return response;
    },
    standIns:
      (transport) =>
      async (request, ...others) => {
        const { method, url, headers } = request;
        const { pathname } = new URL(url);
        const place = `${method} ${pathname}`;
        const before = arrived.get(place);
        const response = await transport(request, ...others);
        // A transport that changes the twin's answer can lose the header of the twin.
        const isTwins = response.headers.has(TWIN_HEADER) || arrived.get(place) !== before;
        if (method === "GET" || !response.ok || !headers.has(TOKEN) || isTwins) return response;
        const operation = await operationAt(method, pathname);
        const path = `${method} ${pathname.replace(ID, "{id}")}`;
        if (operation?.effect === "read" || replaced.has(path)) return response;
        replaced.add(path);
        console.warn(
          `warning E_TWIN_STAND_IN ${operation?.name ?? "no operation"} (${path}): the project's own transport answered ` +
            `this write with HTTP ${response.status}, and the Clockify twin never got it. Nothing here shows what Clockify ` +
            "does with it.",
        );
        return response;
      },
  };
}

/**
 * One line that starts with `warning E_TWIN_REFUSAL`. `create-clockify-addon` finds it in the output of a project's
 * tests: `npm run verify` shows it, and `--ready` and `--workflow verify` fail. They only name the lines with
 * `warning E_TWIN_STAND_IN`.
 */
export function formatRefusal({ operation, method, path, reason }: TwinRefusal): string {
  return (
    `warning E_TWIN_REFUSAL ${operation ?? "no operation"} (${method} ${path}): the offline result cannot be trusted for ` +
    `this operation, because the Clockify twin has no measured answer. ${reason}`
  );
}
