import {
  createClockifyAesGcmTokenCodec,
  type ClockifyTokenCodec,
} from "../clockify/clockify-installation-store";
import type { AddonResponse } from "../shared/response";
import type { AddonRequest } from "../shared/request";
import { renderLinkDocument } from "../ui/component";
import { checked, rejected } from "../ui/forms";
import { AddonDefinitionError } from "./common";
import type { HandlerContext, HandlerResponse, Result } from "./handlers";
import type { OperationList, Uses } from "./policy";
import type { Services } from "./context";
import type { Router } from "./lifecycle";
import { answerFailure, type SentWrites } from "./failures";
import { response } from "./responses";
import type { Values } from "./settings";

/** The request header that carries a link credential from the link page to the add-on. */
export const LINK_HEADER = "x-addon-link";
/** A link that omits expiresIn stays valid for seven days. */
export const DEFAULT_LINK_EXPIRY_SECONDS = 604_800;
/** No page link stays valid for longer than 92 days, which is a quarter of a year. */
export const MAX_LINK_EXPIRY_SECONDS = 7_948_800;
const MIN_LINK_EXPIRY_SECONDS = 60;
const MAX_SUBJECT_LENGTH = 256;
const MAX_CREDENTIAL_LENGTH = 4096;
const LINK_CONTEXT = "clockify-addon-link:v1";

/** The query parameter that carries a feed link credential. A client can send `Authorization: Bearer <credential>` instead. */
export const FEED_KEY_PARAMETER = "key";

/** Create signed links to the add-on's public pages and feeds. */
export interface AddonLinks {
  /**
   * A URL that opens the link page for one subject. The credential is in the fragment. Use whole seconds from 60 to
   * `MAX_LINK_EXPIRY_SECONDS` for `expiresIn` and 1 to 256 characters for `subject`, or it throws.
   *
   * For a `feed` link the credential is in the `key` query parameter, the URL has no expiry, and it replaces the
   * subject's previous feed URL, which stops working. Omit `expiresIn` for a feed link.
   */
  url(
    id: string,
    options: { readonly subject: string; readonly expiresIn?: number },
  ): Promise<string>;
  /**
   * Stop every link that exists for the subject. A link that `url` makes later works. For a feed link, returns whether one
   * was active. The add-on does not keep its page links, so for these it always returns true.
   */
  revoke(id: string, options: { readonly subject: string }): Promise<boolean>;
}

/** What a link page handler can use. The Clockify client uses the installation token. */
export type LinkContext<U extends Uses = never, S = Values> = Pick<
  HandlerContext<U, S>,
  | "workspaceId"
  | "addonId"
  | "publicOrigin"
  | "request"
  | "clockify"
  | "settings"
  | "jobs"
  | "links"
  | "db"
  | "storage"
  | "now"
> & {
  /** The one subject that the link acts on. */
  readonly subject: string;
  /** When the link stops working, in milliseconds since the epoch. `Infinity` for a feed link, which works until revoked. */
  readonly expiresAt: number;
};

/**
 * A public page for people without a Clockify account, opened only through a signed link. With `feed: true` it is an
 * endpoint for another system instead: GET with the credential in the `key` query parameter or an `Authorization: Bearer`
 * header returns the handler's response as it is, for tools such as Excel or Power BI. With `submit`, a POST with the same
 * credential delivers something, such as the webhook of a CRM or a Slack command. The URL has no expiry, and
 * `ctx.links.revoke` or a new `ctx.links.url` for the same subject stops it.
 */
export type Link<U extends Uses = never, S = Values, Body = unknown> = OperationList<U> & {
  /** Serve the handler's response (JSON, CSV or other text) to a revocable credential, without a page. */
  readonly feed?: boolean;
  readonly path?: string;
  readonly title?: string;
  readonly scriptPath?: string;
  readonly stylePath?: string;
  /** Render the page content. Runs only for a valid, unexpired link to an active installation. */
  handler(ctx: LinkContext<U, S>): Result<HandlerResponse>;
  /** Validate a submission. Throw to reject it with HTTP 400. */
  readonly parseBody?: (input: unknown) => Body;
  /**
   * Handle a same-origin POST from the link page, or a POST of another system to a feed. `ctx.body` is the parsed JSON, or
   * the text of another body. In an Express application, the body parsers of the adapter's documentation give both.
   */
  submit?(ctx: LinkContext<U, S> & { readonly body: Body }): Result;
};

export interface LinkRoute {
  readonly id: string;
  readonly path: string;
  readonly spec: Link<Uses, Values>;
}

type Claims = {
  readonly id: string;
  readonly workspaceId: string;
  readonly addonId: string;
  readonly generation: string;
  readonly subject: string;
  readonly expiresAt: number;
  /** The feed credential's nonce. Only the subject's current nonce is accepted. */
  readonly nonce?: string;
  /** Which revocation of the subject a page link came after. The next one stops the link. Absent before the first one. */
  readonly revocation?: string;
};

function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_SUBJECT_LENGTH;
}

function parseClaims(plain: string): Claims | undefined {
  const value: unknown = JSON.parse(plain);
  if (typeof value !== "object" || value === null) return;
  const { v, l, w, a, g, s, e, n, r } = value as Record<string, unknown>;
  if (v !== 1 || !text(l) || !text(w) || !text(a) || !text(g) || !text(s)) return;
  if (typeof e !== "number" || !Number.isSafeInteger(e)) return;
  if (n !== undefined && !text(n)) return;
  if (r !== undefined && !text(r)) return;
  return {
    id: l,
    workspaceId: w,
    addonId: a,
    generation: g,
    subject: s,
    expiresAt: e,
    ...(n !== undefined && { nonce: n }),
    ...(r !== undefined && { revocation: r }),
  };
}

export function linkRoutes(links: Readonly<Record<string, Link<Uses, Values>>> = {}) {
  return Object.entries(links).map(([id, spec]): LinkRoute => {
    if (typeof spec.handler !== "function")
      throw new AddonDefinitionError(`Missing handler for link ${id}.`);
    if (spec.submit !== undefined && typeof spec.submit !== "function")
      throw new AddonDefinitionError(`Supply a submit function for link ${id}.`);
    if (spec.parseBody !== undefined && typeof spec.submit !== "function")
      throw new AddonDefinitionError(`Link ${id} declares parseBody without submit.`);
    if (spec.feed !== undefined && typeof spec.feed !== "boolean")
      throw new AddonDefinitionError(`Use true or false for feed of link ${id}.`);
    return { id, path: spec.path ?? "/links/" + id, spec };
  });
}

/**
 * Seal and open link credentials with the add-on's token codec, or a process key for memory storage.
 * AES-GCM authenticates every field. Web Crypto compares the authentication tag in constant time.
 */
export function linkCredentials(
  routes: readonly LinkRoute[],
  codec: ClockifyTokenCodec | undefined,
  durable: boolean,
  now: () => number,
) {
  if (routes.length && !codec && durable)
    throw new AddonDefinitionError("Signed links need the token codec of the SQL store.");
  let ephemeral: Promise<ClockifyTokenCodec> | undefined;
  const sealer = () =>
    codec
      ? Promise.resolve(codec)
      : (ephemeral ??= crypto.subtle
          .generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
          .then((key) => createClockifyAesGcmTokenCodec(key)));
  return {
    async seal(input: Omit<Claims, "expiresAt"> & { readonly expiresIn?: number }) {
      const route = routes.find((item) => item.id === input.id);
      if (!route) throw new AddonDefinitionError(`Unknown link ${input.id}.`);
      if (!text(input.subject))
        throw new TypeError(`Use a subject of 1 to ${MAX_SUBJECT_LENGTH} characters.`);
      if (route.spec.feed) {
        if (input.expiresIn !== undefined)
          throw new TypeError("A feed link works until it is revoked; omit expiresIn.");
        if (!text(input.nonce)) throw new TypeError("A feed link needs a nonce.");
        const { id, workspaceId, addonId, generation, subject, nonce } = input;
        const sealed = await (
          await sealer()
        ).encode(
          JSON.stringify({
            v: 1,
            l: id,
            w: workspaceId,
            a: addonId,
            g: generation,
            s: subject,
            e: 0,
            n: nonce,
          }),
          LINK_CONTEXT,
        );
        return route.path + "?" + FEED_KEY_PARAMETER + "=" + encodeURIComponent(sealed);
      }
      const seconds = input.expiresIn ?? DEFAULT_LINK_EXPIRY_SECONDS;
      if (
        !Number.isSafeInteger(seconds) ||
        seconds < MIN_LINK_EXPIRY_SECONDS ||
        seconds > MAX_LINK_EXPIRY_SECONDS
      )
        throw new RangeError(
          `Use whole seconds from ${MIN_LINK_EXPIRY_SECONDS} to ${MAX_LINK_EXPIRY_SECONDS} for expiresIn.`,
        );
      const { id, workspaceId, addonId, generation, subject, revocation } = input;
      const sealed = await (
        await sealer()
      ).encode(
        JSON.stringify({
          v: 1,
          l: id,
          w: workspaceId,
          a: addonId,
          g: generation,
          s: subject,
          e: now() + seconds * 1000,
          r: revocation,
        }),
        LINK_CONTEXT,
      );
      return route.path + "#link=" + encodeURIComponent(sealed);
    },
    async open(credential: string, id: string): Promise<Claims | undefined> {
      if (credential.length > MAX_CREDENTIAL_LENGTH) return;
      let claims: Claims | undefined;
      try {
        claims = parseClaims(await (await sealer()).decode(credential, LINK_CONTEXT));
      } catch {
        return;
      }
      if (!claims || claims.id !== id) return;
      const feed = routes.find((item) => item.id === id)?.spec.feed === true;
      if (feed || claims.nonce !== undefined)
        return feed && claims.nonce !== undefined && claims.expiresAt === 0
          ? { ...claims, expiresAt: Number.POSITIVE_INFINITY }
          : undefined;
      const time = now();
      if (claims.expiresAt <= time || claims.expiresAt - time > MAX_LINK_EXPIRY_SECONDS * 1000)
        return;
      return claims;
    },
  };
}

function header(request: AddonRequest, name: string) {
  const values = Object.entries(request.headers)
    .filter(([key]) => key.toLowerCase() === name)
    .flatMap(([, value]) => value ?? []);
  return values.length === 1 ? values[0] : values.length ? null : undefined;
}

function sameOrigin(request: AddonRequest, publicOrigin: string) {
  const origin = header(request, "origin");
  const site = header(request, "sec-fetch-site");
  if (site === null || origin === null || site?.toLowerCase() === "cross-site") return false;
  return origin === undefined ? site === "same-origin" : origin === publicOrigin;
}

const PRIVATE: Readonly<Record<string, string>> = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  vary: LINK_HEADER,
};

function confidential(answer: AddonResponse): AddonResponse {
  return { ...answer, headers: { ...answer.headers, ...PRIVATE } };
}

const FEED: Readonly<Record<string, string>> = { ...PRIVATE, vary: "authorization" };

function feedCredential(request: AddonRequest) {
  const authorization = header(request, "authorization");
  if (authorization === null) return;
  const bearer = authorization?.match(/^Bearer ([^\s]+)$/i)?.[1];
  const keys = request.query?.getAll(FEED_KEY_PARAMETER) ?? [];
  if (authorization !== undefined) return bearer && !keys.length ? bearer : undefined;
  return keys.length === 1 && keys[0] ? keys[0] : undefined;
}

/** Serve each link page: a static document without a credential, the content with one. Serve each feed to its current credential. */
export function registerLinks(router: Router, services: Services) {
  const { plan, publicOrigin, definition, linkContext, onError } = services;
  /** Run a handler and answer the Clockify failure that it lets through. */
  const answered = (
    request: AddonRequest,
    writes: SentWrites,
    run: () => Result,
    format: "default" | "json" = "default",
  ) =>
    response(checked(run), format).catch((error: unknown) =>
      answerFailure(error, request, { token: "installation" }, writes, onError),
    );
  for (const route of plan.links) {
    const { path, spec } = route;
    const { submit, parseBody } = spec;
    /** Run submit with the checked body, or answer HTTP 400. */
    const submitted = (request: AddonRequest, ctx: LinkContext<Uses>, writes: SentWrites) => {
      let body: unknown = request.body;
      if (parseBody) {
        try {
          body = parseBody(body);
        } catch (error) {
          return response(rejected(error), "json");
        }
      }
      return answered(request, writes, () => submit!({ ...ctx, body }), "json");
    };
    if (spec.feed) {
      for (const method of submit ? (["GET", "POST"] as const) : (["GET"] as const))
        router.registerHandler(path, method, async (request) => {
          const credential = feedCredential(request);
          const writes = { count: 0, saved: 0 };
          const ctx = credential && (await linkContext(request, route, credential, writes));
          if (!ctx) return { status: 401, headers: FEED };
          const answer = await (method === "POST"
            ? submitted(request, ctx, writes)
            : answered(request, writes, () => spec.handler(ctx)));
          return { ...answer, headers: { ...answer.headers, ...FEED } };
        });
      continue;
    }
    const authorized = (request: AddonRequest, writes: SentWrites) => {
      const credential = header(request, LINK_HEADER);
      return credential ? linkContext(request, route, credential, writes) : undefined;
    };
    router.registerHandler(path, "GET", async (request) => {
      if (header(request, LINK_HEADER) === undefined)
        return renderLinkDocument({
          title: spec.title ?? definition.name,
          scriptPath: spec.scriptPath,
          stylePath: spec.stylePath,
        });
      const writes = { count: 0, saved: 0 };
      const ctx = await authorized(request, writes);
      return ctx
        ? confidential(await answered(request, writes, () => spec.handler(ctx)))
        : { status: 401, headers: PRIVATE };
    });
    if (!submit) continue;
    router.registerHandler(path, "POST", async (request) => {
      if (!sameOrigin(request, publicOrigin)) return { status: 403, headers: PRIVATE };
      const writes = { count: 0, saved: 0 };
      const ctx = await authorized(request, writes);
      return ctx
        ? confidential(await submitted(request, ctx, writes))
        : { status: 401, headers: PRIVATE };
    });
  }
}
