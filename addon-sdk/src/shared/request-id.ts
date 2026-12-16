export const requestId = Symbol.for("@apet97/clockify-addon-sdk/request-id");

type Issuer = (incoming: unknown) => string;

export function requestIdIssuer(host: object) {
  return (host as { readonly [requestId]?: Issuer })[requestId];
}
