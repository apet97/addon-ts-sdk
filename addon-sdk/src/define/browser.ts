import { verifyClockifyToken } from "../clockify/clockify-request-verifiers";
import {
  ClockifyHeaders,
  ClockifyQueryParams,
  isClockifyAdminRole,
} from "../clockify/clockify-request-wire";
import { once } from "../shared/once";
import type { AddonRequest } from "../shared/request";
import { checked, rejected } from "../ui/forms";
import { queryObject, readBody, readQuery, windowOfDays } from "./inputs";
import type { QueryValue } from "./handlers";
import { assetTypes } from "./compile";
import type { Services } from "./context";
import { answerFailure, failedPage } from "./failures";
import { requestTime } from "./request-time";
import { HttpError, json, response } from "./responses";
import type { Router } from "./lifecycle";
import type { ComponentDocument } from "../ui/component";

// The peer stays behind a lazy import, so a Worker bundle without it still starts.
const loadDates = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/dates"));

function headers(request: AddonRequest, name: string) {
  return Object.entries(request.headers)
    .filter(([key]) => key.toLowerCase() === name.toLowerCase())
    .flatMap(([, value]) => value ?? []);
}

async function viewer(
  request: AddonRequest,
  scripted: boolean,
  subroute: boolean,
  { env }: Services,
) {
  const tokens = request.query?.getAll(ClockifyQueryParams.AUTH_TOKEN) ?? [];
  if (scripted) {
    tokens.push(...headers(request, ClockifyHeaders.ADDON_TOKEN));
    if (subroute && !tokens.length) return env.verifySession?.(request);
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

export function registerPages(router: Router, services: Services) {
  const { plan, context, publicOrigin, verification, verifyOrigins, stores, onError } = services;
  const stylePath = Object.entries(services.definition.assets ?? {}).find(
    ([, { type }]) => type === "style",
  )?.[0];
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
      // The page script reads its own page again with the token in the header, as it calls a view.
      const scripted = subroute || headers(request, ClockifyHeaders.ADDON_TOKEN).length > 0;
      if (scripted && !sameOrigin(request, publicOrigin, method))
        return { status: credentials(request) ? 403 : 401 };
      // A person who opens the page sees this answer in Clockify's frame. The page script has its own words for a 401.
      const page = {
        title: (spec as { label?: string }).label ?? services.definition.name,
        parentOrigin: services.parentOrigin,
        stylePath,
      };
      const refuse = (status: number, message: string, look?: Pick<ComponentDocument, "theme">) =>
        !scripted
          ? failedPage({ ...page, ...look }, status, message)
          : status === 401
            ? { status }
            : response(json({ error: message }, status));
      const unverified =
        "Your session expired or could not be checked. Open the page again in Clockify.";
      const token = await viewer(request, scripted, subroute, services);
      if (!token) return refuse(401, unverified);
      const result = await verifyClockifyToken(verification.parser, token, {
        ...verification,
        requireExpiration: true,
      });
      if (!result.ok || !verifyOrigins(result.claims, request)) return refuse(401, unverified);
      const { workspaceId, addonId, user, workspaceRole, theme } = result.claims;
      const look = { theme };
      if (!workspaceId || !addonId || !user?.trim() || !workspaceRole?.trim())
        return refuse(401, unverified, look);
      if (admin && !isClockifyAdminRole(workspaceRole))
        return refuse(403, "Only an owner or admin of the workspace can use this.", look);
      if ((await stores.installations.getStatus(workspaceId, addonId)) !== "ACTIVE")
        return refuse(
          403,
          "The add-on is not active in this workspace. Ask a workspace admin.",
          look,
        );
      const writes = { count: 0, saved: 0 };
      const ctx = await context(request, { ...result.claims, workspaceId, addonId }, spec, {
        viewer: token,
        writes,
        time: requestTime("person", request),
        route: path,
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
      const dates = await loadDates().catch(() => undefined);
      const run = () =>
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
        });
      try {
        return subroute
          ? await response(checked(run, scripted), "json")
          : await response(checked(run, scripted), "default", services.parentOrigin);
      } catch (error) {
        if (!scripted && error instanceof HttpError)
          return refuse(error.status, error.message, look);
        return answerFailure(
          error,
          request,
          { token: "viewer", ...(!scripted && { page: { ...page, ...look } }) },
          writes,
          onError,
        );
      }
    });
  }
}
