import { InvalidRequestTargetError, parseHttpRequestTarget } from "./request-target";
import { Addon, AddonErrorReporter, reportAddonError } from "../shared/addon";
import { AddonRequest } from "../shared/request";
import { AddonResponse, encodeAddonResponseBody } from "../shared/response";
import {
  BodyLimitOptions,
  PayloadTooLargeError,
  parseContentLength,
  resolveMaxBodyBytes,
} from "./body-limit";

async function readFetchBody(request: Request, maxBodyBytes: number): Promise<Uint8Array> {
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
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

function isHeaderValueArray(value: string | readonly string[]): value is readonly string[] {
  return Array.isArray(value);
}

export async function handleFetchRequest(
  addon: Addon<unknown>,
  request: Request,
  options: BodyLimitOptions & { readonly onError?: AddonErrorReporter } = {},
): Promise<Response> {
  const maxBodyBytes = resolveMaxBodyBytes(options);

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

      if (contentLength !== null && contentLength.includes(",")) {
        return new Response(request.method === "HEAD" ? null : "Bad Request", { status: 400 });
      }
      if ((parseContentLength(contentLength) ?? 0) > maxBodyBytes) {
        throw new PayloadTooLargeError(maxBodyBytes);
      }

      if (request.body && request.method !== "GET" && request.method !== "HEAD") {
        rawBody = await readFetchBody(request, maxBodyBytes);
        if (rawBody.length > 0) {
          const text = new TextDecoder().decode(rawBody);
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
        }
      }
    } catch (e) {
      if (e instanceof PayloadTooLargeError) {
        return new Response(request.method === "HEAD" ? null : "Payload Too Large", {
          status: 413,
        });
      }
      return new Response(request.method === "HEAD" ? null : "Bad Request", { status: 400 });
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

    const response: AddonResponse = await addon.handle(addonRequest);

    const responseHeaders = new Headers();
    if (response.headers) {
      for (const [key, value] of Object.entries(response.headers)) {
        if (isHeaderValueArray(value)) {
          for (const item of value) {
            responseHeaders.append(key, item);
          }
        } else {
          responseHeaders.set(key, value);
        }
      }
    }

    const encoded = encodeAddonResponseBody(response, request.method);
    if (encoded.json && !responseHeaders.has("content-type"))
      responseHeaders.set("content-type", "application/json");
    return new Response(encoded.body as BodyInit | null, {
      status: response.status || 200,
      headers: responseHeaders,
    });
  } catch (e) {
    if (e instanceof InvalidRequestTargetError)
      return new Response(request.method === "HEAD" ? null : "Bad Request", { status: 400 });
    reportAddonError(options.onError, e, {
      source: "fetch-adapter",
    });
    return new Response(request.method === "HEAD" ? null : "Internal Server Error", {
      status: 500,
    });
  }
}
