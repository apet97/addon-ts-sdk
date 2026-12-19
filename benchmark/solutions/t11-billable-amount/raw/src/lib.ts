// A minimal Clockify add-on server on Node's standard library: signed-request checks,
// installation storage, views and a paging, 429-aware API client.
import { createServer, type IncomingMessage } from "node:http";
import { verify } from "node:crypto";

export type Claims = Record<string, unknown> & {
  workspaceId: string;
  user?: string;
  workspaceRole?: string;
  timezone?: string;
  backendUrl?: string;
};
export type Reply = {
  status?: number;
  json?: unknown;
  text?: string;
  type?: string;
};
export type Viewer = {
  claims: Claims;
  token: string;
  api: Api;
  query: URLSearchParams;
  body: unknown;
};

const publicKey = process.env.CLOCKIFY_PUBLIC_KEY ?? "";
export const installations = new Map<
  string,
  { token: string; apiUrl: string }
>();
export const settings = new Map<string, Record<string, unknown>>();

export function claimsOf(
  token: string | null | undefined,
  key: string,
): Claims | undefined {
  if (!token) return;
  const [header, payload, signature] = token.split(".");
  if (!header || !payload || !signature) return;
  try {
    const ok = verify(
      "RSA-SHA256",
      Buffer.from(`${header}.${payload}`),
      publicKey,
      Buffer.from(signature, "base64url"),
    );
    if (!ok) return;
    const claims = JSON.parse(
      Buffer.from(payload, "base64url").toString(),
    ) as Claims;
    if (
      claims.iss !== "clockify" ||
      claims.sub !== key ||
      (typeof claims.exp === "number" && claims.exp * 1000 < Date.now())
    )
      return;
    return claims;
  } catch {
    return;
  }
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class Api {
  constructor(
    readonly base: string,
    readonly token: string,
    readonly workspaceId: string,
  ) {}
  async request(method: string, path: string, body?: unknown): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(
        this.base + path.replace("{ws}", `/workspaces/${this.workspaceId}`),
        {
          method,
          headers: {
            "x-addon-token": this.token,
            "content-type": "application/json",
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        },
      );
      if (response.status === 429 && attempt < 8) {
        await sleep(Number(response.headers.get("retry-after") ?? 1) * 1000);
        continue;
      }
      const text = await response.text();
      if (!response.ok)
        throw Object.assign(
          new Error(`${method} ${path}: ${response.status} ${text}`),
          { status: response.status },
        );
      return text ? JSON.parse(text) : undefined;
    }
  }
  async all(path: string): Promise<any[]> {
    const rows: any[] = [];
    for (let page = 1; ; page++) {
      const batch = await this.request(
        "GET",
        `${path}${path.includes("?") ? "&" : "?"}page=${page}&page-size=50`,
      );
      rows.push(...batch);
      if (batch.length < 50) return rows;
    }
  }
  /** One user's entries; the twin cannot filter every range, so fall back to the full list. */
  async userEntries(userId: string, range: string) {
    try {
      return await this.all(`{ws}/user/${userId}/time-entries?${range}`);
    } catch (error) {
      if ((error as { status?: number }).status !== 501) throw error;
      return this.all(`{ws}/user/${userId}/time-entries`);
    }
  }
  /** Finished entries of every user that start in [from, until). */
  async entries(from: number, until: number) {
    const users = await this.all("{ws}/users");
    const range = `start=${new Date(from).toISOString()}&end=${new Date(until).toISOString()}`;
    const rows = [];
    for (const user of users)
      for (const row of await this.userEntries(user.id, range))
        rows.push({ ...row, userId: user.id });
    return rows.filter((row) => {
      const start = Date.parse(row.timeInterval.start);
      return row.timeInterval.end && start >= from && start < until;
    });
  }
}

export const seconds = (row: any) =>
  (Date.parse(row.timeInterval.end) - Date.parse(row.timeInterval.start)) /
  1000;
export const round = (value: number, places = 2) =>
  Math.round((value + Number.EPSILON) * 10 ** places) / 10 ** places;
export const dayRange = (start: string | null, end: string | null) => {
  if (
    !start ||
    !end ||
    !/^\d{4}-\d{2}-\d{2}$/.test(start) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(end)
  )
    return;
  return [
    Date.parse(`${start}T00:00:00Z`),
    Date.parse(`${end}T00:00:00Z`) + 86_400_000,
  ] as const;
};

function read(request: IncomingMessage): Promise<string> {
  return new Promise((done) => {
    let data = "";
    request.on("data", (chunk) => (data += chunk)).on("end", () => done(data));
  });
}

export function start(options: {
  manifest: (base: string) => Record<string, unknown> & { key: string };
  views: Record<string, (viewer: Viewer) => Promise<Reply> | Reply>;
  onSettings?: (workspaceId: string) => void;
}) {
  const port = Number(process.env.PORT ?? 8080);
  const base = process.env.ADDON_BASE_URL ?? `http://127.0.0.1:${port}`;
  const manifest = options.manifest(base);
  createServer(async (request, response) => {
    const send = ({ status = 200, json, text, type }: Reply) => {
      response.writeHead(status, {
        "content-type":
          type ?? (json !== undefined ? "application/json" : "text/plain"),
      });
      response.end(json !== undefined ? JSON.stringify(json) : (text ?? ""));
    };
    try {
      const url = new URL(request.url ?? "/", base);
      const raw = await read(request);
      if (request.method === "GET" && url.pathname === "/manifest")
        return send({ json: manifest });
      if (url.pathname.startsWith("/lifecycle/")) {
        const claims = claimsOf(
          request.headers["x-addon-lifecycle-token"] as string,
          manifest.key,
        );
        if (!claims) return send({ status: 401 });
        const body = JSON.parse(raw || "{}");
        if (url.pathname === "/lifecycle/installed")
          installations.set(claims.workspaceId, {
            token: body.authToken,
            apiUrl: body.apiUrl,
          });
        if (url.pathname === "/lifecycle/deleted") {
          installations.delete(claims.workspaceId);
          settings.delete(claims.workspaceId);
        }
        if (url.pathname === "/lifecycle/settings") {
          settings.set(
            claims.workspaceId,
            Object.fromEntries(
              body.settings.map((item: any) => [item.id, item.value]),
            ),
          );
          options.onSettings?.(claims.workspaceId);
        }
        return send({ status: 200 });
      }
      if (url.pathname === "/")
        return send({
          text: "<!doctype html><title>Add-on</title>",
          type: "text/html",
        });
      const view = options.views[`${request.method} ${url.pathname}`];
      if (!view) return send({ status: 404 });
      const token = request.headers["x-addon-token"] as string;
      const claims = claimsOf(token, manifest.key);
      if (!claims?.backendUrl)
        return send({ status: 401, json: { message: "Invalid token" } });
      const api = new Api(claims.backendUrl, token, claims.workspaceId);
      send(
        await view({
          claims,
          token,
          api,
          query: url.searchParams,
          body: raw ? JSON.parse(raw) : undefined,
        }),
      );
    } catch (error) {
      console.error(error);
      send({ status: 500, json: { message: "Internal error" } });
    }
  }).listen(port, "127.0.0.1");
}

export function baseManifest(
  base: string,
  key: string,
  scopes: string[],
  extra: Record<string, unknown> = {},
) {
  return {
    schemaVersion: "1.3",
    key,
    name: key,
    baseUrl: base,
    minimalSubscriptionPlan: "ALL",
    scopes,
    components: [
      { type: "sidebar", accessLevel: "EVERYONE", path: "/", label: key },
    ],
    lifecycle: [
      { type: "INSTALLED", path: "/lifecycle/installed" },
      { type: "DELETED", path: "/lifecycle/deleted" },
      { type: "SETTINGS_UPDATED", path: "/lifecycle/settings" },
    ],
    webhooks: [],
    ...extra,
  };
}
