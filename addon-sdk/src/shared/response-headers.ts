import { encodeAddonResponseBody, type AddonResponse } from "./response";

const addHeaders = Symbol.for("@apet97/clockify-addon-sdk/response-headers");

const HSTS_MAX_AGE_SECONDS = 31_536_000;

type AddHeaders = (response: AddonResponse) => AddonResponse;

/** Send HSTS for one year, the Marketplace minimum, on every response of the host, including an answer that an adapter or runtime makes without calling handle(), when its public origin uses HTTPS. */
export function addStrictTransportSecurity(host: object, origin: string): void {
  const add: AddHeaders = (response) => ({
    ...response,
    headers: {
      ...response.headers,
      "strict-transport-security": `max-age=${HSTS_MAX_AGE_SECONDS}`,
    },
  });
  if (origin.startsWith("https:")) Object.assign(host, { [addHeaders]: add });
}

/** Return the response with the headers that the host adds to every response. */
export function withResponseHeaders(host: object, response: AddonResponse): AddonResponse {
  return (host as { readonly [addHeaders]?: AddHeaders })[addHeaders]?.(response) ?? response;
}

export function toFetchResponse(response: AddonResponse, method: string): Response {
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
