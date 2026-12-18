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
import { response } from "./responses";
import type { Values } from "./settings";

/** The request header that carries a link credential from the link page to the add-on. */
export const LINK_HEADER = "x-addon-link";
/** A link that omits expiresIn stays valid for seven days. */
export const DEFAULT_LINK_EXPIRY_SECONDS = 604_800;
/** No link stays valid for longer than 30 days. */
export const MAX_LINK_EXPIRY_SECONDS = 2_592_000;
const MIN_LINK_EXPIRY_SECONDS = 60;
const MAX_SUBJECT_LENGTH = 256;
const MAX_CREDENTIAL_LENGTH = 4096;
const LINK_CONTEXT = "clockify-addon-link:v1";

/** Create signed links to the add-on's public pages. */
export interface AddonLinks {
  /** A URL that opens the link page for one subject. The credential is in the fragment. Use whole seconds from 60 to `MAX_LINK_EXPIRY_SECONDS` for `expiresIn` and 1 to 256 characters for `subject`, or it throws. */
  url(
    id: string,
    options: { readonly subject: string; readonly expiresIn?: number },
  ): Promise<string>;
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
> & {
  /** The one subject that the link acts on. */
  readonly subject: string;
  /** When the link stops working, in milliseconds since the epoch. */
  readonly expiresAt: number;
};

/** A public page for people without a Clockify account, opened only through a signed link. */
export type Link<U extends Uses = never, S = Values, Body = unknown> = OperationList<U> & {
  readonly path?: string;
  readonly title?: string;
  readonly scriptPath?: string;
  readonly stylePath?: string;
  /** Render the page content. Runs only for a valid, unexpired link to an active installation. */
  handler(ctx: LinkContext<U, S>): Result<HandlerResponse>;
  /** Validate a submission. Throw to reject it with HTTP 400. */
  readonly parseBody?: (input: unknown) => Body;
  /** Handle a same-origin POST from the link page. */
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
};

function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_SUBJECT_LENGTH;
}

function parseClaims(plain: string): Claims | undefined {
  const value: unknown = JSON.parse(plain);
  if (typeof value !== "object" || value === null) return;
  const { v, l, w, a, g, s, e } = value as Record<string, unknown>;
  if (v !== 1 || !text(l) || !text(w) || !text(a) || !text(g) || !text(s)) return;
  if (typeof e !== "number" || !Number.isSafeInteger(e)) return;
  return { id: l, workspaceId: w, addonId: a, generation: g, subject: s, expiresAt: e };
}

export function linkRoutes(links: Readonly<Record<string, Link<Uses, Values>>> = {}) {
  return Object.entries(links).map(([id, spec]): LinkRoute => {
    if (typeof spec.handler !== "function")
      throw new AddonDefinitionError(`Missing handler for link ${id}.`);
    if (spec.submit !== undefined && typeof spec.submit !== "function")
      throw new AddonDefinitionError(`Supply a submit function for link ${id}.`);
    if (spec.parseBody !== undefined && typeof spec.submit !== "function")
      throw new AddonDefinitionError(`Link ${id} declares parseBody without submit.`);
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
      const seconds = input.expiresIn ?? DEFAULT_LINK_EXPIRY_SECONDS;
      if (
        !Number.isSafeInteger(seconds) ||
        seconds < MIN_LINK_EXPIRY_SECONDS ||
        seconds > MAX_LINK_EXPIRY_SECONDS
      )
        throw new RangeError(
          `Use whole seconds from ${MIN_LINK_EXPIRY_SECONDS} to ${MAX_LINK_EXPIRY_SECONDS} for expiresIn.`,
        );
      if (!text(input.subject))
        throw new TypeError(`Use a subject of 1 to ${MAX_SUBJECT_LENGTH} characters.`);
      const { id, workspaceId, addonId, generation, subject } = input;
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
      const time = now();
      if (
        !claims ||
        claims.id !== id ||
        claims.expiresAt <= time ||
        claims.expiresAt - time > MAX_LINK_EXPIRY_SECONDS * 1000
      )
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

async function reply(result: Result, format: "default" | "json"): Promise<AddonResponse> {
  const answer = await response(result, format);
  return { ...answer, headers: { ...answer.headers, ...PRIVATE } };
}

/** Serve each link page: a static document without a credential, the content with one. */
export function registerLinks(router: Router, services: Services) {
  const { plan, publicOrigin, definition, linkContext } = services;
  for (const route of plan.links) {
    const { path, spec } = route;
    const authorized = (request: AddonRequest) => {
      const credential = header(request, LINK_HEADER);
      return credential ? linkContext(request, route, credential) : undefined;
    };
    router.registerHandler(path, "GET", async (request) => {
      if (header(request, LINK_HEADER) === undefined)
        return renderLinkDocument({
          title: spec.title ?? definition.name,
          scriptPath: spec.scriptPath,
          stylePath: spec.stylePath,
        });
      const ctx = await authorized(request);
      return ctx ? reply(spec.handler(ctx), "default") : { status: 401, headers: PRIVATE };
    });
    const submit = spec.submit;
    if (!submit) continue;
    router.registerHandler(path, "POST", async (request) => {
      if (!sameOrigin(request, publicOrigin)) return { status: 403, headers: PRIVATE };
      const ctx = await authorized(request);
      if (!ctx) return { status: 401, headers: PRIVATE };
      let body: unknown = request.body;
      if (spec.parseBody) {
        try {
          body = spec.parseBody(body);
        } catch (error) {
          return reply(rejected(error), "json");
        }
      }
      return reply(
        checked(() => submit({ ...ctx, body })),
        "json",
      );
    });
  }
}
