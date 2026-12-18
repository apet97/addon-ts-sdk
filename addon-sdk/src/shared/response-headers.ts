import type { AddonResponse } from "./response";

const addHeaders = Symbol.for("@apet97/clockify-addon-sdk/response-headers");

type AddHeaders = (response: AddonResponse) => AddonResponse;

/** Add headers to every response of the host, including an answer that an adapter makes without calling handle(). */
export function addResponseHeaders(host: object, add: AddHeaders): void {
  Object.assign(host, { [addHeaders]: add });
}

/** Return the response with the headers that the host adds to every response. */
export function withResponseHeaders(host: object, response: AddonResponse): AddonResponse {
  return (host as { readonly [addHeaders]?: AddHeaders })[addHeaders]?.(response) ?? response;
}
