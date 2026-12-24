import { logAddonError } from "../clockify/clockify-observability";
import { requestId, requestIdIssuer } from "./request-id";
import { AddonRequest } from "./request";
import { AddonResponse } from "./response";
import { RequestHandler, AddonMiddleware } from "./handler";
import { ValidationException, IllegalArgumentException } from "./errors";
import { compilePathPattern, isCanonicalRequestPath, type PathPattern } from "./path";

function trimTrailingSlash(path: string): string {
  if (path && path.length > 0 && path.endsWith("/")) {
    return path.slice(0, -1);
  }
  return path;
}

export type AddonErrorSource =
  | "router"
  | "job"
  | "storage"
  | "health"
  | "express-adapter"
  | "fetch-adapter"
  | "node-http-adapter";

export interface AddonErrorContext {
  readonly source: AddonErrorSource;
  readonly request?: AddonRequest;
  /** The job that failed, by its name in `jobs`. */
  readonly job?: string;
  /** The workspace of the job or of the install migration that failed, or of the webhook that was refused. */
  readonly workspaceId?: string;
  /** @deprecated Adapters omit native requests because they can contain credentials. */
  readonly nativeRequest?: unknown;
}

export type AddonErrorReporter = (error: unknown, context: AddonErrorContext) => void;

export interface AddonOptions {
  readonly onError?: AddonErrorReporter;
}

const REDACTED = "__redacted__";
const SENSITIVE_KEY = /token|secret|auth|sig|key|cookie/i;

function dataValue(object: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
}

function withoutQuery(value: string): string {
  const end = value.search(/[?#]/);
  return end < 0 ? value : value.slice(0, end);
}

export function redactAddonRequest(request: AddonRequest): AddonRequest {
  let remaining = 256;
  const seen = new WeakSet<object>();
  function project(value: unknown, depth: number): unknown {
    if (depth >= 8 || remaining <= 0) return REDACTED;
    if (typeof value === "string") return withoutQuery(value);
    if (
      value === null ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === undefined
    )
      return value;
    if (
      typeof value !== "object" ||
      seen.has(value) ||
      ArrayBuffer.isView(value) ||
      value instanceof ArrayBuffer
    )
      return REDACTED;
    seen.add(value);
    const array = Array.isArray(value);
    const result = array ? [] : Object.create(null);
    if (array) {
      for (let i = 0; i < value.length && remaining > 0; i++) {
        remaining--;
        result.push(project(dataValue(value, String(i)), depth + 1));
      }
    } else {
      for (const key in value) {
        if (remaining-- <= 0) break;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor)
          result[key] =
            SENSITIVE_KEY.test(key) || !Object.hasOwn(descriptor, "value")
              ? REDACTED
              : project(descriptor.value, depth + 1);
      }
    }
    return result;
  }

  const method = dataValue(request, "method");
  const path = dataValue(request, "path");
  const headers = project(dataValue(request, "headers"), 0) as AddonRequest["headers"] | undefined;
  const body = dataValue(request, "body");
  const query = dataValue(request, "query");
  const redactedQuery = query instanceof URLSearchParams ? new URLSearchParams() : undefined;
  if (redactedQuery && query instanceof URLSearchParams) {
    for (const key of URLSearchParams.prototype.keys.call(query)) {
      if (remaining-- <= 0) break;
      redactedQuery.append(key, REDACTED);
    }
  }
  return Object.assign(Object.create(null), {
    method: typeof method === "string" ? withoutQuery(method) : "",
    path: typeof path === "string" ? withoutQuery(path) : "",
    headers: headers ?? Object.create(null),
    query: redactedQuery,
    body: typeof body === "string" ? REDACTED : project(body, 0),
  } satisfies AddonRequest);
}

/**
 * Tell the reporter of the application. Nothing waits for it and nothing fails with it: a reporter that throws or
 * rejects, such as one that sends an alert to a service that is down, gives one redacted line with both errors.
 */
export function reportAddonError(
  reporter: AddonErrorReporter | undefined,
  error: unknown,
  context: AddonErrorContext,
): void {
  if (!reporter) return;
  let safe: AddonErrorContext = { source: context.source };
  const unheard = (failure: unknown) => {
    try {
      logAddonError(new AggregateError([error, failure], "onError failed for an error"), safe);
    } catch {
      return;
    }
  };
  try {
    const { source, request, job, workspaceId } = context;
    safe = {
      source,
      ...(request && { request: redactAddonRequest(request) }),
      ...(job !== undefined && { job }),
      ...(workspaceId !== undefined && { workspaceId }),
    };
    void Promise.resolve(reporter(error, safe) as unknown).catch(unheard);
  } catch (failure) {
    unheard(failure);
  }
}

export abstract class Addon<M> {
  static readonly PATH_MANIFEST = "/manifest";
  static readonly HTTP_GET = "GET";
  static readonly HTTP_POST = "POST";

  protected readonly manifest: M;
  protected readonly options: AddonOptions;
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private readonly middlewares: AddonMiddleware[] = [];
  private readonly allowedMethodsByPath = new Map<string, { methods: string[]; allow: string }>();
  /** Routes with `:name` segments, fewest parameters first. An exact path always wins. */
  private readonly patterns: PathPattern[] = [];

  constructor(manifest: M, manifestPath: string = Addon.PATH_MANIFEST, options: AddonOptions = {}) {
    this.manifest = manifest;
    this.options = options;

    this.registerHandler(manifestPath, Addon.HTTP_GET, () => {
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: this.manifest as AddonResponse["body"],
      };
    });
  }

  getManifest(): M {
    return this.manifest;
  }

  registerHandler(path: string, method: string, handler: RequestHandler): void {
    if (!isCanonicalRequestPath(path) || path.endsWith("/")) {
      throw new ValidationException(
        `Url should be an absolute path and not end with a slash. Got ${JSON.stringify(path)}.`,
      );
    }
    if (typeof method !== "string" || !method || /[^!#$%&'*+.^_`|~0-9A-Za-z-]/.test(method)) {
      throw new ValidationException("HTTP method must be a non-empty HTTP token.");
    }

    const key = `${method.toUpperCase()}:${path}`;

    if (this.requestHandlers.has(key)) {
      throw new IllegalArgumentException("Handler has already been registered.");
    }

    const pattern = compilePathPattern(path);
    if (pattern && !this.patterns.some((item) => item.path === path)) {
      this.patterns.push(pattern);
      this.patterns.sort((a, b) => a.names.length - b.names.length);
    }
    this.requestHandlers.set(key, handler);
    this.updateAllowedMethods(path, [
      ...(this.allowedMethodsByPath.get(path)?.methods ?? []),
      method.toUpperCase(),
    ]);
  }

  protected unbindRoute(method: string, path: string): void {
    if (!this.requestHandlers.delete(`${method}:${path}`)) return;
    const methods = this.allowedMethodsByPath.get(path)!.methods.filter((item) => item !== method);
    this.updateAllowedMethods(path, methods);
  }

  private updateAllowedMethods(path: string, methods: string[]): void {
    if (!methods.length) {
      this.allowedMethodsByPath.delete(path);
      return;
    }
    const allowed = new Set(methods);
    if (allowed.has("GET")) allowed.add("HEAD");
    allowed.add("OPTIONS");
    this.allowedMethodsByPath.set(path, { methods, allow: [...allowed].join(", ") });
  }

  getRegisteredRequests(): Array<{ path: string; method: string }> {
    const list: Array<{ path: string; method: string }> = [];
    for (const key of this.requestHandlers.keys()) {
      const sep = key.indexOf(":");
      const method = key.slice(0, sep);
      const path = key.slice(sep + 1);
      list.push({ path, method });
    }
    return list;
  }

  #identify?: AddonMiddleware;

  use(middleware: AddonMiddleware): void {
    const issue = requestIdIssuer(middleware);
    if (issue) {
      Object.assign(this, { [requestId]: issue });
      this.#identify = middleware;
    } else this.middlewares.push(middleware);
  }

  async handle(request: AddonRequest): Promise<AddonResponse> {
    return this.#identify
      ? this.#identify(request, (req) => this.#route(req))
      : this.#route(request);
  }

  async #route(request: AddonRequest): Promise<AddonResponse> {
    let headRequest = false;
    try {
      const method = request.method.toUpperCase();
      headRequest = method === "HEAD";
      let path = trimTrailingSlash(request.path);
      let allowed = this.allowedMethodsByPath.get(path);
      if (!allowed)
        for (const pattern of this.patterns) {
          const params = pattern.match(path);
          if (!params) continue;
          allowed = this.allowedMethodsByPath.get(pattern.path);
          if (!allowed) continue;
          path = pattern.path;
          request = { ...request, params };
          break;
        }
      if (!allowed) return { status: 404, body: headRequest ? undefined : "Not Found" };
      const key = `${method}:${path}`;
      const { allow } = allowed;
      if (method === "OPTIONS") return { status: 204, headers: { allow } };

      const handler =
        this.requestHandlers.get(key) ??
        (headRequest ? this.requestHandlers.get(`GET:${path}`) : undefined);
      if (handler) {
        const dispatch = async (i: number, req: AddonRequest): Promise<AddonResponse> => {
          if (i < this.middlewares.length) {
            const mw = this.middlewares[i];
            let nextCalled = false;
            return await mw(req, (nextReq) => {
              if (nextCalled) {
                throw new Error("Middleware next() called multiple times.");
              }
              nextCalled = true;
              return dispatch(i + 1, nextReq);
            });
          }
          return await handler(req);
        };
        const response = await dispatch(0, request);
        return headRequest ? { ...response, body: undefined } : response;
      }

      return {
        status: 405,
        headers: { allow },
        body: headRequest ? undefined : "Method Not Allowed",
      };
    } catch (e) {
      reportAddonError(this.options.onError, e, { source: "router", request });
      return {
        status: 500,
        body: headRequest ? undefined : "Internal Server Error",
      };
    }
  }
}
