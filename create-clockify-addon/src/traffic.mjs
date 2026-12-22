import { AsyncLocalStorage } from "node:async_hooks";

/** The rows on the default page of a list that names no size, where the list has another one than 50. */
const defaultRows = new Map([["timeEntries.listInProgress", 10]]);
const defaultPage = 50;
const outages = {
  500: () => Response.json({ message: "Internal error" }, { status: 500 }),
  429: () =>
    Response.json(
      { message: "Too many requests", code: 429 },
      { status: 429, headers: { "retry-after": "1" } },
    ),
};

/** The page and the size that a list request asks for, and what stays the same on every page of the list. */
function paging(url, text) {
  let body;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  const query = Object.fromEntries(url.searchParams);
  const fields = body && !Array.isArray(body) ? body : query;
  const { page, "page-size": size, pageSize = size, ...rest } = fields;
  return {
    page: Number(page ?? 1),
    size: pageSize === undefined ? undefined : Number(pageSize),
    list: url.pathname + JSON.stringify(rest),
  };
}

/**
 * Watch what the add-on sends to the emulator. `during(label, act)` runs `act` and returns the calls that it and the
 * jobs it started made, also after it answered. `outage` makes every call fail. `openLists()` names the lists of
 * which the add-on read a page and not the next one.
 */
export function watchTraffic(clock) {
  const context = new AsyncLocalStorage();
  const lists = new Map();
  let outage;

  async function follow(request, text, response, operation, label) {
    const { page, size, list } = paging(new URL(request.url), text);
    const rows = await response
      .clone()
      .json()
      .catch(() => undefined);
    // One row is a look for the latest record or for any record, not a list.
    if (!Array.isArray(rows) || size === 1) return;
    const last = response.headers.get("last-page");
    const full =
      rows.length >= (size ?? defaultRows.get(operation) ?? defaultPage);
    const key = `${label} ${list}`;
    const seen = lists.get(key) ?? { operation, label, pages: new Map() };
    seen.pages.set(page, last === null ? full : last === "false");
    lists.set(key, seen);
  }

  async function send(input, init) {
    const run = context.getStore();
    const request = new Request(input, init);
    const note = (call) => {
      for (let each = run; each; each = each.outer) each.calls.push(call);
    };
    if (outage) {
      note({ operation: "outage" });
      return outages[outage]();
    }
    const text = await request.clone().text();
    const response = await clock.fetch(request);
    const path = new URL(request.url).pathname;
    const logged = clock.requests.findLast(
      (entry) =>
        entry.method === request.method &&
        entry.status === response.status &&
        path.endsWith(entry.path),
    );
    const operation = logged?.action ?? "unknown";
    const unanswered = logged?.refusal?.reason;
    note({ operation, ...(unanswered && { unanswered }) });
    if (response.ok)
      await follow(request, text, response, operation, run?.label);
    return response;
  }

  return {
    fetch: send,
    get failing() {
      return outage !== undefined;
    },
    async during(label, act) {
      const run = { label, calls: [], outer: context.getStore() };
      return { value: await context.run(run, act), calls: run.calls };
    },
    async withOutage(status, act) {
      outage = status;
      try {
        return await act();
      } finally {
        outage = undefined;
      }
    },
    openLists: () =>
      [...lists.values()].filter(({ pages }) =>
        [...pages].some(([page, more]) => more && !pages.has(page + 1)),
      ),
  };
}

/**
 * Keep a local run local: a request to an address outside this machine is not sent and gets an empty 200 answer.
 * A readiness check calls every action, and an action may mail or post something.
 */
export function keepLocal() {
  const original = globalThis.fetch;
  const hosts = new Set();
  globalThis.fetch = async (input, init) => {
    const { hostname } = new URL(input instanceof Request ? input.url : input);
    if (/^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(hostname))
      return original(input, init);
    hosts.add(hostname);
    return new Response("", { status: 200 });
  };
  return hosts;
}
