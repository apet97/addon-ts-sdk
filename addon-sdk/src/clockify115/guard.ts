import { brandClass } from "../shared/brand";
import type {
  AddonScope,
  AddonScopeName,
  AddonScopeOperation,
  AddonScopeOperationName,
  OperationPolicy,
} from "@apet97/clockify115-sdk/addon-scopes";
import { addon, errors } from "../generated/behavior-policy";
import { jobFenceErrorOf } from "../jobs/fence";
import { assertNever } from "../shared/assert-never";
import { cloneOf } from "../shared/clone";
import { markUnnamed } from "../shared/unnamed-record";
import { requestedWait, sleepOrAbort } from "../shared/retry";
import { refusedOnce, refuseKnownInput, sentBody, stoppedWrite } from "./input-refusal";
import type { ServiceOrigins } from "./origins";
import { once } from "../shared/once";

const loadScopes = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/addon-scopes"));

/** The repeat budget that the Clockify SDK latches on each attempt, shared by its retry loop and this guard. */
interface RepeatBudget {
  readonly fixed: boolean;
  limit: number;
  spent: number;
}
const REPEAT_BUDGET = Symbol.for("@apet97/clockify115-sdk.repeatBudget");
const fenceChecked = new WeakMap<RepeatBudget, number>();

function repeatBudget(input: unknown): RepeatBudget | undefined {
  const budget: unknown =
    typeof input === "object" && input !== null ? Reflect.get(input, REPEAT_BUDGET) : undefined;
  return typeof budget === "object" && budget !== null ? (budget as RepeatBudget) : undefined;
}

export class IncompleteResponseError extends Error {
  static {
    brandClass(this, "IncompleteResponseError");
  }

  override readonly name = "IncompleteResponseError";
}

export class BridgeGuardError extends Error {
  static {
    brandClass(this, "BridgeGuardError");
  }

  override readonly name = "BridgeGuardError";
}

/**
 * The guard refused a request because an ID in its path cannot name a Clockify record. Clockify
 * itself answers such an ID with HTTP 400 "… doesn't belong to Workspace", so a view or action
 * answers it as not found.
 */
export class MalformedClockifyIdError extends BridgeGuardError {
  constructor() {
    super("A Clockify ID in the request path is malformed, so no record has it.");
  }
}

export type OperationsForScopes<Scope extends AddonScopeName> = {
  [K in AddonScopeOperationName]: OperationPolicy[K] extends { readonly scope: Scope } ? K : never;
}[AddonScopeOperationName];

export interface ManifestScopeOptions<
  Name extends AddonScopeOperationName = AddonScopeOperationName,
  Scope extends AddonScopeName = AddonScopeName,
> {
  readonly scopes: readonly Scope[];
  /** Supply the peer's operation table for synchronous compilation. */
  readonly operations?: readonly AddonScopeOperation[];
  readonly allowedOperations?: readonly Name[];
  /** Only explicitly named handler operations can opt in. */
  readonly acceptUnverifiedOperations?: boolean | readonly AddonScopeOperationName[];
}

interface Route<Name extends AddonScopeOperationName = AddonScopeOperationName> {
  readonly operation: Name;
  readonly write: boolean;
}

export interface ManifestScopeGuard<
  Name extends AddonScopeOperationName = AddonScopeOperationName,
> {
  readonly allowedOperations: readonly Name[];
  allows(operation: string): boolean;
  /** Match a service-relative path within the verified workspace. */
  match(
    service: "regular" | "reports",
    method: string,
    path: string,
    workspaceId: string,
  ): Route<Name>;
}

function permitted(
  policy: AddonScope,
  scopes: ReadonlySet<AddonScopeName>,
  requested: boolean,
  accepted: boolean,
): boolean {
  switch (policy.status) {
    case "documented":
    case "recorded":
      if (scopes.has(policy.scope)) return true;
      if (requested) throw new BridgeGuardError("The manifest lacks a required scope.");
      return false;
    case "unreachable":
      if (requested) throw new BridgeGuardError("The requested operation is unreachable.");
      return false;
    case "unverified":
      if (requested && !accepted)
        throw new BridgeGuardError("The requested operation is unverified.");
      return requested;
    default:
      return assertNever(policy);
  }
}

const ENTITY_LENGTH = 24;
const RECEIPT_LENGTH = 39;
const entityId = /^[\da-f]{24}$/i;
const paymentId = /^[a-z\d]{24}$/i;
const receiptKey = /^[a-z\d_-]+(?:\.[a-z\d_-]+)+$/i;
const order = /^[1-9]\d{0,15}$/;
const approvalTypes = ["TIMESHEET", "EXPENSE"];
const userApprovalTypes = [...approvalTypes, "TIMESHEET_AND_EXPENSE"];

type SegmentCheck = (segment: string) => boolean;

function parameter(operation: AddonScopeOperationName, name: string): SegmentCheck {
  if (operation === "approvals.submitWithType" && name === "approvalRequestId")
    return (value) => approvalTypes.includes(value);
  if (operation === "approvals.submitForUserWithType" && name === "type")
    return (value) => userApprovalTypes.includes(value);
  if (name === "order") return (value) => order.test(value) && Number.isSafeInteger(Number(value));
  if (name === "paymentId") return (value) => paymentId.test(value);
  if (operation === "expenses.downloadReceipt" && name === "fileId")
    return (value) => value.length === RECEIPT_LENGTH && receiptKey.test(value);
  if (/^(?:\w+Id|id)$/.test(name)) return (value) => entityId.test(value);
  throw new BridgeGuardError("Unknown Clockify path parameter.");
}

function compilePath({ operation, path, service, method }: AddonScopeOperation) {
  const checks: { index: number; test: SegmentCheck }[] = [];
  const parts = path.split("/");
  const template = parts.map((part, index) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    if (!name) return part;
    if (name !== "workspaceId") checks.push({ index, test: parameter(operation, name) });
    return "{}";
  });
  return {
    key: service + " " + method + " " + template.join("/"),
    checks,
    literals: parts.filter((part) => !part.startsWith("{")),
  };
}

function routePath(parts: string[], workspaceId: string) {
  return parts
    .map((part, index) => {
      if (!index) return part;
      if (!part || part === "." || part.includes("..") || /[{}%\\]/.test(part))
        // Past the workspace the segment stands where an ID does: "a b" or "{}" from a caller names no record.
        throw index > 2 && parts[1] === "workspaces"
          ? new MalformedClockifyIdError()
          : new BridgeGuardError("Invalid operation path.");
      if (index === 2 && parts[1] === "workspaces") {
        if (part !== workspaceId)
          throw new BridgeGuardError("The request is outside the Clockify workspace.");
        return "{}";
      }
      return part.length === ENTITY_LENGTH ||
        part.length === RECEIPT_LENGTH ||
        order.test(part) ||
        userApprovalTypes.includes(part)
        ? "{}"
        : part;
    })
    .join("/");
}

function manifestGuard(
  options: ManifestScopeOptions,
  operations: readonly AddonScopeOperation[],
): ManifestScopeGuard {
  const scopes = new Set(options.scopes);
  const requested = options.allowedOperations && new Set(options.allowedOperations);
  const accepted = options.acceptUnverifiedOperations;
  const routes = new Map<
    string,
    { route: Route; checks: ReturnType<typeof compilePath>["checks"] }
  >();
  const allowed = new Set<AddonScopeOperationName>();
  const literals = new Set<string>();
  for (const row of operations) {
    const { operation, method, service, addonScope } = row;
    if (requested && !requested.has(operation)) continue;
    const optedIn = accepted === true || (Array.isArray(accepted) && accepted.includes(operation));
    if (!permitted(addonScope, scopes, !!requested, optedIn)) continue;
    if (service === "audit") throw new BridgeGuardError("The bridge has no audit service.");
    if (allowed.has(operation)) throw new BridgeGuardError("Ambiguous Clockify operation.");
    const write =
      method !== "GET" && !("scope" in addonScope && addonScope.scope.endsWith("_READ"));
    const route = Object.freeze({ operation, write });
    const { key, checks, literals: fixed } = compilePath(row);
    if (routes.has(key)) throw new BridgeGuardError("Ambiguous Clockify operation path.");
    routes.set(key, { route, checks });
    for (const part of fixed) literals.add(part);
    allowed.add(operation);
  }
  if (requested && requested.size !== allowed.size)
    throw new BridgeGuardError("Unknown Clockify operation.");
  return Object.freeze({
    allowedOperations: Object.freeze([...allowed]),
    allows: (operation: string) => allowed.has(operation as AddonScopeOperationName),
    match(service: "regular" | "reports", method: string, path: string, workspaceId: string) {
      const parts = path.split("/");
      const prefix = service + " " + method + " ";
      const match = routes.get(prefix + routePath(parts, workspaceId));
      if (!match || !match.checks.every(({ index, test }) => test(parts[index]))) {
        // A permitted route whose ID segments do not have the form of an ID names no record.
        const relaxed = parts.map((part, index) =>
          index === 2 || (index > 2 && !literals.has(part)) ? "{}" : part,
        );
        if (match || (parts[1] === "workspaces" && routes.has(prefix + relaxed.join("/"))))
          throw new MalformedClockifyIdError();
        throw new BridgeGuardError("The Clockify operation is not permitted.");
      }
      return match.route;
    },
  });
}

/** Compile a reusable manifest and handler policy. Inject the operation table for a synchronous result. */
export function compileManifestScopeGuard<
  const Scope extends AddonScopeName,
  const Name extends AddonScopeOperationName = OperationsForScopes<Scope>,
>(
  options: ManifestScopeOptions<Name, Scope> & {
    readonly operations: readonly AddonScopeOperation[];
  },
): ManifestScopeGuard<Name>;
export function compileManifestScopeGuard<
  const Scope extends AddonScopeName,
  const Name extends AddonScopeOperationName = OperationsForScopes<Scope>,
>(
  options: ManifestScopeOptions<Name, Scope> & { readonly operations?: undefined },
): Promise<ManifestScopeGuard<Name>>;
export function compileManifestScopeGuard<
  const Scope extends AddonScopeName,
  const Name extends AddonScopeOperationName = OperationsForScopes<Scope>,
>(
  options: ManifestScopeOptions<Name, Scope>,
): ManifestScopeGuard<Name> | Promise<ManifestScopeGuard<Name>>;
export function compileManifestScopeGuard(
  options: ManifestScopeOptions,
): ManifestScopeGuard | Promise<ManifestScopeGuard> {
  const { operations, scopes, allowedOperations, acceptUnverifiedOperations } = options;
  if (
    !Array.isArray(scopes) ||
    (allowedOperations !== undefined && !Array.isArray(allowedOperations)) ||
    (operations !== undefined && !Array.isArray(operations))
  ) {
    throw new BridgeGuardError("Supply scopes and operations as arrays.");
  }
  if (operations) return manifestGuard(options, operations);
  const policy = {
    scopes: [...scopes],
    allowedOperations: allowedOperations?.slice(),
    acceptUnverifiedOperations:
      typeof acceptUnverifiedOperations === "boolean"
        ? acceptUnverifiedOperations
        : acceptUnverifiedOperations?.slice(),
  };
  return loadScopes().then(({ ADDON_SCOPE_OPERATIONS }) =>
    manifestGuard(policy, ADDON_SCOPE_OPERATIONS),
  );
}

export interface BridgeGuardOptions {
  readonly workspaceId: string;
  readonly origins: ServiceOrigins;
  readonly scopeGuard: ManifestScopeGuard;
  /** Throws a `JobFenceError` only for a request that it did not send. */
  readonly fetch?: typeof fetch;
  readonly writeFence?: () => Promise<void> | void;
  /** Counts each write that Clockify can have applied: every write sent, less those that Clockify refused with a 4xx answer. A timeout (408) and a 429 that is not Clockify's own rate limit do not show that. `saved` counts those of them that Clockify answered with success. */
  readonly writes?: { count: number; saved?: number };
  /** With a repeat fence, an operation whose effect is read and that Clockify answers with 429 is sent again after the wait that the 429 asks for, at most `policy.addon.hintCap`. Every repeat, by this guard or the SDK, spends the call's one budget: its maxRetries, or `policy.addon.waits` when it sets none (generated from the paired SDK model). The fence runs before each repeat, and a failed fence ends the call. A write is never sent again. Without a fence, the guard sends each request once. */
  readonly repeatFence?: () => Promise<void>;
}

/** The requests of a guard that only read. Some, such as the reports, are a POST, so the method does not tell. */
export const readRequests = new WeakSet<object>();

const loadOperations = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/operations"));

async function isRead(operation: string): Promise<boolean> {
  const { operations } = await loadOperations();
  return operations().get(operation)?.effect === "read";
}

/** The record that this write changes without naming it. The body is read only for an operation that can do that. */
async function unnamedRecord(operation: string, request: Request) {
  const { currentRecord, operations } = await loadOperations();
  const called = operations().get(operation);
  return called?.actsOnCurrent && currentRecord(called, { body: await sentBody(request) });
}

const OWN_LIMIT = errors.match.filter(({ id }) => /^http\.\w+\.limit$/.test(id));

const REQUEST_TIMEOUT = 408;

/** Whether Clockify answered a write with a refusal, so that nothing was applied. */
async function isRefusal(response: Response): Promise<boolean> {
  const { status } = response;
  if ((errors.rateStatus as readonly number[]).includes(status))
    return isRateLimitRefusal(response);
  return status >= 400 && status < 500 && status !== REQUEST_TIMEOUT;
}

/** Whether the answer is Clockify's own rate-limit refusal, by the behaviour model's exact messages. */
async function isRateLimitRefusal(response: Response): Promise<boolean> {
  const body: unknown = await cloneOf(response)
    .json()
    .catch(() => undefined);
  const message = (body as { message?: unknown } | null | undefined)?.message;
  return (
    typeof message === "string" &&
    OWN_LIMIT.some(({ pattern, flags }) => new RegExp(pattern, flags).test(message))
  );
}

/** Clockify's own rate-limit refusal, for a call that the kit does not send because of an earlier one. */
export function rateLimitRefusal(retryAfterMs: number): Response {
  return Response.json(
    { message: OWN_LIMIT[0]!.sample, code: 429 },
    { status: 429, headers: { "retry-after": String(Math.ceil(retryAfterMs / 1000)) } },
  );
}

function redirectMode(): "error" | "manual" {
  try {
    new Request("https://a.invalid", { redirect: "error" });
    return "error";
  } catch {
    return "manual";
  }
}

const TRANSPORT = Object.freeze({
  credentials: "omit",
  cache: "no-store",
  referrerPolicy: "no-referrer",
  redirect: redirectMode(),
} as const);

/** Bind the compiled policy to one workspace. A refused request throws before dispatch. */
export function createBridgeGuard({
  workspaceId,
  origins: { api, reports },
  scopeGuard,
  fetch: dispatch = globalThis.fetch,
  writeFence,
  writes,
  repeatFence,
}: BridgeGuardOptions): typeof fetch {
  if (typeof workspaceId !== "string" || !/^[A-Za-z0-9_-]+$/.test(workspaceId))
    throw new BridgeGuardError("Invalid Clockify workspace.");
  return (input, init) => {
    let request: Request;
    try {
      request = new Request(input, { ...init, ...TRANSPORT });
    } catch {
      throw new BridgeGuardError("Invalid Clockify request.");
    }
    const address = request.url.split(/[?#]/, 1)[0];
    if (typeof input === "string" && input.split(/[?#]/, 1)[0] !== address) {
      throw new BridgeGuardError("Use a canonical Clockify request URL.");
    }
    const regular = address.startsWith(api + "/");
    if (!regular && !address.startsWith(reports + "/")) {
      throw new BridgeGuardError("The request is outside the Clockify services.");
    }
    const path = address.slice(regular ? api.length : reports.length);
    const route = scopeGuard.match(
      regular ? "regular" : "reports",
      request.method,
      path,
      workspaceId,
    );
    if (!route.write) readRequests.add(request);
    const send = async () => {
      if (route.write) await refuseKnownInput(route.operation, request);
      const record = route.write ? await unnamedRecord(route.operation, request) : undefined;
      const fence = repeatFence && (await isRead(route.operation)) ? repeatFence : undefined;
      const budget = repeatBudget(input) ?? { fixed: false, limit: 0, spent: 0 };
      if (fence && !budget.fixed) budget.limit = Math.max(budget.limit, addon.waits);
      const check = async (fence: () => Promise<void>) => {
        try {
          await fence();
        } catch (error) {
          // A failed check ends the call: the SDK must not send it again either.
          budget.limit = budget.spent;
          throw error;
        }
        fenceChecked.set(budget, budget.spent);
      };
      // A repeat that the SDK's own loop sends passes the fence too.
      if (fence && budget.spent > (fenceChecked.get(budget) ?? 0)) await check(fence);
      for (;;) {
        if (request.signal.aborted) throw request.signal.reason;
        let res: Response;
        if (route.write && writes) writes.count++;
        try {
          res = await dispatch(fence ? cloneOf(request) : request, TRANSPORT);
        } catch (error) {
          // A job's transport checks ownership before each send; that refusal ends the call too.
          if (jobFenceErrorOf(error)) budget.limit = budget.spent;
          throw record ? markUnnamed(error, record) : error;
        }
        if (route.write && writes) {
          if (res.ok) writes.saved = (writes.saved ?? 0) + 1;
          else if (await isRefusal(res)) writes.count--;
        }
        if (
          record &&
          (errors.rateStatus as readonly number[]).includes(res.status) &&
          (await isRateLimitRefusal(res))
        )
          throw await refusedOnce(record, res);
        if (res.status === 206) {
          res.body?.cancel().catch(() => {});
          throw new IncompleteResponseError("Clockify returned a partial response.");
        }
        if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
          res.body?.cancel().catch(() => {});
          throw new BridgeGuardError("The Clockify request must not follow redirects.");
        }
        if (
          !fence ||
          !(errors.rateStatus as readonly number[]).includes(res.status) ||
          budget.spent >= budget.limit
        )
          return res;
        res.body?.cancel().catch(() => {});
        await sleepOrAbort(requestedWait(res) ?? addon.fallback, [request.signal]);
        budget.spent++;
        await check(fence);
      }
    };
    if (!route.write) return send();
    return (async () => {
      try {
        if (!request.signal.aborted) await writeFence?.();
        return await send();
      } catch (error) {
        const fenced = jobFenceErrorOf(error);
        throw fenced ? await stoppedWrite(fenced) : error;
      }
    })();
  };
}
