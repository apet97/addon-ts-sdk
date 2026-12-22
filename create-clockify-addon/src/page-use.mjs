import {
  answersOf,
  asks,
  formsOf,
  requestOf,
  takesAway,
} from "./page-forms.mjs";

/** The emulator's table for an ID in a field or a path parameter with such a name. */
export const recordNames = [
  [/project/i, "projects"],
  [/client/i, "clients"],
  [/task/i, "tasks"],
  [/tag/i, "tags"],
  [/entry|timer/i, "entries"],
  [/group/i, "groups"],
  [/approval|request/i, "approvals"],
  [/user|member|person|manager|owner/i, "users"],
];
/** Where a person who tries the add-on lets it send something: a host that never resolves. */
const nowhere = "https://receiver.invalid/";
/** How often a person corrects one form before giving up. */
const maxTries = 5;
/** How many forms with one action and the same fields a person uses, such as those of the rows of a table. */
const maxTaken = 2;
const maxRefused = 3;
/** How many forms of one page a walk sends. It ends the walk through a page that always draws another one. */
const maxSends = 30;

const words = (text) => text.toLowerCase().match(/[a-z]{3,}/g) ?? [];

/**
 * The fields that a refusal is about, each with what it says. `errors` names them. A message alone can name one by its
 * label, and else it can only mean the one field that got a guess.
 */
function corrections(fields, { errors, message }, guessed) {
  if (errors)
    return fields
      .filter(({ name }) => Object.hasOwn(errors, name))
      .map((field) => [field, String(errors[field.name])]);
  if (!message) return [];
  const said = new Set(words(message));
  const open = fields.filter(({ name }) => guessed.has(name));
  const named = open.filter(({ name, label }) =>
    words(`${name} ${label}`).some((word) => said.has(word)),
  );
  return (named.length ? named : open.length === 1 ? open : []).map((field) => [
    field,
    message,
  ]);
}

/**
 * What a person in the workspace of the emulator knows, for `answersOf`. `secret` is what the person types as a password.
 */
export function personIn(clock, secret) {
  const { entries = [], projects = [], users = [] } = clock.state;
  const tracked = new Set(
    entries.flatMap(({ userId, projectId, taskId, tagIds }) => [
      userId,
      projectId,
      taskId,
      ...(tagIds ?? []),
    ]),
  );
  for (const { id, clientId } of projects)
    if (tracked.has(id)) tracked.add(clientId);
  const used = (id) => tracked.has(id);
  /** The record that a text names, or none. One with time on it comes first. */
  function record(text) {
    const table = recordNames.find(([pattern]) => pattern.test(text))?.[1];
    const rows = clock.state[table] ?? [];
    return rows.find(({ id }) => used(id)) ?? rows[0];
  }
  return {
    get now() {
      return clock.now();
    },
    email:
      users.find(({ id }) => id === clock.userId)?.email ??
      "person@example.com",
    address: nowhere,
    secret,
    used,
    recordId: (text) => record(text)?.id,
    recordName: (text) => record(text)?.name,
  };
}

/**
 * Use the pages of an add-on as a person does: fill in each form with what the page offers, correct it when the add-on
 * refuses it, and press the buttons that a form without a field is.
 *
 * - `visit(path)` opens a page. It returns the `html`, or the `errors` or the `message` with which the page refused.
 * - `send(form, request, guessed)` sends `{ path, body }`. It returns whether the add-on took it (`ok`), and else the
 *   `errors` of the fields or the `message`. `guessed` holds the names of the fields whose value no page shows.
 * - `world` is what a person knows, for `answersOf`.
 */
export function pageUse({ pages, visit, send, world }) {
  /** How often the add-on took and refused each kind of form, and which ones a person used already. */
  let used = new Map();
  const kindOf = ({ action, fields }) =>
    JSON.stringify([action, ...fields.map(({ name }) => name)]);
  const oneOf = ({ id, fields }) =>
    JSON.stringify([
      id,
      ...fields
        .filter(({ kind }) => kind === "hidden")
        .map(({ values }) => values),
    ]);
  function progress(form) {
    const kind = kindOf(form);
    if (!used.has(kind))
      used.set(kind, { taken: 0, refused: 0, one: new Set() });
    return used.get(kind);
  }
  function waits(form) {
    const { taken, refused, one } = progress(form);
    return (
      taken < (asks(form) ? maxTaken : 1) &&
      refused < maxRefused &&
      !one.has(oneOf(form))
    );
  }
  /**
   * Fill in a form and send it, with other values as long as the add-on says what is wrong. A form that chooses what
   * its page shows keeps an empty field: a person fills that in only to see less.
   */
  async function complete(form, attempt) {
    const open = form.fields.filter(
      ({ kind, locked }) => kind !== "hidden" && !locked,
    );
    const tried = new Map(open.map((field) => [field.name, new Set()]));
    const entered = new Map();
    const guessed = new Set();
    function enter(field, said) {
      const before = tried.get(field.name);
      const next = answersOf(field, world, said).find(
        (values) => !before.has(values.join("\n")),
      );
      if (!next) return false;
      before.add(next.join("\n"));
      entered.set(field.name, next);
      if (field.options || next.join("\n") === field.values.join("\n"))
        guessed.delete(field.name);
      else guessed.add(field.name);
      return true;
    }
    for (const field of open)
      if (form.action !== undefined || field.options) enter(field);
    for (let turn = 1; ; turn++) {
      const answer = await attempt(requestOf(form, entered), guessed);
      if (answer.ok || turn === maxTries) return answer;
      const next = corrections(open, answer, guessed).filter(([field, said]) =>
        enter(field, said),
      );
      if (!next.length) return answer;
    }
  }
  async function submit(form) {
    const kind = progress(form);
    kind.one.add(oneOf(form));
    const { ok } = await complete(form, (request, guessed) =>
      send(form, request, guessed),
    );
    kind[ok ? "taken" : "refused"]++;
    return ok;
  }
  /**
   * Use the forms of one view of a page, which shows `html`, and look at the view again after each one that the add-on
   * took. Returns how many it took and what the view shows then.
   */
  async function useView(path, html, all) {
    let taken = 0;
    for (let turn = 0; html !== undefined && turn < maxSends; turn++) {
      const forms = formsOf(html).filter(
        (form) => form.action !== undefined && waits(form),
      );
      // A form that takes something away comes last, so that the others still find it.
      const adding = forms.filter(
        ({ action, button }) => !takesAway(`${action} ${button}`),
      );
      const next =
        adding.find(asks) ?? (all ? (adding[0] ?? forms[0]) : undefined);
      if (!next) break;
      if (!(await submit(next))) continue;
      taken++;
      ({ html } = await visit(path));
    }
    return { taken, html };
  }
  /** The other views of a page, each with what it shows: a form without an action chooses what the page shows. */
  async function viewsOf(path, html = "") {
    const views = [];
    for (const form of formsOf(html).filter(
      (form) => form.action === undefined && asks(form),
    ))
      await complete(form, async ({ query }) => {
        const view = `${path}?${new URLSearchParams(query)}`;
        const reply = await visit(view);
        if (reply.html === undefined) return { ok: false, ...reply };
        views.push([view, reply.html]);
        return { ok: true };
      });
    return views;
  }
  return {
    /**
     * Fill in the forms of each page, and with `all` also press the buttons and use the forms that take something away.
     * Returns how many the add-on took.
     */
    async walk({ all = false } = {}) {
      let sum = 0;
      // What the add-on refused before can work now, because a job ran or another form was sent.
      for (const [kind, { taken }] of used) if (!taken) used.delete(kind);
      for (const { path } of pages) {
        const { html: first } = await visit(path);
        const { taken, html } = await useView(path, first, all);
        sum += taken;
        for (const [view, shown] of await viewsOf(path, html))
          sum += (await useView(view, shown, all)).taken;
      }
      return sum;
    },
    /** Forget what was used, so that the next walk fills in the forms again. */
    again() {
      used = new Map();
    },
  };
}
