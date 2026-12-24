import type { TwinEmulator } from "./emulator";
import { cloneOf } from "../shared/clone";
import { people, records } from "./edge-workspace";
import { jobSubjects } from "./finished-job";
import type { OutsideReceiver } from "./outside";
import { said } from "./shown-ids";
import type { OpenTwinOptions, Twin } from "./twin";

/**
 * A request of a page, a view or an action, as a person makes it. In the path and the body, `{user}`, `{client}`,
 * `{project}`, `{task}`, `{tag}` and `{entry}` stand for the ID of such a record.
 */
export interface AnswerRequest {
  readonly path: string;
  /** `PAGE` opens a component of the manifest. */
  readonly method: "GET" | "POST" | "PAGE";
  readonly body?: object;
}

/** What differs from run to run by nature: tokens, random keys, and an instant of the real clock. */
const TOKEN = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi;
const LONG = /(?<![\w+/-])[\w+/-]{32,}={0,2}/g;
/** Whether a long text is a random key. A path has an ID between its slashes, and words have no digits and capitals. */
const isRandom = (text: string) =>
  /^[0-9a-f]+$|=$/i.test(text) ||
  (/[A-Z]/.test(text) &&
    /[a-z]/.test(text) &&
    /\d/.test(text) &&
    !/(?:^|\/)[0-9a-f]{24}(?:\/|$)/.test(text));
const INSTANT = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z|\b1[6-9]\d{11}\b/g;
const NEAR_NOW = 3_600_000;

const isNow = (at: number) => Math.abs(at - Date.now()) < NEAR_NOW;
const steadyText = (text: string) =>
  text
    .replace(TOKEN, "~")
    .replace(LONG, (long) => (isRandom(long) ? "~" : long))
    .replace(INSTANT, (instant) =>
      isNow(/^\d+$/.test(instant) ? Number(instant) : Date.parse(instant)) ? "~now" : instant,
    );
/** A JSON value without what differs from run to run. */
export const steady = (value: unknown): unknown => {
  if (typeof value === "string") return steadyText(value);
  if (typeof value === "number") return isNow(value) ? "~now" : value;
  if (Array.isArray(value)) return value.map(steady);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [steadyText(key), steady(item)]),
  );
};

const withIds = (text: string) =>
  text.replace(/\{(\w+)\}/g, (all, name: string) =>
    Object.hasOwn(records, name) ? records[name as keyof typeof records] : all,
  );

const DATE = /\b\d{4}-\d\d-\d\d\b/g;
const dates = (text: string) => new Set(text.match(DATE));

/**
 * Let an outside service answer about the day that the add-on asks for. The example in the spec is about one day, and an
 * add-on that compares the two days would take it for a wrong answer. An example or a call with several days stays as it is.
 */
function answerForDay(outside: OutsideReceiver) {
  const { answer } = outside;
  outside.answer = async (call) => {
    const given = await answer(call);
    const [day, ...others] = dates(call.path);
    if (!day || others.length || !(given instanceof Response)) return given;
    const text = await cloneOf(given).text();
    return dates(text).size === 1 ? new Response(text.replace(DATE, day), given) : given;
  };
}

const TAG_END = String.raw`(?:"[^"]*"|'[^']*'|[^'">])*`;
const FIELD = new RegExp(`<input\\b(${TAG_END})>`, "gi");
const SELECTED = new RegExp(`(<option\\b(?=${TAG_END}\\sselected\\b)${TAG_END}>[^<]*)`, "gi");
const FILLED_AREA = new RegExp(`<textarea\\b(${TAG_END})>([^]*?)</textarea\\s*>`, "gi");

const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).join("");
const filled = (tag: string, value: string | undefined) =>
  value?.trim() ? ` [${attribute(tag, "name") ?? ""}: ${value.trim()}] ` : " ";

/** What a person finds in the fields of a page, such as the first and the last day, as text. */
const withFields = (html: string) =>
  html
    .replace(FILLED_AREA, (_, tag: string, text: string) => filled(tag, text))
    .replace(SELECTED, "$1 [selected]")
    .replace(FIELD, (_, tag: string) => {
      const type = attribute(tag, "type")?.toLowerCase();
      const isEmpty =
        type === "hidden" || (/^(?:checkbox|radio)$/.test(type ?? "") && !/\schecked\b/i.test(tag));
      return isEmpty ? " " : filled(tag, attribute(tag, "value"));
    });

/** A browser shows a line break of the source as a space, but for the text of these two. */
const PRESERVED = /(<(pre|textarea)\b[^]*?<\/\2\s*>)|\s+/gi;

/** The lines that a reader of a page sees, however the source is wrapped. */
const lines = (html: string) =>
  said(withFields(html.replace(PRESERVED, (_, kept?: string) => kept ?? " ")).replace(/>/g, ">\n"))
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);

/**
 * What the owner and a member of the workspace get for one request, and what the add-on sends to Clockify for it.
 * `start` starts the add-on in `edgeWorkspace`, with the transport that this function gives it. With `jobs`, the add-on's
 * scheduled jobs and its set-up run first, and the jobs that the request starts end before the next one. The generated `tests/answers.test.ts` compares the result with the recorded one.
 */
export async function everyAnswer<E extends TwinEmulator>(
  start: (transport: OpenTwinOptions<E>["transport"]) => Promise<Twin<E>>,
  { method, body, ...request }: AnswerRequest,
  { jobs = false }: { readonly jobs?: boolean } = {},
): Promise<Record<string, unknown>> {
  const path = withIds(request.path);
  const json = body && (JSON.parse(withIds(JSON.stringify(body))) as object);
  let sent: string[] = [];
  const twin = await start(async (request, next) => {
    if (request.method !== "GET") {
      const { pathname } = new URL(request.url);
      sent.push(`${request.method} ${pathname} ${await cloneOf(request).text()}`);
    }
    return next(request);
  });
  answerForDay(twin.outside);
  if (jobs) await twin.runSchedules();
  const subjects = () => jobSubjects(twin.app, twin.clock);
  const answers: Record<string, unknown> = {};
  for (const [person, user] of Object.entries(people)) {
    sent = [];
    const ask = async () => {
      if (method !== "PAGE")
        return twin.call(path, {
          method,
          user,
          ...(json && { body: json }),
        } as Parameters<Twin<E>["call"]>[1]);
      const page = await twin.clock.sendComponent(path, { user });
      return { status: page.status, body: lines(await page.text()) };
    };
    const before = jobs ? await subjects() : [];
    const reply = await ask();
    const ended: (string | undefined)[] = [];
    // A job that the request started a second time has an ID from before, so it is only waited for.
    for (const id of jobs ? await subjects() : []) {
      const state = await twin.finished(id);
      if (!before.includes(id)) ended.push(state);
    }
    answers[person] = steady({
      status: reply.status,
      // The text of a failure can hold anything, and the failure itself is the change to notice.
      ...(reply.status < 500 && { body: reply.body }),
      // Two writes at the same time have no fixed order.
      ...(sent.length && { sent: sent.sort() }),
      ...(ended.length && { jobs: ended.sort() }),
    });
  }
  return answers;
}
