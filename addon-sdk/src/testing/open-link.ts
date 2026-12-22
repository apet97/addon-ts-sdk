import { LINK_HEADER } from "../define/links";

/**
 * Open a link of `ctx.links.url` as the browser of a person without an account does. The script of the page takes the
 * credential from the fragment and sends it in a header: to get the content, or with `form` to send the form of the page.
 */
export function openLink(
  send: (request: Request) => Promise<Response>,
  baseUrl: string,
  link: string,
  form?: object,
): Promise<Response> {
  const url = new URL(link);
  const { origin } = url;
  const own = new URL(baseUrl).origin;
  // The link holds a credential, so the message does not repeat it.
  if (origin !== own)
    throw new TypeError(`This link leads to ${origin}, and the add-on is at ${own}.`);
  const credential = new URLSearchParams(url.hash.slice(1)).get("link") ?? "";
  url.hash = "";
  return send(
    new Request(url, {
      headers: {
        [LINK_HEADER]: credential,
        ...(form && { origin, "content-type": "application/json" }),
      },
      ...(form && { method: "POST", body: JSON.stringify(form) }),
    }),
  );
}
