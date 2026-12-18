import { parseRequestBody } from "./request-body";
import { Buffer } from "node:buffer";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { Addon, AddonErrorReporter } from "../shared/addon";
import { reportAdapterError } from "./report";
import { requestId, requestIdIssuer } from "../shared/request-id";
import { AddonRequest } from "../shared/request";
import { AddonResponse, encodeAddonResponseBody } from "../shared/response";
import { withResponseHeaders } from "../shared/response-headers";
import {
  BodyLimitOptions,
  InvalidContentLengthError,
  PayloadTooLargeError,
  isPayloadTooLargeError,
  parseContentLength,
  resolveMaxBodyBytes,
} from "./body-limit";
import { InvalidRequestTargetError, parseHttpRequestTarget } from "./request-target";

function contentLengthExceedsLimit(
  headers: IncomingMessage["headers"],
  maxBodyBytes: number,
): boolean {
  const value = headers["content-length"];
  const contentLength = Array.isArray(value) ? value[0] : value;
  return (parseContentLength(contentLength) ?? 0) > maxBodyBytes;
}

function hasDuplicateContentLengthHeader(rawHeaders: readonly string[]): boolean {
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i]?.toLowerCase() === "content-length") count += 1;
  }
  return count > 1;
}

async function readBody(req: IncomingMessage, maxBodyBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += bytes.byteLength;
      if (total > maxBodyBytes) {
        settled = true;
        chunks.length = 0;
        reject(new PayloadTooLargeError(maxBodyBytes));
        return;
      }
      chunks.push(bytes);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    req.on("error", (err) => {
      settled = true;
      chunks.length = 0;
      reject(err);
    });
  });
}

export async function fromNodeRequest(
  req: IncomingMessage,
  options: BodyLimitOptions = {},
): Promise<AddonRequest> {
  const maxBodyBytes = resolveMaxBodyBytes(options);
  const url = parseHttpRequestTarget(req.url);
  if (hasDuplicateContentLengthHeader(req.rawHeaders)) {
    throw new InvalidContentLengthError(String(req.headers["content-length"]));
  }
  if (contentLengthExceedsLimit(req.headers, maxBodyBytes)) {
    throw new PayloadTooLargeError(maxBodyBytes);
  }
  const rawBody = await readBody(req, maxBodyBytes);
  return {
    method: req.method || "GET",
    path: url.pathname,
    headers: req.headers as Record<string, string | string[] | undefined>,
    query: url.searchParams,
    body: rawBody.length ? parseRequestBody(rawBody.toString()) : undefined,
    rawBody,
  };
}

export function writeNodeResponse(res: ServerResponse, addonResponse: AddonResponse): void {
  const encoded = encodeAddonResponseBody(
    addonResponse,
    (res as Partial<ServerResponse>).req?.method,
  );
  res.statusCode = addonResponse.status || 200;
  if (addonResponse.headers) {
    for (const [key, value] of Object.entries(addonResponse.headers)) {
      res.setHeader(key, value);
    }
  }

  if (encoded.json && !res.getHeader("content-type"))
    res.setHeader("content-type", "application/json");
  if (encoded.body === null) res.end();
  else res.end(encoded.body);
}

function setAddonHeaders(res: ServerResponse, addon: object): void {
  const { headers } = withResponseHeaders(addon, { status: res.statusCode });
  for (const [key, value] of Object.entries(headers ?? {})) res.setHeader(key, value);
}

export function createNodeHttpAddonServer(
  addon: Addon<unknown>,
  options: BodyLimitOptions & { readonly onError?: AddonErrorReporter } = {},
) {
  const maxBodyBytes = resolveMaxBodyBytes(options);

  return createServer(async (req, res) => {
    try {
      const id = requestIdIssuer(addon)?.(req.headers["request-id"]);
      if (id) res.setHeader("Request-Id", id);
      const addonRequest = await fromNodeRequest(req, { maxBodyBytes });
      if (id) Object.assign(addonRequest, { [requestId]: id });
      const addonResponse = await addon.handle(addonRequest);
      writeNodeResponse(res, addonResponse);
    } catch (e) {
      const tooLarge = isPayloadTooLargeError(e);
      if (
        tooLarge ||
        e instanceof InvalidContentLengthError ||
        e instanceof InvalidRequestTargetError
      ) {
        res.statusCode = tooLarge ? 413 : 400;
        res.setHeader("connection", "close");
        setAddonHeaders(res, addon);
        res.end(tooLarge ? "Payload Too Large" : "Bad Request", () => req.destroy());
        return;
      }
      reportAdapterError(options.onError, e, "node-http-adapter");
      res.statusCode = 500;
      setAddonHeaders(res, addon);
      res.end("Internal Server Error");
    }
  });
}
