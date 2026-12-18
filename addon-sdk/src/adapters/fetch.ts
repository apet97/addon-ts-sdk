import { parseRequestBody } from "./request-body";
import { InvalidRequestTargetError, parseHttpRequestTarget } from "./request-target";
import { Addon, AddonErrorReporter } from "../shared/addon";
import { reportAdapterError } from "./report";
import { requestId, requestIdIssuer } from "../shared/request-id";
import { AddonRequest } from "../shared/request";
import { AddonResponse, encodeAddonResponseBody } from "../shared/response";
import { withResponseHeaders } from "../shared/response-headers";
import {
  BodyLimitOptions,
  PayloadTooLargeError,
  parseContentLength,
  resolveMaxBodyBytes,
} from "./body-limit";

async function readFetchBody(
  stream: ReadableStream<Uint8Array>,
  maxBodyBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total <= maxBodyBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.byteLength) continue;
      total += value.byteLength;
      if (total > maxBodyBytes) {
        const cancel = async () => reader.cancel();
        void cancel().catch(() => undefined);
        throw new PayloadTooLargeError(maxBodyBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function toFetchResponse(response: AddonResponse, method: string): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(response.headers ?? {})) {
    if (typeof value === "string") headers.set(key, value);
    else for (const item of value) headers.append(key, item);
  }
  const encoded = encodeAddonResponseBody(response, method);
  if (encoded.json && !headers.has("content-type")) headers.set("content-type", "application/json");
  return new Response(encoded.body as BodyInit | null, {
    status: response.status || 200,
    headers,
  });
}

export async function handleFetchRequest(
  addon: Addon<unknown>,
  request: Request,
  options: BodyLimitOptions & { readonly onError?: AddonErrorReporter } = {},
): Promise<Response> {
  const maxBodyBytes = resolveMaxBodyBytes(options);
  const id = requestIdIssuer(addon)?.(request.headers.get("request-id"));
  const failure = (status: number, message: string) =>
    toFetchResponse(
      withResponseHeaders(addon, {
        status,
        headers: id ? { "Request-Id": id } : undefined,
        body: message,
      }),
      request.method,
    );

  try {
    const rawTarget = /^[a-z][a-z\d+.-]*:\/\/[^/?#\\]+([\s\S]*)$/i.exec(request.url)?.[1];
    if (rawTarget === undefined) throw new InvalidRequestTargetError("");
    const url = parseHttpRequestTarget(
      rawTarget.startsWith("?") ? "/" + rawTarget : rawTarget || "/",
    );

    let rawBody: Uint8Array | undefined = undefined;
    let body: unknown = undefined;

    try {
      const contentLength = request.headers.get("content-length");

      if ((parseContentLength(contentLength) ?? 0) > maxBodyBytes) {
        throw new PayloadTooLargeError(maxBodyBytes);
      }

      if (request.body && request.method !== "GET" && request.method !== "HEAD") {
        rawBody = await readFetchBody(request.body, maxBodyBytes);
        if (rawBody.length) body = parseRequestBody(new TextDecoder().decode(rawBody));
      }
    } catch (e) {
      if (e instanceof PayloadTooLargeError) {
        return failure(413, "Payload Too Large");
      }
      return failure(400, "Bad Request");
    }

    const headers: Record<string, string> = Object.create(null);
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });

    const addonRequest: AddonRequest = {
      method: request.method,
      path: url.pathname,
      headers,
      query: url.searchParams,
      body,
      rawBody,
    };

    if (id) Object.assign(addonRequest, { [requestId]: id });
    return toFetchResponse(await addon.handle(addonRequest), request.method);
  } catch (e) {
    if (e instanceof InvalidRequestTargetError) return failure(400, "Bad Request");
    reportAdapterError(options.onError, e, "fetch-adapter");
    return failure(500, "Internal Server Error");
  }
}
