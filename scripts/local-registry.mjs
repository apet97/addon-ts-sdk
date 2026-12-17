import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename } from "node:path";
import { Readable } from "node:stream";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";

const UPSTREAM_TIMEOUT_MS = 60_000;

/**
 * Serve each packed tarball as the latest version of its package, beside the versions that
 * upstream already has, and pass every other GET to upstream. The server runs in a worker
 * thread, so blocking child processes can install from it.
 */
export async function startLocalRegistry(packages, upstream) {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { localRegistry: { packages, upstream } },
  });
  const [started] = await once(worker, "message");
  return { ...started, close: () => worker.terminate() };
}

async function upstreamDocument(name, upstream) {
  const response = await fetch(new URL(encodeURIComponent(name), upstream), {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (response.status === 404) return { versions: {}, "dist-tags": {} };
  if (!response.ok)
    throw new Error(`${upstream} answered ${response.status} for ${name}.`);
  return response.json();
}

async function serve({ packages, upstream }) {
  const local = new Map();
  for (const { file, manifest } of packages) {
    const bytes = readFileSync(file);
    local.set(manifest.name, {
      file,
      manifest,
      upstream: await upstreamDocument(manifest.name, upstream),
      dist: {
        integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
        shasum: createHash("sha1").update(bytes).digest("hex"),
      },
    });
  }
  const tarballs = new Map(
    [...local.values()].map((entry) => [
      `/-/local/${basename(entry.file)}`,
      entry,
    ]),
  );
  const server = createServer(async (request, response) => {
    try {
      const { pathname, search } = new URL(request.url, "http://registry");
      const origin = `http://${request.headers.host}`;
      const entry = local.get(decodeURIComponent(pathname.slice(1)));
      if (request.method === "GET" && entry) {
        const { manifest, dist } = entry;
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            ...entry.upstream,
            name: manifest.name,
            "dist-tags": {
              ...entry.upstream["dist-tags"],
              latest: manifest.version,
            },
            versions: {
              ...entry.upstream.versions,
              [manifest.version]: {
                ...manifest,
                _id: `${manifest.name}@${manifest.version}`,
                dist: {
                  ...dist,
                  tarball: `${origin}/-/local/${basename(entry.file)}`,
                },
              },
            },
          }),
        );
        return;
      }
      const tarball = tarballs.get(pathname);
      if (request.method === "GET" && tarball) {
        response.setHeader("content-type", "application/octet-stream");
        createReadStream(tarball.file).pipe(response);
        return;
      }
      if (request.method !== "GET") {
        response.writeHead(405).end();
        return;
      }
      const answer = await fetch(
        new URL(pathname.slice(1) + search, upstream),
        {
          headers: { accept: request.headers.accept ?? "application/json" },
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        },
      );
      response.writeHead(answer.status, {
        "content-type":
          answer.headers.get("content-type") ?? "application/octet-stream",
      });
      if (answer.body) Readable.fromWeb(answer.body).pipe(response);
      else response.end();
    } catch {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  parentPort.postMessage({
    url: `http://127.0.0.1:${server.address().port}/`,
    published: Object.fromEntries(
      [...local].map(([name, entry]) => [
        name,
        Object.keys(entry.upstream.versions),
      ]),
    ),
  });
}

if (!isMainThread && workerData?.localRegistry)
  await serve(workerData.localRegistry);
