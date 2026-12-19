// A do-nothing add-on: it installs and serves an empty page. `--dry-run` grades it to prove
// each hidden test's setup works against the twin and that its assertions fail on no behaviour.
import { createServer } from "node:http";
const port = Number(process.env.PORT ?? 8080);
const base = process.env.PUBLIC_BASE_URL ?? `http://127.0.0.1:${port}`;
const manifest = {
  schemaVersion: "1.3",
  key: "bench-stub",
  name: "Benchmark stub",
  baseUrl: base,
  minimalSubscriptionPlan: "ALL",
  scopes: [],
  components: [
    { type: "sidebar", accessLevel: "ADMINS", path: "/", label: "Stub" },
  ],
  lifecycle: [
    { type: "INSTALLED", path: "/lifecycle/installed" },
    { type: "DELETED", path: "/lifecycle/deleted" },
  ],
  webhooks: [],
};
createServer((req, res) => {
  const url = new URL(req.url, base);
  req.resume();
  if (req.method === "GET" && url.pathname === "/manifest") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(manifest));
  }
  if (req.method === "GET" && url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end("<!doctype html><title>Stub</title><p>Nothing here.</p>");
  }
  if (req.method === "POST" && url.pathname.startsWith("/lifecycle/")) {
    res.writeHead(200);
    return res.end();
  }
  res.writeHead(404);
  res.end();
}).listen(port, "127.0.0.1");
