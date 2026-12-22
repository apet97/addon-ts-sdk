import { brandClass } from "../shared/brand";
import { isCanonicalLoopbackUrlString } from "../shared/loopback";
import { AddonDefinitionError } from "./common";
import type { Deliver } from "./deliver";

/** One variable that the operator sets for an outside service. */
export interface OutsideVariable {
  /** `secret`: printable ASCII, kept in a secret store. `email`: `a@b.example` or `Name <a@b.example>`. `text`: one line. */
  readonly type: "secret" | "email" | "text";
  readonly description: string;
}

/**
 * Whose address an outside service has: `url`, fixed by the author; `variable`, the name of the variable in which the
 * operator sets it; or `typedBy`, the people who type it into the add-on.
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
  readonly variables?: Readonly<Record<string, OutsideVariable>>;
}

export type OutsideDeclarations = Readonly<Record<string, OutsideDeclaration>>;

/** An outside service whose address the author or the operator fixed. */
export interface OutsideService<V extends string = string> {
  /** The operator's values, checked at startup. Never log a secret one. */
  readonly variables: Readonly<Record<V, string>>;
  /**
   * Call the service. `path` continues its declared address, and `""` is the address itself. The answer must be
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
   * nothing is sent. The answer must be complete within 10 seconds, or 30 for a GET, and within 16 MiB. A redirect is
   * not followed: its 3xx answer is the result.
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
export type WithOutside<C, D> = C extends { readonly deliver: Deliver }
  ? Omit<C, "outside" | "deliver"> & {
      readonly outside: OutsideServices<D>;
      readonly deliver: Deliver<Extract<keyof D, string>>;
    }
  : C extends unknown
    ? Omit<C, "outside"> & { readonly outside: OutsideServices<D> }
    : never;
type VariableNames<D> = D extends { readonly variables: infer V }
  ? Extract<keyof V, string>
  : never;

/** The add-on does not call this address, so nothing was sent. */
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
/** A read may bring a whole export or calendar. Another call must not hold up the work behind it. */
const READ_DEADLINE_MS = 30_000;
const SEND_DEADLINE_MS = 10_000;
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;
const variableName = /^[A-Z][A-Z0-9_]{1,63}$/;
/** Variables with a meaning of their own in the Node and Worker runtimes. */
const reserved = new Set([
  "ADDON_KEY",
  "ALLOW_EPHEMERAL_STORAGE",
  "ALLOW_LOCAL_REQUEST_ORIGIN",
  "CLOCKIFY_PARENT_ORIGIN",
  "DATABASE_PATH",
  "DATABASE_URL",
  "DB",
  "DEVELOPER_MODE",
  "PORT",
  "PUBLIC_BASE_URL",
  OUTSIDE_LOCAL_ORIGIN,
]);
const mailbox = /^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/;

const formats: Readonly<
  Record<OutsideVariable["type"] | "address", { wants: string; ok(value: string): boolean }>
> = {
  address: { wants: "an https URL without a user name or password", ok: isServiceUrl },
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

/** Each variable that the operator sets, once, in the order of the declarations. */
export function operatorVariables(outside: OutsideDeclarations = {}) {
  const found = new Map<
    string,
    {
      name: string;
      type: OutsideVariable["type"] | "address";
      description: string;
      service: string;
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
  return [...found.values()];
}

/** Refuse a declaration that contradicts itself. */
export function checkOutside(outside: OutsideDeclarations = {}): void {
  const types = new Map<string, string>();
  for (const [id, { address, sends, reads, variables = {} }] of Object.entries(outside)) {
    const at = `outside.${id}`;
    if ("url" in address && !isServiceUrl(address.url))
      throw new AddonDefinitionError(`${at}.address.url must be ${formats.address.wants}.`);
    if (!sends?.length && !reads?.length)
      throw new AddonDefinitionError(
        `${at} says neither what the add-on sends nor what it reads there. List it in sends or reads, for the person who approves it.`,
      );
    const named: [string, string][] = Object.entries(variables).map(([name, { type }]) => [
      name,
      type,
    ]);
    if ("variable" in address) named.push([address.variable, "address"]);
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
  }
}

/** What is wrong with the operator's variables. A message names the variable and never holds its value. */
export function variableProblems(
  outside: OutsideDeclarations | undefined,
  values: Readonly<Record<string, unknown>>,
): { readonly name: string; readonly message: string }[] {
  const problems = operatorVariables(outside).flatMap(({ name, type, service }) => {
    const value = values[name];
    if (value === undefined || value === "")
      return [{ name, message: `Set ${name}: the outside service ${service} needs it.` }];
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

const isLocalOrigin = (value: unknown): value is string =>
  typeof value === "string" &&
  isCanonicalLoopbackUrlString(value) &&
  new URL(value).origin === value;

/** Continue a declared address with a path, without a way to another host or above the address. */
function continued(service: string, base: string, path: string): URL {
  const url = new URL(base);
  if (path === "") return url;
  const prefix = url.pathname.replace(/\/+$/, "") + "/";
  const target = new URL(url.origin + prefix + path.replace(/^\/+/, ""));
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || !target.pathname.startsWith(prefix))
    throw new OutsideAddressError(
      `Give a path that continues the declared address of ${service}, not another address.`,
    );
  return target;
}

/** One address of a service, for a call with the checks of `ctx.outside.<id>.fetch()`. */
export interface OutsideTarget {
  /** The whole address. It can hold a token, so do not store or log it. */
  readonly address: string;
  /** Why the add-on does not call a typed address. Ask before each call. */
  problem(): Promise<string | undefined>;
  call(init?: RequestInit): Promise<Response>;
}

export interface OpenedOutside {
  /** `ctx.outside`. Its type is `never`, which fits the typed services of every handler. */
  readonly services: never;
  /**
   * The target that a service's `fetch` calls for the same first argument: a typed address, or a path that continues the
   * declared one. Throws for a path that leaves it, and for a service that `outside` does not declare.
   */
  target(service: string, to: string): OutsideTarget;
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
): Promise<OpenedOutside> {
  const declared = new Map(Object.entries(outside));
  const undeclared = (service: string): never => {
    throw new AddonDefinitionError(
      `ctx.deliver("${service}", …) names no service of this add-on. Declare it in "outside" of addon.spec.json, as in "${service}": { "address": { "typedBy": "ADMINS" }, "sends": ["<what the add-on sends>"] }, and run npm run regenerate.`,
    );
  };
  if (!declared.size) return { services: Object.freeze({}) as never, target: undeclared };
  const problems = variableProblems(outside, variables);
  if (problems.length)
    throw new AddonDefinitionError(
      `The add-on does not start. ${problems.map(({ message }) => message).join(" ")}`,
    );
  const [{ boundedFetch }, { validateWebhookUrl }] = await Promise.all([
    import("@apet97/clockify115-sdk/bounded-fetch"),
    import("@apet97/clockify115-sdk/webhooks"),
  ]);
  const local = (variables[OUTSIDE_LOCAL_ORIGIN] || undefined) as string | undefined;
  const bounded = (deadlineMs: number) =>
    boundedFetch({ deadlineMs, maxResponseBytes: MAX_ANSWER_BYTES });
  const read = bounded(READ_DEADLINE_MS);
  const send = bounded(SEND_DEADLINE_MS);
  const call = (address: string, init?: RequestInit) => {
    const url = new URL(address);
    return (/^(?:get|head)$/i.test(init?.method ?? "GET") ? read : send)(
      local ? local + url.pathname + url.search : url.href,
      { ...init, redirect: "manual" },
    );
  };

  const problem = (address: string) => {
    if (local && parseUrl(address)?.origin === local) return;
    const checked = validateWebhookUrl(address);
    return checked.ok ? undefined : checked.reason.replace(/^webhook URL/, "the address");
  };
  /** The text of an address can name a public host whose name belongs to a private address. */
  async function privateName(address: string) {
    if (local) return;
    // A name that cannot be resolved here fails in the call itself.
    const found = (await resolveHost?.(new URL(address).hostname).catch(() => [])) ?? [];
    return found.some(
      (ip) => !validateWebhookUrl(`https://${ip.includes(":") ? `[${ip}]` : ip}`).ok,
    )
      ? "the name of the host belongs to a private address"
      : undefined;
  }

  function target(service: string, to: string): OutsideTarget {
    const { address } = declared.get(service) ?? undeclared(service);
    if ("typedBy" in address)
      return {
        address: to,
        problem: async () => problem(to) ?? (await privateName(to)),
        call: (init) => call(to, init),
      };
    const base = "url" in address ? address.url : (variables[address.variable] as string);
    const { href } = continued(service, base, to);
    return {
      address: href,
      problem: () => Promise.resolve(undefined),
      call: (init) => call(href, init),
    };
  }

  const services = [...declared].map(([id, { address, variables: own = {} }]) => {
    const values = Object.freeze(
      Object.fromEntries(Object.keys(own).map((name) => [name, variables[name]])),
    );
    const fetch = async (to: string, init?: RequestInit) => {
      const found = target(id, to);
      const reason = await found.problem();
      if (reason) throw new OutsideAddressError(`The add-on does not call it: ${reason}.`);
      return found.call(init);
    };
    return [id, { variables: values, fetch, ...("typedBy" in address && { problem }) }];
  });
  return { services: Object.freeze(Object.fromEntries(services)) as never, target };
}
