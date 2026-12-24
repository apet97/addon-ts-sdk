import { brandClass } from "../shared/brand";
import { isCanonicalLoopbackUrlString } from "../shared/loopback";
import { AddonDefinitionError } from "./common";
import type { Deliver } from "./deliver";
import { once } from "../shared/once";

const loadBoundedFetch = /* @__PURE__ */ once(
  () => import("@apet97/clockify115-sdk/bounded-fetch"),
);
const loadWebhooks = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/webhooks"));

/** One variable that the operator sets, for an outside service or for the add-on itself. */
export interface OutsideVariable {
  /** `secret`: printable ASCII, kept in a secret store. `email`: `a@b.example` or `Name <a@b.example>`. `text`: one line. */
  readonly type: "secret" | "email" | "text";
  readonly description: string;
}

/**
 * Whose address an outside service has: `url`, fixed by the author; `variable`, the name of the variable in which the
 * operator sets it; or `typedBy`, the people who type it into the add-on. Each is an https address. Only the operator can
 * also give an http address of the same computer, such as `http://127.0.0.1:4000`.
 */
export type OutsideAddress =
  | { readonly url: string }
  | { readonly variable: string }
  | { readonly typedBy: "ADMINS" | "EVERYONE" };

/** A service outside Clockify that the add-on talks to. */
export interface OutsideDeclaration {
  readonly address: OutsideAddress;
  /** What the add-on sends there, such as "the name of each person". */
  readonly sends?: readonly string[];
  /** What the add-on reads there. */
  readonly reads?: readonly string[];
  /**
   * Example answers for the tests and the local host: text or JSON, by a part of the path of a call. The longest part
   * that the path holds counts, and `""` is for every other path.
   */
  readonly answers?: Readonly<Record<string, unknown>>;
  readonly variables?: VariableDeclarations;
}

export type OutsideDeclarations = Readonly<Record<string, OutsideDeclaration>>;
export type VariableDeclarations = Readonly<Record<string, OutsideVariable>>;

/** An outside service whose address the author or the operator fixed. */
export interface OutsideService<V extends string = string> {
  /** The operator's values, checked at startup. Never log a secret one. */
  readonly variables: Readonly<Record<V, string>>;
  /**
   * Call the service. `path` continues its declared address, and `""` is the address itself. A query in the declared
   * address stays in each call. A service without `sends` takes no body. The answer must be
   * complete within 10 seconds, or 30 for a GET, and within 16 MiB. A redirect is not followed: its 3xx answer is the result.
   */
  fetch(path: string, init?: RequestInit): Promise<Response>;
}

/** An outside service whose address a person types. Store the address, and give it with each call. */
export interface TypedOutsideService<V extends string = string> {
  /** The operator's values, checked at startup. Never log a secret one. */
  readonly variables: Readonly<Record<V, string>>;
  /** Why the add-on does not call this address, for the person who typed it, or `undefined` for a public https address. */
  problem(address: string): string | undefined;
  /**
   * Call a typed address. Only a public host over https is called; another address throws `OutsideAddressError` and
   * nothing is sent. A service without `sends` takes no body. The answer must be complete within 10 seconds, or 30 for a
   * GET, and within 16 MiB. A redirect is not followed: its 3xx answer is the result.
   */
  fetch(address: string, init?: RequestInit): Promise<Response>;
}

/** The type of `ctx.outside` for the `outside` declarations of an add-on. */
export type OutsideServices<D> = {
  readonly [K in keyof D]: D[K] extends { readonly address: { readonly typedBy: unknown } }
    ? TypedOutsideService<VariableNames<D[K]>>
    : OutsideService<VariableNames<D[K]>>;
};
/** A handler context with `ctx.outside` and a job's `ctx.deliver` typed for the declarations `D`. Each member of a union keeps its own fields. */
export type WithOutside<C, D> = C extends { readonly deliver: Deliver<never> }
  ? Omit<C, "outside" | "deliver"> & {
      readonly outside: OutsideServices<D>;
      readonly deliver: Deliver<Extract<keyof D, string>>;
    }
  : C extends unknown
    ? Omit<C, "outside"> & { readonly outside: OutsideServices<D> }
    : never;
/** A handler context with `ctx.variables` typed for the declarations `V`. */
export type WithVariables<C, V> = C extends unknown
  ? Omit<C, "variables"> & {
      readonly variables: Readonly<Record<Extract<keyof V, string>, string>>;
    }
  : never;
/** A context as the kit gives it to a handler. `never` fits the typed services of every handler. */
export type Passed<C> = C & { readonly outside: never; readonly variables: never };
type VariableNames<D> = D extends { readonly variables: infer V }
  ? Extract<keyof V, string>
  : never;

/** The add-on does not make this call, so nothing was sent. */
export class OutsideAddressError extends Error {
  static {
    brandClass(this, "OutsideAddressError");
  }
}

/**
 * The one variable for tests and local runs: a loopback origin, such as `http://127.0.0.1:4000`, that gets every call
 * to an outside service, with the path and query of the real address. Never set it in production.
 */
export const OUTSIDE_LOCAL_ORIGIN = "OUTSIDE_LOCAL_ORIGIN";
/** The header that names the service to the receiver at `OUTSIDE_LOCAL_ORIGIN`. It never goes to a service. */
export const OUTSIDE_SERVICE_HEADER = "x-addon-outside-service";
/** A read may bring a whole export or calendar. Another call must not hold up the work behind it. */
const READ_DEADLINE_MS = 30_000;
const SEND_DEADLINE_MS = 10_000;
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;
const variableName = /^[A-Z][A-Z0-9_]{1,63}$/;
/** Variables with a meaning of their own in the Node and Worker runtimes. */
const reserved = new Set([
  "ADDON_KEY",
  "ADDON_KEY_NEW",
  "ALLOW_EPHEMERAL_STORAGE",
  "ALLOW_LOCAL_REQUEST_ORIGIN",
  "CLOCKIFY_PARENT_ORIGIN",
  "DATABASE_PATH",
  "DATABASE_URL",
  "DB",
  "DEVELOPER_MODE",
  "LISTEN_HOST",
  "PORT",
  "PUBLIC_BASE_URL",
  OUTSIDE_LOCAL_ORIGIN,
]);
const mailbox = /^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/;

const formats: Readonly<
  Record<OutsideVariable["type"] | "address", { wants: string; ok(value: string): boolean }>
> = {
  address: {
    wants:
      "an https URL without a user name or password, or an http URL of the same computer, such as http://127.0.0.1:4000",
    // Nothing on the way can read a call that does not leave the computer, and the operator chose it.
    ok: (value) =>
      isServiceUrl(value) || (!/\s/.test(value) && isCanonicalLoopbackUrlString(value)),
  },
  secret: {
    wants: "printable ASCII text without spaces at its ends",
    ok: (value) => /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(value),
  },
  email: {
    wants: "an email address, such as reports@example.com or Reports <reports@example.com>",
    ok: (value) => mailbox.test(/^[^<>\p{Cc}]+ <([^<>]+)>$/u.exec(value)?.[1] ?? value),
  },
  text: {
    wants: "one line of text",
    ok: (value) => value.trim() !== "" && !/\p{Cc}/u.test(value),
  },
};

function isServiceUrl(value: string): boolean {
  const url = /^https:\/\/[^\s\\\p{Cc}]+$/u.test(value) ? parseUrl(value) : undefined;
  return url !== undefined && !url.username && !url.password;
}

function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** Each variable that the operator sets, once, in the order of the declarations. One without `service` is the add-on's own. */
export function operatorVariables(
  outside: OutsideDeclarations = {},
  own: VariableDeclarations = {},
) {
  const found = new Map<
    string,
    {
      name: string;
      type: OutsideVariable["type"] | "address";
      description: string;
      service?: string;
    }
  >();
  for (const [service, { address, variables = {} }] of Object.entries(outside)) {
    if ("variable" in address && !found.has(address.variable))
      found.set(address.variable, {
        name: address.variable,
        type: "address",
        description: `The https address of ${service}.`,
        service,
      });
    for (const [name, { type, description }] of Object.entries(variables))
      if (!found.has(name)) found.set(name, { name, type, description, service });
  }
  for (const [name, { type, description }] of Object.entries(own))
    if (!found.has(name)) found.set(name, { name, type, description });
  return [...found.values()];
}

/** Refuse a declaration that contradicts itself. */
export function checkOutside(
  outside: OutsideDeclarations = {},
  own: VariableDeclarations = {},
): void {
  const types = new Map<string, string>();
  const checkNames = (at: string, named: readonly (readonly [string, string])[]) => {
    for (const [name, type] of named) {
      if (!variableName.test(name))
        throw new AddonDefinitionError(
          `${at} names the variable ${name}. Use capital letters, digits and _, such as MAIL_API_KEY.`,
        );
      if (reserved.has(name))
        throw new AddonDefinitionError(
          `${at} names the variable ${name}, which the runtime uses itself. Choose another name.`,
        );
      const other = types.get(name);
      if (other !== undefined && other !== type)
        throw new AddonDefinitionError(
          `${at} declares the variable ${name} as ${type}, and it is declared as ${other} too. Give it one type.`,
        );
      types.set(name, type);
    }
  };
  const typesOf = (variables: VariableDeclarations) =>
    Object.entries(variables).map(([name, { type }]) => [name, type] as const);
  for (const [id, { address, sends, reads, variables = {} }] of Object.entries(outside)) {
    const at = `outside.${id}`;
    if ("url" in address && !isServiceUrl(address.url))
      throw new AddonDefinitionError(
        `${at}.address.url must be an https URL without a user name or password. For a service on the same computer, let the operator give the address in address.variable.`,
      );
    if (!sends?.length && !reads?.length)
      throw new AddonDefinitionError(
        `${at} says neither what the add-on sends nor what it reads there. List it in sends or reads, for the person who approves it.`,
      );
    checkNames(at, [
      ...typesOf(variables),
      ...("variable" in address ? [[address.variable, "address"] as const] : []),
    ]);
  }
  checkNames("variables", typesOf(own));
}

/** What is wrong with the operator's variables. A message names the variable and never holds its value. */
export function variableProblems(
  outside: OutsideDeclarations | undefined,
  values: Readonly<Record<string, unknown>>,
  own?: VariableDeclarations,
): { readonly name: string; readonly message: string }[] {
  const problems = operatorVariables(outside, own).flatMap(({ name, type, service }) => {
    const value = values[name];
    if (value === undefined || value === "")
      return [
        {
          name,
          message: `Set ${name}: ${service ? `the outside service ${service}` : "the add-on"} needs it.`,
        },
      ];
    return typeof value === "string" && formats[type].ok(value)
      ? []
      : [{ name, message: `${name} is malformed: it must be ${formats[type].wants}.` }];
  });
  const local = values[OUTSIDE_LOCAL_ORIGIN];
  if (outside && local !== undefined && local !== "" && !isLocalOrigin(local))
    problems.push({
      name: OUTSIDE_LOCAL_ORIGIN,
      message: `${OUTSIDE_LOCAL_ORIGIN} is malformed: it must be a loopback origin, such as http://127.0.0.1:4000. It is for tests and local runs only.`,
    });
  return problems;
}

/** Refuse a missing or malformed operator variable. The message names each of them. */
export function requireVariables(...given: Parameters<typeof variableProblems>): void {
  const problems = variableProblems(...given);
  if (problems.length)
    throw new AddonDefinitionError(problems.map(({ message }) => message).join(" "));
}

const isLocalOrigin = (value: unknown): value is string =>
  typeof value === "string" &&
  isCanonicalLoopbackUrlString(value) &&
  new URL(value).origin === value;

/** Continue a declared address with a path, without a way to another host or above the address. */
function continued(service: string, base: string, path: string): URL {
  const url = new URL(base);
  if (path === "") return url;
  const prefix = url.pathname.replace(/\/+$/, "") + "/";
  const query = path.startsWith("?");
  const target = new URL(
    url.origin + (query ? url.pathname + path : prefix + path.replace(/^\/+/, "")),
  );
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path) || !(query || target.pathname.startsWith(prefix)))
    throw new OutsideAddressError(
      `Give a path that continues the declared address of ${service}, not another address.`,
    );
  // The query of the declared address can hold a key or a signature, so each call keeps it.
  target.search = [url.search, target.search]
    .map((part) => part.slice(1))
    .filter(Boolean)
    .join("&");
  return target;
}

/** One address of a service, for a call with the checks of `ctx.outside.<id>.fetch()`. */
export interface OutsideTarget {
  /** The whole address. It can hold a token, so do not store or log it. */
  readonly address: string;
  /** Whether a person types the address in the add-on. Otherwise only the owner of the add-on can correct it. */
  readonly typed: boolean;
  /** Why the add-on does not call a typed address, as far as its text tells. `call` throws it too. */
  readonly refused: OutsideAddressError | undefined;
  /**
   * Call it. `leaves` runs directly before the request leaves, so a call that fails without it sent nothing. A larger
   * answer than `maxAnswerBytes` fails.
   */
  call(init?: RequestInit, leaves?: () => void, maxAnswerBytes?: number): Promise<Response>;
}

export interface OpenedOutside {
  /** `ctx.outside`. Its type is `never`, which fits the typed services of every handler. */
  readonly services: never;
  /**
   * The target that a service's `fetch` calls for the same first argument: a typed address, or a path that continues the
   * declared one. Throws for a path that leaves it, for a service that `outside` does not declare, and with a `body` for
   * one that it declares without `sends`.
   */
  target(service: string, to: string, body: boolean): OutsideTarget;
}

/** The operator's values of the declared variables. */
export function operatorValues(
  declared: VariableDeclarations = {},
  values: Readonly<Record<string, unknown>> = {},
): never {
  return Object.freeze(
    Object.fromEntries(Object.keys(declared).map((name) => [name, values[name]])),
  ) as never;
}

export interface OutsideEnv {
  /** The variables of the process or Worker. `serve` and `worker` pass their own. */
  readonly variables?: Readonly<Record<string, unknown>>;
  /** Find the IP addresses of a host name, so that a typed name of a private host is refused. The Node runtime supplies it. */
  readonly resolveHost?: (hostname: string) => Promise<readonly string[]>;
}

/** Open the outside services. Refuses to start with a missing or malformed operator variable. */
export async function openOutside(
  outside: OutsideDeclarations = {},
  { variables = {}, resolveHost }: OutsideEnv,
  own?: VariableDeclarations,
): Promise<OpenedOutside> {
  requireVariables(outside, variables, own);
  const declared = new Map(Object.entries(outside));
  const undeclared = (service: string): never => {
    throw new AddonDefinitionError(
      `ctx.deliver("${service}", …) names no service of this add-on. Declare it in "outside" of addon.spec.json, as in "${service}": { "address": { "typedBy": "ADMINS" }, "sends": ["<what the add-on sends>"] }, and run npm run regenerate.`,
    );
  };
  if (!declared.size) return { services: Object.freeze({}) as never, target: undeclared };
  const [{ boundedFetch }, { validateWebhookUrl }] = await Promise.all([
    loadBoundedFetch(),
    loadWebhooks(),
  ]);
  const local = (variables[OUTSIDE_LOCAL_ORIGIN] || undefined) as string | undefined;
  const transport = globalThis.fetch;
  const refuse = (reason: string) =>
    new OutsideAddressError(`The address is not allowed: ${reason}.`);

  const problem = (address: string) => {
    if (local && parseUrl(address)?.origin === local) return;
    // The SDK's reason repeats this text, which can hold a token: a chat webhook without its https:// is one.
    if (!parseUrl(address)) return "the address is not a valid URL. It starts with https://";
    const checked = validateWebhookUrl(address);
    return checked.ok ? undefined : checked.reason.replace(/^webhook URL/, "the address");
  };
  /** The text of an address can name a public host whose name belongs to a private address. */
  async function checkName(hostname: string) {
    // A name that cannot be resolved here fails in the call itself.
    const found = local ? [] : ((await resolveHost?.(hostname).catch(() => [])) ?? []);
    if (found.some((ip) => !validateWebhookUrl(`https://${ip.includes(":") ? `[${ip}]` : ip}`).ok))
      throw refuse("the name of the host belongs to a private address");
  }

  function target(service: string, to: string, body: boolean): OutsideTarget {
    const { address, sends } = declared.get(service) ?? undeclared(service);
    // The person who approved the add-on read that it sends nothing there.
    if (body && !sends?.length)
      throw new OutsideAddressError(
        `outside.${service} does not say that the add-on sends anything there, and this call has a body. Say in sends what it is.`,
      );
    const typed = "typedBy" in address;
    const reason = typed ? problem(to) : undefined;
    const refused = reason === undefined ? undefined : refuse(reason);
    const { href } = typed
      ? { href: to }
      : continued(
          service,
          "url" in address ? address.url : (variables[address.variable] as string),
          to,
        );
    return {
      address: href,
      typed,
      refused,
      async call(init, leaves, maxAnswerBytes = MAX_ANSWER_BYTES) {
        if (refused) throw refused;
        const url = new URL(href);
        const headers = new Headers(init?.headers);
        if (local) headers.set(OUTSIDE_SERVICE_HEADER, service);
        return boundedFetch({
          deadlineMs: /^(?:get|head)$/i.test(init?.method ?? "GET")
            ? READ_DEADLINE_MS
            : SEND_DEADLINE_MS,
          maxResponseBytes: maxAnswerBytes,
          // The lookup of the name runs under the deadline and the caller's signal, and nothing is sent when it throws.
          fetch: async (input, options) => {
            if (typed) await checkName(url.hostname);
            options?.signal?.throwIfAborted();
            leaves?.();
            return transport(input, options);
          },
        })(local ? local + url.pathname + url.search : url.href, {
          ...init,
          headers,
          redirect: "manual",
        });
      },
    };
  }

  const services = [...declared].map(([id, { address, variables: named }]) => [
    id,
    {
      variables: operatorValues(named, variables),
      fetch: async (to: string, init?: RequestInit) =>
        target(id, to, init?.body != null).call(init),
      ...("typedBy" in address && { problem }),
    },
  ]);
  return { services: Object.freeze(Object.fromEntries(services)) as never, target };
}
