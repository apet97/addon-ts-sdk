import { isCanonicalRequestPath } from "../shared/path";
import { Addon, AddonErrorReporter } from "../shared/addon";
import { reportAdapterError } from "./report";
import { AddonRequest } from "../shared/request";
import { AddonResponse, encodeAddonResponseBody } from "../shared/response";
import { withResponseHeaders } from "../shared/response-headers";
import { InvalidRequestTargetError, parseHttpRequestTarget } from "./request-target";

export interface ExpressLikeRequest {
  method?: string;
  path?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
  body?: unknown;
  rawBody?: Uint8Array;
}

export interface ExpressLikeResponse {
  status(code: number): this;
  set(headers: Record<string, string | readonly string[]>): this;
  json(body: unknown): unknown;
  send(body?: unknown): unknown;
  end(): unknown;
}

export type ExpressLikeNextFunction = (error?: unknown) => void;

function queryParamsFromExpressRequest(req: ExpressLikeRequest, requestUrl: URL): URLSearchParams {
  // Express can parse `f[status]=open`, or many values of one name, into nested objects. The address has each pair as sent.
  if (req.query !== undefined && requestUrl.search === "") {
    const queryParams = new URLSearchParams();
    for (const [key, val] of Object.entries(req.query)) {
      if (Array.isArray(val)) {
        val.forEach((v) => queryParams.append(key, String(v)));
      } else if (val !== undefined && val !== null) {
        queryParams.append(key, String(val));
      }
    }
    return queryParams;
  }

  return requestUrl.searchParams;
}

function setAddonHeaders(res: ExpressLikeResponse, addon: object, status: number) {
  const { headers } = withResponseHeaders(addon, { status });
  return headers ? res.set(headers) : res;
}

export function createExpressAddonHandler(
  addon: Addon<unknown>,
  options: { readonly onError?: AddonErrorReporter } = {},
) {
  return async function clockifyAddonExpressHandler(
    req: ExpressLikeRequest,
    res: ExpressLikeResponse,
    next?: ExpressLikeNextFunction,
  ) {
    try {
      const requestUrl = parseHttpRequestTarget(req.url);
      if (req.path && !isCanonicalRequestPath(req.path))
        throw new InvalidRequestTargetError(req.path);
      const queryParams = queryParamsFromExpressRequest(req, requestUrl);

      const addonRequest: AddonRequest = {
        method: req.method || "GET",
        path: req.path || requestUrl.pathname,
        headers: req.headers ?? {},
        query: queryParams,
        body: req.body,
        rawBody: req.rawBody,
      };

      const response: AddonResponse = await addon.handle(addonRequest);

      const encoded = encodeAddonResponseBody(response, req.method);
      res.status(response.status || 200);
      if (response.headers) res.set(response.headers);
      if (
        encoded.json &&
        !Object.keys(response.headers ?? {}).some((key) => key.toLowerCase() === "content-type")
      ) {
        res.set({ "content-type": "application/json" });
      }
      if (encoded.body === null) res.end();
      else if (typeof encoded.body === "string") res.send(encoded.body);
      else res.send(Buffer.from(encoded.body));
    } catch (e) {
      if (e instanceof InvalidRequestTargetError) {
        setAddonHeaders(res, addon, 400).status(400).send("Bad Request");
        return;
      }

      reportAdapterError(options.onError, e, "express-adapter");
      setAddonHeaders(res, addon, 500);
      if (next) {
        next(e);
      } else {
        res.status(500).send("Internal Server Error");
      }
    }
  };
}
