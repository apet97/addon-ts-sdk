import { verifyClockifyToken } from "../clockify/clockify-request-verifiers";
import {
  ClockifyHeaders,
  ClockifyQueryParams,
  isClockifyAdminRole,
} from "../clockify/clockify-request-wire";
import type { AddonRequest } from "../shared/request";
import { checked, rejected } from "../ui/forms";
import { queryObject, readBody, readQuery, windowOfDays } from "./inputs";
import type { QueryValue } from "./handlers";
import { assetTypes } from "./compile";
import type { Services } from "./context";
import { json, response, type HandlerResult, type Result } from "./responses";
import { isClockifyNotFound } from "../clockify115/failures";
import { inputRefusalOf } from "../clockify115/input-refusal";
import type { Router } from "./lifecycle";

function headers(request: AddonRequest, name: string) {
  return Object.entries(request.headers)
    .filter(([key]) => key.toLowerCase() === name.toLowerCase())
    .flatMap(([, value]) => value ?? []);
}

async function viewer(request: AddonRequest, subroute: boolean, { env }: Services) {
  const tokens = request.query?.getAll(ClockifyQueryParams.AUTH_TOKEN) ?? [];
  if (subroute) {
    tokens.push(...headers(request, ClockifyHeaders.ADDON_TOKEN));
    if (!tokens.length) return env.verifySession?.(request);
  }
  return tokens.length === 1 ? tokens[0] : undefined;
}

/** Whether the request carries any credential a viewer or session check could read. */
function credentials(request: AddonRequest): boolean {
  return (
    (request.query?.getAll(ClockifyQueryParams.AUTH_TOKEN).length ?? 0) > 0 ||
    [ClockifyHeaders.ADDON_TOKEN, "authorization", "cookie"].some(
      (name) => headers(request, name).length > 0,
    )
  );
}

function sameOrigin(request: AddonRequest, publicOrigin: string, method: "POST" | "GET") {
  const origins = headers(request, "origin");
  const sites = headers(request, "sec-fetch-site");
  if (
    sites.length > 1 ||
    sites.some((site) => site.includes(",") || site.toLowerCase() === "cross-site")
  )
    return false;
  if (origins.length) return origins.length === 1 && origins[0] === publicOrigin;
  return method === "GET" && sites[0] === "same-origin";
}

/**
 * Run a view, action or page handler. A Clockify read or write it lets fail because a record does
 * not exist answers 404 `{ "error": … }`: Clockify answers HTTP 404, or HTTP 400 code 501 such as
 * "Project doesn't belong to Workspace" for an unknown or malformed ID. A write that the client did not send, because
 * Clockify is known to refuse its input, answers 400 with Clockify's message.
 */
async function answered(run: () => Result): Promise<HandlerResult> {
  try {
    return await checked(run);
  } catch (error) {
    const refusal = inputRefusalOf(error);
    if (refusal !== undefined) return json({ error: refusal }, 400);
    if (await isClockifyNotFound(error))
      return json({ error: "Clockify has no record with that ID." }, 404);
    throw error;
  }
}

export function registerPages(router: Router, services: Services) {
  const { plan, context, publicOrigin, verification, verifyOrigins, stores } = services;
  for (const [path, { type, body }] of Object.entries(services.definition.assets ?? {})) {
    router.registerHandler(path, "GET", () => ({
      status: 200,
      body,
      headers: {
        "content-type": assetTypes[type],
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        ...(type === "svg" && {
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        }),
      },
    }));
  }
  for (const { method, path, admin, subroute, spec } of plan.pages) {
    router.registerHandler(path, method, async (request) => {
      // A request with no credential at all is unauthenticated (401) whatever its origin headers say;
      // one with a credential from another origin, or without same-origin metadata, is refused (403).
      if (subroute && !sameOrigin(request, publicOrigin, method))
        return { status: credentials(request) ? 403 : 401 };
      const token = await viewer(request, subroute, services);
      if (!token) return { status: 401 };
      const result = await verifyClockifyToken(verification.parser, token, {
        ...verification,
        requireExpiration: true,
      });
      if (!result.ok || !verifyOrigins(result.claims, request)) return { status: 401 };
      const { workspaceId, addonId, user, workspaceRole } = result.claims;
      if (!workspaceId || !addonId || !user?.trim() || !workspaceRole?.trim())
        return { status: 401 };
      if (admin && !isClockifyAdminRole(workspaceRole)) return { status: 403 };
      if ((await stores.installations.getStatus(workspaceId, addonId)) !== "ACTIVE")
        return { status: 403 };
      const ctx = await context(request, { ...result.claims, workspaceId, addonId }, spec, {
        viewer: token,
      });
      let body = request.body;
      let query: Readonly<Record<string, QueryValue | undefined>>;
      try {
        if (spec.parseBody) body = spec.parseBody(body);
        else if (spec.body) body = readBody(spec.body, body);
        query = spec.query ? readQuery(spec.query, request.query) : queryObject(request.query);
      } catch (error) {
        return response(rejected(error));
      }
      const zone = result.claims.timezone;
      const timeZone = typeof zone === "string" && zone.trim() ? zone.trim() : "UTC";
      // The peer stays behind a lazy import, so a Worker bundle without it still starts.
      const dates = await import("@apet97/clockify115-sdk/dates").catch(() => undefined);
      return response(
        answered(() =>
          spec.handler({
            ...ctx,
            userId: user,
            body,
            query,
            params: request.params ?? {},
            timeZone,
            days(from: string, to?: string, other = timeZone) {
              if (!dates) throw new Error("ctx.days needs @apet97/clockify115-sdk installed.");
              return windowOfDays(dates.startOfDayIn, from, to, other);
            },
          }),
        ),
        subroute ? "json" : "default",
      );
    });
  }
}
