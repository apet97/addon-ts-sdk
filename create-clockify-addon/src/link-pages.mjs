import { pageUse } from "./page-use.mjs";
import { routesShown } from "./tested-routes.mjs";
import { verdict } from "./verdict.mjs";

/** What the SDK gives its codec as the context of a link. */
const linkContext = "clockify-addon-link:v1";
/** How many links to one page a run opens, the newest first. */
const maxOpened = 3;

/** A codec with a key of its own, for a run that ends with this process. Nobody can read what it sealed afterwards. */
export async function memoryCodec(load) {
  const { createClockifyAesGcmTokenCodec } = await load(
    "@apet97/clockify-addon-sdk",
  );
  return createClockifyAesGcmTokenCodec(
    await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]),
  );
}

/**
 * See each link that the add-on makes, wherever it goes: the SDK seals it with the codec of the store. `codec` is the one
 * to give to the add-on, and `made` holds the links by their page, workspace and subject.
 */
export function watchLinks(codec) {
  const made = new Map();
  return {
    made,
    codec: {
      decode: (...given) => codec.decode(...given),
      async encode(plain, context) {
        const credential = await codec.encode(plain, context);
        if (context === linkContext) {
          const { l: id, w: workspaceId, s: subject } = JSON.parse(plain);
          const key = JSON.stringify([id, workspaceId, subject]);
          // The newest link comes last.
          made.delete(key);
          made.set(key, { id, workspaceId, credential });
        }
        return credential;
      },
    },
  };
}

/** The links that the add-on made to a page in this workspace: the newest ones, as many as a run opens. */
export const newestLinks = (made, id, workspaceId) =>
  [...made.values()]
    .filter((one) => one.id === id && one.workspaceId === workspaceId)
    .reverse()
    .slice(0, maxOpened);

/** The request that opens a link. A feed has its key in the address, and the script of a page sends it in a header. */
export const linkRequest = ({ path, feed, credential }, header) =>
  feed
    ? { url: `${path}?key=${encodeURIComponent(credential)}`, headers: {} }
    : { url: path, headers: { [header]: credential } };

/**
 * What a calendar app gets wrong because of the feed: it keeps one of the events with the same UID, and it leaves out or
 * misplaces one that ends before it starts. A changed date of a series has the UID of the series and a RECURRENCE-ID.
 */
function wrongEvent(calendar) {
  const seen = new Set();
  // A long line goes on after a line break and a space.
  const text = calendar.replace(/\r?\n[ \t]/g, "");
  for (const [event] of text.matchAll(/^BEGIN:VEVENT\b[^]*?^END:VEVENT\b/gm)) {
    const field = (name) =>
      new RegExp(`^${name}((?:;[^:\\r\\n]*)?):(.*?)\\r?$`, "m").exec(event) ??
      [];
    const [, , uid] = field("UID");
    const [, , changed = ""] = field("RECURRENCE-ID");
    const [, zone, start] = field("DTSTART");
    const [, endZone, end] = field("DTEND");
    // Times in two zones cannot be compared as text.
    if (zone === endZone && end < start)
      return `the event ${uid} ends before it starts (${start}, ${end})`;
    const key = JSON.stringify([uid, changed]);
    if (uid && seen.has(key))
      return `two events have the UID ${uid}, so a calendar shows one of them. Give each event the ID of its own record`;
    seen.add(key);
  }
  return undefined;
}

/** Open one link: read the page, and fill in and send its form. */
async function openLink(link, { header, world, origin, ask }) {
  const { path, feed } = link;
  const { url: address, headers } = linkRequest(link, header);
  /** What the last answers without success said, for the page and for its form. */
  const refused = {};
  let broken;
  let opened = false;
  let taken = false;
  async function answer(method, url, init) {
    const { response, text, broke } = await ask(`${method} ${path}`, url, {
      method,
      ...init,
    });
    refused[method] = response.ok ? undefined : text;
    if (broke) broken ??= text;
    return response;
  }
  if (feed) {
    const response = await answer("GET", address);
    opened = response.ok;
    if (
      opened &&
      response.headers.get("content-type")?.startsWith("text/calendar")
    ) {
      const wrong = wrongEvent(await response.text());
      if (wrong) broken ??= `GET ${path}: ${wrong}`;
    }
  } else {
    const visitor = pageUse({
      pages: [{ path }],
      world,
      async visit(url) {
        const response = await answer("GET", url, { headers });
        if (!response.ok) return {};
        opened = true;
        return { html: await response.text() };
      },
      async send(form, request) {
        const response = await answer("POST", request.path, {
          headers: {
            ...headers,
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(request.body),
        });
        const { ok } = response;
        taken ||= ok;
        const { errors, message } = await response.json().catch(() => ({}));
        return { ok, errors, message };
      },
    });
    await visitor.walk({ all: true });
  }
  return {
    broken,
    opened,
    taken,
    refused: opened ? (taken ? undefined : refused.POST) : refused.GET,
  };
}

/**
 * Open the links that the add-on made as the person who got them does, with the link and without a login, and fill in the
 * form that a link page shows.
 *
 * `links` holds the link slots of the plan, each with its `path`, whether it is a `feed` and whether it has a `submit`, and
 * `made` the links of this run. `visitor` has the `workspaceId` of the links to open, the name of the `header` that carries a link, the `origin` of the add-on, what the person knows
 * (`world`), and `ask(label, path, init)`, which sends a request of a stranger and returns the `response`, a `text` about
 * it, and whether the add-on `broke`.
 */
export async function openLinks(links, made, visitor) {
  const failures = [];
  const warnings = [];
  const unseen = [];
  const forms = [];
  /** The feeds that take a call. Only the sender knows what it writes, so this run sends none. */
  const calls = links
    .filter(({ feed, submit }) => feed && submit)
    .map(({ path }) => ({ method: "POST", path }));
  for (const { id, path, feed } of links) {
    const newest = newestLinks(made, id, visitor.workspaceId);
    if (!newest.length) unseen.push(id);
    let last;
    for (const { credential } of newest) {
      last = await openLink({ path, feed, credential }, visitor);
      if (last.broken || last.opened) break;
    }
    if (last?.broken) failures.push(last.broken);
    else if (last?.refused) warnings.push(last.refused);
    if (last?.taken) forms.push(id);
  }
  return linksCheck({ failures, warnings, unseen, forms, calls });
}

/** The verdict about the links. A test of the project can show that a feed takes the call of its sender. */
export function linksCheck(found, tests) {
  const { failures, warnings, unseen, forms, calls } = found;
  const shown = routesShown(tests?.route ?? [], calls);
  const untried = calls
    .map(({ method, path }) => `${method} ${path}`)
    .filter((name) => !shown.has(name));
  const open = [
    unseen.length &&
      `The add-on made no link to these pages in this run, so nothing shows that they open: ${unseen.join(", ")}. Open one in a test of your own.`,
    untried.length &&
      `Nothing shows that the add-on takes these calls of another system, because this check cannot know what the sender writes: ${untried.join(", ")}. Send one in a test of your own, with twin.open(url, body), and check the answer.`,
  ].filter(Boolean);
  return {
    ...verdict("links.open", {
      failures,
      failed:
        "These links break or give a wrong calendar for a person who opens them without a login:",
      warnings,
      warned:
        "These links refused a person without a login, right after the add-on made them:",
      unseen: open.join(" ") || undefined,
      passed: `Each link page opens for a person who has only the link${forms.length ? `, and takes its form (${forms.join(", ")})` : ""}${calls.length ? ". Your own tests show the calls of another system" : ""}.`,
    }),
    ...(untried.length && { found }),
  };
}
