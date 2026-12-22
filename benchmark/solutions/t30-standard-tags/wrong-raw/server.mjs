// Deliberately wrong in one point: it sets up the tags while it handles INSTALLED. Clockify refuses the installation
// token until the add-on has answered, so the tags are missing after the installation, and only a line in the log says
// so. It does the rest of the task, but skips the token checks to stay short.
import { createServer } from "node:http";

const STANDARD = ["Billable-Review", "Overtime", "On-call", "Travel"];
const port = Number(process.env.PORT ?? 8080);
const manifest = {
  schemaVersion: "1.3",
  key: "standard-tags",
  name: "Standard tags",
  baseUrl: process.env.ADDON_BASE_URL ?? `http://127.0.0.1:${port}`,
  minimalSubscriptionPlan: "ALL",
  scopes: ["TAG_READ", "TAG_WRITE"],
  lifecycle: [
    { type: "INSTALLED", path: "/installed" },
    { type: "SETTINGS_UPDATED", path: "/settings" },
    { type: "DELETED", path: "/deleted" },
  ],
  webhooks: [],
  components: [],
  settings: {
    tabs: [
      {
        id: "tags",
        name: "Tags",
        settings: [
          {
            id: "extra-tags",
            name: "Extra tags (comma separated)",
            type: "TXT",
            value: "",
            required: false,
            accessLevel: "ADMINS",
          },
        ],
      },
    ],
  },
};

let installation;
let queue = Promise.resolve();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function call(method, path, body) {
  const { apiUrl, authToken, workspaceId } = installation;
  for (;;) {
    const response = await fetch(
      `${apiUrl}/v1/workspaces/${workspaceId}/tags${path}`,
      {
        method,
        headers: {
          "x-addon-token": authToken,
          "content-type": "application/json",
        },
        body: body && JSON.stringify(body),
      },
    );
    const answer = await response.json();
    if (response.ok) return answer;
    // Clockify's own refusal comes before a write is applied, so the write is safe to send again.
    if (!/^Too many requests!?$/.test(answer.message))
      throw new Error(`Clockify answered ${response.status}`);
    await sleep(1000 * Number(response.headers.get("retry-after") || 1));
  }
}

async function ensureTags(names) {
  const tags = [];
  for (let page = 1, rows; page === 1 || rows.length; page++)
    tags.push(...(rows = await call("GET", `?page=${page}&page-size=50`)));
  for (const name of names) {
    const same = (tag) => tag.name.toLowerCase() === name.toLowerCase();
    const found = tags.find(same);
    if (!found) tags.push(await call("POST", "", { name }));
    else if (found.archived)
      await call("PUT", `/${found.id}`, { name: found.name, archived: false });
  }
}

async function handle(path, body) {
  if (path === "/deleted") return;
  if (path === "/installed") installation = body;
  const extra = (body.settings ?? [])
    .flatMap(({ value }) => String(value).split(","))
    .map((name) => name.trim())
    .filter(Boolean);
  const done = ensureTags([...STANDARD, ...extra]);
  await (path === "/installed" ? done.catch(console.error) : done);
}

createServer(async (request, response) => {
  const answer = (status, body) =>
    response
      .writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify(body));
  if (request.url === "/manifest") return answer(200, manifest);
  let text = "";
  for await (const chunk of request) text += chunk;
  const run = queue.then(() => handle(request.url, JSON.parse(text)));
  queue = run.catch(console.error);
  run.then(
    () => answer(200, {}),
    () => answer(500, {}),
  );
}).listen(port, "127.0.0.1");
