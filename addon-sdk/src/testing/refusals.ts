/** The header that the Clockify twin puts on each answer of its own. */
export const TWIN_HEADER = "X-Clockify-Emulator";
/** The twin refused the request, because it has no measured answer. */
export const isRefusal = (response: Response) =>
  response.status === 501 && response.headers.get(TWIN_HEADER) === "unknown";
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
   * Give the add-on the result in place of the twin's `fetch`. It answers the same. Each refusal that is new to the
   * log is added and written as a warning. A request without an add-on token is a person's and is not logged.
   */
  watch(fetch: typeof globalThis.fetch): typeof globalThis.fetch;
}

/** Collect the requests of an add-on that the twin refuses. */
export function refusalLog(): RefusalLog {
  const refusals = new Map<string, TwinRefusal>();
  return {
    get refusals() {
      return [...refusals.values()];
    },
    watch: (fetch) => async (input, init) => {
      const request = new Request(input, init);
      if (!request.headers.has(TOKEN)) return fetch(request);
      const { method } = request;
      const path = new URL(request.url).pathname.replace(ID, "{id}");
      const response = await fetch(request);
      if (!isRefusal(response)) return response;
      const body = (await response.clone().json()) as {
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
  };
}

/**
 * One line that starts with `warning E_TWIN_REFUSAL`. `create-clockify-addon` finds it in the output of a project's
 * tests: `npm run verify` shows it, and `--ready` and `--workflow verify` fail.
 */
export function formatRefusal({ operation, method, path, reason }: TwinRefusal): string {
  return (
    `warning E_TWIN_REFUSAL ${operation ?? "no operation"} (${method} ${path}): the offline result cannot be trusted for ` +
    `this operation, because the Clockify twin has no measured answer. ${reason}`
  );
}
