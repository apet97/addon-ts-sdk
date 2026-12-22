// Holiday flag: entries that start on a holiday that applies to their person get a
// "[Holiday] " prefix and become non-billable. Raw Clockify API, Node standard library only.
import {
  all,
  api,
  baseUrl,
  dayIn,
  type Install,
  load,
  readJson,
  save,
  send,
  serve,
  verifyToken,
  writeOnce,
} from "./lib.js";

const KEY = "holiday-flag";
const PREFIX = "[Holiday] ";
const manifest = {
  schemaVersion: "1.3",
  key: KEY,
  name: "Holiday flag",
  baseUrl: baseUrl(),
  minimalSubscriptionPlan: "ALL",
  scopes: ["TIME_ENTRY_READ", "TIME_ENTRY_WRITE", "USER_READ", "TIME_OFF_READ"],
  lifecycle: [
    { type: "INSTALLED", path: "/lifecycle/installed" },
    { type: "DELETED", path: "/lifecycle/deleted" },
  ],
  webhooks: [
    { event: "NEW_TIME_ENTRY", path: "/webhooks/entry" },
    { event: "TIME_ENTRY_UPDATED", path: "/webhooks/entry" },
  ],
  components: [],
};

const store = load<{ installs: Record<string, Install> }>({ installs: {} });

type Holiday = {
  datePeriod?: { startDate?: string; endDate?: string };
  occursAnnually?: boolean;
  everyoneIncludingNew?: boolean;
  userIds?: string[];
};

function covers(holiday: Holiday, day: string): boolean {
  const start = holiday.datePeriod?.startDate?.slice(0, 10);
  const end = holiday.datePeriod?.endDate?.slice(0, 10) ?? start;
  if (!start || !end) return false;
  if (!holiday.occursAnnually) return start <= day && day <= end;
  // Shift the period into the entry's year (and the year before, for periods across New Year).
  const year = Number(day.slice(0, 4));
  const span = Number(end.slice(0, 4)) - Number(start.slice(0, 4));
  for (const first of [year, year - 1]) {
    const s = `${first}${start.slice(4)}`;
    const e = `${first + span}${end.slice(4)}`;
    if (s <= day && day <= e) return true;
  }
  return false;
}

const PASSES = 4;

async function handleEntry(install: Install, payload: any) {
  const id = payload?.id;
  if (typeof id !== "string") return;
  let entry = payload;
  try {
    entry =
      (await api(install, "GET", `{ws}/time-entries/${id}`)).body ?? payload;
  } catch {}
  const start = entry?.timeInterval?.start;
  const userId = entry?.userId;
  if (!start || !userId || !entry.timeInterval.end) return;
  const users = await all(install, "{ws}/users");
  const timeZone =
    users.find((user) => user.id === userId)?.settings?.timeZone || "UTC";
  const holidays: Holiday[] =
    (await api(install, "GET", "{ws}/holidays")).body ?? [];
  const onHoliday = (current: any) =>
    holidays.some(
      (holiday) =>
        (holiday.everyoneIncludingNew ||
          (holiday.userIds ?? []).includes(userId)) &&
        covers(holiday, dayIn(current.timeInterval.start, timeZone)),
    );
  if (!onHoliday(entry)) return;
  // A write answered 429 or 5xx may have been applied, so it is never resent as such. Each pass
  // reads the entry directly before the write, which sends all of its fields, and writes only if it is
  // still on a holiday and not flagged: a person's change stays, and the prefix never doubles.
  for (let pass = 1; pass <= PASSES; pass++) {
    entry = (await api(install, "GET", `{ws}/time-entries/${id}`)).body;
    const description: string = entry.description ?? "";
    if (description.startsWith(PREFIX) && entry.billable === false) return;
    if (!onHoliday(entry)) return;
    await writeOnce(() =>
      api(install, "PUT", `{ws}/time-entries/${id}`, {
        start: entry.timeInterval.start,
        end: entry.timeInterval.end,
        billable: false,
        description: description.startsWith(PREFIX)
          ? description
          : PREFIX + description,
        projectId: entry.projectId ?? undefined,
        taskId: entry.taskId ?? undefined,
        tagIds: entry.tagIds ?? undefined,
        type: entry.type ?? undefined,
      }),
    );
  }
  throw new Error(`Entry ${id} is still not flagged.`);
}

serve(async (req, res, url) => {
  if (req.method === "GET" && url.pathname === "/manifest")
    return send(res, 200, manifest);
  if (req.method === "POST" && url.pathname.startsWith("/lifecycle/")) {
    const claims = verifyToken(
      req.headers["x-addon-lifecycle-token"] as string,
      KEY,
    );
    const body = await readJson(req);
    if (!claims) return send(res, 401, { error: "invalid lifecycle token" });
    const workspaceId = body.workspaceId ?? claims.workspaceId;
    if (url.pathname === "/lifecycle/installed") {
      const webhookTokens = (body.webhooks ?? []).map(
        (hook: any) => hook.authToken,
      );
      store.installs[workspaceId] = {
        workspaceId,
        authToken: body.authToken,
        apiUrl: body.apiUrl,
        webhookTokens,
      };
    } else if (url.pathname === "/lifecycle/deleted")
      delete store.installs[workspaceId];
    save(store);
    return send(res, 200, {});
  }
  if (req.method === "POST" && url.pathname === "/webhooks/entry") {
    const signature = req.headers["clockify-signature"] as string;
    const claims = verifyToken(signature, KEY);
    const payload = await readJson(req);
    const install = claims && store.installs[claims.workspaceId];
    if (!install || !install.webhookTokens.includes(signature))
      return send(res, 401, { error: "unknown signature" });
    const event = req.headers["clockify-webhook-event-type"];
    if (event !== "NEW_TIME_ENTRY" && event !== "TIME_ENTRY_UPDATED")
      return send(res, 400, { error: "unexpected event" });
    await handleEntry(install, payload);
    return send(res, 200, {});
  }
  send(res, 404, { error: "not found" });
});
