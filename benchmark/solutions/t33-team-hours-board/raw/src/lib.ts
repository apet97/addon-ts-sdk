// Minimal Clockify add-on plumbing on Node's standard library: token checks, storage, API calls.
import { createVerify } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { join } from "node:path";

export type Claims = Record<string, any>;

export function verifyToken(
  token: string | undefined | null,
  key: string,
): Claims | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString());
    if (header.alg !== "RS256") return null;
    const verifier = createVerify("RSA-SHA256");
    verifier.update(parts[0] + "." + parts[1]);
    if (
      !verifier.verify(
        process.env.CLOCKIFY_PUBLIC_KEY ?? "",
        Buffer.from(parts[2], "base64url"),
      )
    )
      return null;
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString());
    if (
      claims.iss !== "clockify" ||
      claims.type !== "addon" ||
      claims.sub !== key
    )
      return null;
    if (typeof claims.exp === "number" && claims.exp * 1000 < Date.now())
      return null;
    return claims;
  } catch {
    return null;
  }
}

const dataDir = process.env.DATA_DIR ?? "./data";
mkdirSync(dataDir, { recursive: true });
const storeFile = join(dataDir, "store.json");

export function load<T>(fallback: T): T {
  try {
    return JSON.parse(readFileSync(storeFile, "utf8"));
  } catch {
    return fallback;
  }
}
export function save(value: unknown) {
  writeFileSync(storeFile, JSON.stringify(value));
}

export type Install = {
  workspaceId: string;
  authToken: string;
  apiUrl: string;
  webhookTokens: string[];
};

export async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

export function send(
  res: ServerResponse,
  status: number,
  body?: unknown,
  type = "application/json",
) {
  res.writeHead(status, { "content-type": type });
  res.end(
    body === undefined
      ? ""
      : typeof body === "string"
        ? body
        : JSON.stringify(body),
  );
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Call Clockify with the installation token. A read is sent again after a 429 or 5xx. A write is
 * sent once: after a 429 or 5xx it may or may not be applied, so it throws an `unsettled` error
 * after the wait. Read again and write only what is still missing (see `writeOnce`).
 */
export async function api(
  install: Install,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; headers: Headers; body: any }> {
  // The address that Clockify sends ends before the version.
  const url =
    install.apiUrl.replace(/\/$/, "") +
    "/v1" +
    path.replace("{ws}", `/workspaces/${install.workspaceId}`);
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method,
      headers: {
        "x-addon-token": install.authToken,
        "content-type": "application/json",
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const busy =
      (response.status === 429 || response.status >= 500) &&
      response.status !== 501;
    if (busy) {
      const retryAfter = Number(response.headers.get("retry-after"));
      await sleep(retryAfter > 0 ? retryAfter * 1000 : 200 * 2 ** attempt);
      if (method === "GET" && attempt < 8) continue;
    }
    let parsed: any = text;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {}
    if (response.status >= 400)
      throw Object.assign(
        new Error(
          `${method} ${path} answered ${response.status}: ${text.slice(0, 300)}`,
        ),
        { unsettled: busy && method !== "GET" },
      );
    return { status: response.status, headers: response.headers, body: parsed };
  }
}

/**
 * Send a write once. If Clockify's answer leaves it unsettled (429 or 5xx), return normally: the
 * caller reads again and writes only what is still missing. Other errors are thrown.
 */
export async function writeOnce(send: () => Promise<unknown>): Promise<void> {
  try {
    await send();
  } catch (error) {
    if (!(error as { unsettled?: boolean }).unsettled) throw error;
  }
}

/** Every row of a paged list. */
export async function all(install: Install, path: string): Promise<any[]> {
  const rows: any[] = [];
  const size = 200;
  for (let page = 1; page < 10_000; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const { headers, body } = await api(
      install,
      "GET",
      `${path}${sep}page=${page}&page-size=${size}`,
    );
    const items = Array.isArray(body) ? body : [];
    rows.push(...items);
    const last = headers.get("last-page");
    if (
      last === "true" ||
      items.length === 0 ||
      (last === null && items.length < size)
    )
      break;
  }
  return rows;
}

/** The calendar day of an instant in a time zone, as YYYY-MM-DD. */
export function dayIn(
  instant: string | number | Date,
  timeZone: string,
): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));
}

/** The instant (epoch ms) at which a calendar day starts in a time zone. */
export function startOfDay(day: string, timeZone: string): number {
  const [y, m, d] = day.split("-").map(Number);
  let guess = Date.UTC(y, m - 1, d);
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
        .formatToParts(new Date(guess))
        .map((p) => [p.type, p.value]),
    );
    const wall = Date.UTC(
      +parts.year,
      +parts.month - 1,
      +parts.day,
      +parts.hour,
      +parts.minute,
      +parts.second,
    );
    guess += Date.UTC(y, m - 1, d) - wall;
  }
  return guess;
}

export const isDay = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value + "T00:00:00Z")) &&
  new Date(value + "T00:00:00Z").toISOString().startsWith(value);

export function serve(
  handler: (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ) => Promise<void>,
) {
  const port = Number(process.env.PORT ?? 8080);
  createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    try {
      await handler(req, res, url);
    } catch (error) {
      console.error(error);
      if (!res.headersSent) send(res, 500, { error: "internal" });
    }
  }).listen(port, "127.0.0.1");
}

export const baseUrl = () =>
  process.env.ADDON_BASE_URL ?? `http://127.0.0.1:${process.env.PORT ?? 8080}`;

export const isAdmin = (claims: Claims) =>
  ["OWNER", "ADMIN", "WORKSPACE_ADMIN"].includes(
    String(claims.workspaceRole ?? "").toUpperCase(),
  );
