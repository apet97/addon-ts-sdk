import { changeTexts, renameRecords } from "./odd-names.mjs";
import { pageUse, personIn } from "./page-use.mjs";
import { cloneOf } from "./planted/clone.mjs";
import { unmet, watchTraffic } from "./traffic.mjs";

const id = "workspaces.apart";
/** The IDs of the emulator's own records and of those that `fillWorkspace` adds. */
const recordId = /\b(?:0000|5eed)([\da-f]{4})0{8}([\da-f]{8})\b/g;
const otherId = "b0".repeat(6);
/** What only the second workspace has in an ID, in a name, in what its people type and in their addresses. */
const mark = "of another workspace";
const host = "another-workspace.invalid";
const ofOther = new RegExp(`\\b${otherId}[\\da-f]{12}\\b|${mark}|${host}`);
/** What only the first workspace has: its odd names, and the address that its people type. */
const ofFirst = /Avalon|receiver\.invalid/;
/** The IDs of the second workspace and of its owner, for `emulateAddon`. */
export const otherWorkspace = {
  workspaceId: `${otherId}0000${"1".padStart(8, "0")}`,
  userId: `${otherId}0000${"2".padStart(8, "0")}`,
};

/** Give each record another ID, name and address. In Clockify no two workspaces share an ID. */
function makeOther(state) {
  renameRecords(
    state,
    ["clients", "projects", "tasks", "users", "tags", "groups"],
    (name) => `${name} ${mark}`,
  );
  changeTexts(state, (_, text) =>
    text
      .replace(recordId, (_, table, index) => otherId + table + index)
      .replace(/@[\w.-]+$/, `@${host}`),
  );
}

function claimsOf(token) {
  try {
    const [, claims] = token.split(".");
    return JSON.parse(Buffer.from(claims, "base64url").toString("utf8"));
  } catch {
    return {};
  }
}

/**
 * A second customer: the same running add-on and the same database, installed in another workspace whose people do the
 * same things. A query that forgets the workspace then mixes the rows of the two.
 *
 * Clockify signs for every workspace with one key and answers for all of them at one address. Here each workspace is
 * an emulator of its own. So `parser` takes the key of the workspace that a token names, and `transport` sends a
 * request of the add-on to the emulator of the workspace whose token it has. `first()` is the emulator of the first
 * workspace, and `open()` makes the one of the second.
 */
export function secondWorkspace({ Parser, addonKey, first, open, isPaged }) {
  let clock;
  let installed = false;
  let traffic;
  let fetch;
  /** What broke in the second workspace only, and which answers held a record of the wrong one. */
  const broken = new Set();
  const leaks = new Set();
  const lost = [];
  /** The IDs that Clockify gave the add-on for the second workspace. */
  const known = new Set();
  const isOther = (token) =>
    clock !== undefined && claimsOf(token).workspaceId === clock.workspaceId;

  class EitherParser extends Parser {
    parseClaims(token) {
      const { publicKeyPem } = isOther(token) ? clock : first();
      return new Parser(addonKey, publicKeyPem).parseClaims(token);
    }
  }

  let moving = false;
  /** Move the clock of the second emulator to the time of the add-on. */
  async function sync() {
    const behind = first().now() - clock.now();
    if (moving || behind <= 0) return;
    moving = true;
    try {
      await clock.advance(behind);
    } finally {
      moving = false;
    }
  }
  const note = (text) => {
    for (const [found] of text.matchAll(recordId)) known.add(found);
  };

  /**
   * Use the add-on in the second workspace: install it, fill in the forms of its pages and send a webhook of each event.
   * `during` runs a step and waits for the jobs that it started, and `worked(name)` tells whether a request succeeded in
   * the first workspace.
   */
  async function work({
    during,
    worked,
    pages,
    webhookExamples,
    exampleDeliveries,
  }) {
    clock = open();
    ({ fetch } = clock);
    traffic = watchTraffic(() => clock.requests, isPaged);
    makeOther(clock.state);
    async function ask(name, act) {
      await sync();
      const { value: response, calls } = await during(name, act);
      if (response.status >= 500 && worked(name) && !unmet(calls))
        broken.add(`${name} (${response.status})`);
      return response;
    }
    const answer = await ask("INSTALLED", () =>
      clock.sendLifecycle("INSTALLED"),
    );
    installed = answer.ok;
    if (!installed) {
      broken.add(`INSTALLED (${answer.status})`);
      return;
    }
    const person = personIn(clock, "typed in another workspace");
    const use = pageUse({
      pages,
      world: Object.assign(Object.create(person), {
        text: `example ${mark}`,
        address: `https://${host}/`,
      }),
      async visit(path) {
        const response = await ask(`GET ${path.split("?")[0]}`, () =>
          clock.sendComponent(path),
        );
        return response.ok ? { html: await response.text() } : {};
      },
      async send(_, { path, body }) {
        const response = await ask(`POST ${path}`, () =>
          clock.sendFromComponent(path, { method: "POST", body }),
        );
        const { errors, message } = await response.json().catch(() => ({}));
        return { ok: response.ok, errors, message };
      },
    });
    await use.walk();
    for (const { event, path, payload } of webhookExamples) {
      const example = exampleDeliveries(event, payload, clock.state).at(-1);
      if (!example) continue;
      note(JSON.stringify(example.payload));
      await ask(`webhook ${event}`, () =>
        clock.sendWebhook(
          event,
          { ...example.payload, workspaceId: clock.workspaceId },
          { path },
        ),
      );
    }
    await use.walk();
  }

  return {
    parser: new EitherParser(addonKey, "each token names its workspace"),
    work,
    /** Note something that broke here and worked in the first workspace. */
    broke: (name) => void broken.add(name),
    async transport(request, next) {
      if (!isOther(request.headers.get("x-addon-token"))) return next(request);
      await sync();
      const response = await traffic.transport(request, fetch);
      note(await cloneOf(response).text());
      return response;
    },
    /** Look at an answer to the first workspace, or with `other` at one to the second: no record of the other belongs there. */
    answer({ at, text }, other = false) {
      const foreign = other
        ? ofFirst.test(text) ||
          [...text.matchAll(recordId)].some(([found]) => !known.has(found))
        : ofOther.test(text);
      if (foreign) leaks.add(at);
    },
    /** Take the add-on out of the second workspace again. `rows()` counts the rows of the first one in each table. */
    async remove(rows) {
      if (!installed) return;
      const before = await rows();
      await sync();
      await clock.sendLifecycle("DELETED");
      const after = await rows();
      for (const [table, count] of Object.entries(before.counts ?? {}))
        if ((after.counts?.[table] ?? 0) < count) lost.push(table);
    },
    close: async () => clock?.close(),
    check(messages) {
      const mixed = messages
        .filter(({ body }) => ofOther.test(body) && ofFirst.test(body))
        .map(({ method, path }) => `${method} ${path}`);
      const wrong = [
        leaks.size &&
          `These answers to one workspace hold a name, an ID or an address of another workspace that uses the same database: ${[...leaks].join(", ")}.`,
        mixed.length &&
          `These messages hold records of two workspaces: ${[...new Set(mixed)].join(", ")}.`,
        lost.length &&
          `Taking the add-on out of one workspace deleted rows of another one in ${lost.join(", ")}.`,
        broken.size &&
          `These worked in one workspace and broke in a second one, for example because a key of a table does not hold the workspace: ${[...broken].join(", ")}.`,
      ].filter(Boolean);
      if (wrong.length)
        return {
          id,
          status: "fail",
          message: `${wrong.join(" ")} Every SELECT, UPDATE and DELETE on a table with a workspace_id needs WHERE workspace_id = ? with ctx.workspaceId, and so does a value that the code keeps between two requests.`,
        };
      return {
        id,
        status: "pass",
        message:
          "The add-on worked in a second workspace with the same database, and neither one saw or lost a record of the other.",
      };
    },
  };
}
