/**
 * The messages that jobs give to `ctx.deliver` in a test, and what the outside services answer to them. A job sends to
 * many receivers, and one that refuses its message must not keep the others from theirs.
 */
import { redefineAddon, type AddonJobContext, type CompiledAddon } from "../define";
import type { DeliveryMessage } from "../define/deliver";
import { hearsOfTimeOff, hearsOfTimesheets, type Declared } from "./everyday";
import type { DefaultName, InvariantRandom } from "./invariants";
import type { OutsideAnswer, OutsideReceiver } from "./outside";

/** A message that a run of a job gave to `ctx.deliver`. */
export interface JobMessage {
  readonly job: string;
  /** The number of the run. All runs of all jobs count, from 0. */
  readonly run: number;
  readonly service: string;
  /** The ID of the message. */
  readonly id: string;
  /** Whether this run sent it. A message that is final, or that waits, is not sent. */
  readonly sent: boolean;
}

/** What a service answers to a message with this body. `accept` gives the answer of a service that takes it. */
export type MessageAnswer = (
  message: JobMessage,
  accept: () => Promise<OutsideAnswer>,
  body: string,
) => OutsideAnswer | Promise<OutsideAnswer>;

/** The first message that a run of a job sent to a service, when it had more for the service after it. */
export interface FirstMessage {
  readonly job: string;
  readonly service: string;
  readonly run: number;
  /** Its place among the messages of the run, from 0. */
  readonly place: number;
  /** How many other messages the run gave to the service after it, together with the runs beside it. */
  readonly others: number;
  /** How many of them the run gave to it itself. */
  readonly own: number;
  /** Whether another run of the job beside it had messages for the service. */
  readonly shared: boolean;
  /** The lowest number among the run and the runs beside it. */
  readonly from: number;
}

/** A job that had messages for a service. */
export interface MessageSender {
  readonly job: string;
  readonly service: string;
  /** Whether it had several in one run. */
  readonly several: boolean;
  /**
   * The first message of the first such run that can come again. A run during which a person changed something cannot.
   * A run that shared its messages with another one counts only when no other run can come again.
   */
  readonly first?: FirstMessage;
}

export interface WatchedMessages {
  /** The add-on to start. Its jobs note each message. */
  readonly addon: CompiledAddon;
  /** Answer the messages at this receiver. The result is the receiver for the test, which sets its own answers there. */
  attach(receiver: OutsideReceiver): OutsideReceiver;
  /** A person changes something now. The change can give the runs at this time more messages, or fewer. */
  changes(): void;
  /** The service of each message that arrived, also when the service refused it. */
  readonly arrived: readonly string[];
  /** Each job and service that had a message. A run that failed at its only message does not say how many it had. */
  senders(): MessageSender[];
  /** Whether the run whose first message was refused has ended. */
  readonly over: boolean;
  /** Whether the runs beside it have ended too, so that `leftUndone` can say what is missing. */
  readonly judged: boolean;
  /**
   * Whether that run sent none of its own other messages, and a run beside it sent them. A job that stops at a refusal
   * does so each time. One that goes on does so when the run beside it was quicker and left it one message, which can be
   * each time too: the same steps come again at the same moments. Only a test with `alone` tells the two apart.
   */
  readonly unclear: boolean;
  /**
   * What that run left undone, as a sentence. With `alone`, that is also so when only the runs beside it sent the other
   * messages, because each of them began after this run had ended.
   */
  leftUndone(): string | undefined;
}

/** The request header that tells the receiver which message a call brings. */
const MARK = "x-addon-test-message";

/** How many other messages a run gave to the same service after the one at `place`, with those of the runs beside it. */
function othersAfter(
  messages: readonly JobMessage[],
  place: number,
  beside: readonly { readonly messages: readonly JobMessage[] }[] = [],
): number {
  const { service, id } = messages[place]!;
  const others = [...messages.slice(place + 1), ...beside.flatMap((run) => run.messages)];
  return new Set(
    others
      .filter((message) => message.service === service && message.id !== id)
      .map((message) => message.id),
  ).size;
}

/**
 * A run that starts this soon after another one of its job is beside it, like one at the same time. Which of the two
 * takes a message that waits is a matter of a moment, and differs when the same steps come again. The next run of a
 * schedule is no such run, because at least a minute lies between two of them.
 */
const BESIDE_MS = 1_000;
/** How long a run waits for the one with the refused message, and how often it looks. */
const LONGEST_HOLD_MS = 600_000;
const HOLD_TICK_MS = 250;

/**
 * Note the messages of the add-on's jobs. `answer` decides what a service says to each. With `refused`, a message of
 * an earlier test with the same steps, the service refuses this one for good and then takes every other one. With
 * `alone`, the runs beside its run begin only when that run has given its next message or has ended.
 */
export function watchMessages(
  addon: CompiledAddon,
  answer: MessageAnswer = (_message, accept) => accept(),
  refused?: FirstMessage & { readonly alone?: boolean },
): WatchedMessages {
  type Noted = { -readonly [Key in keyof JobMessage]: JobMessage[Key] };
  const runs: {
    readonly job: string;
    readonly workspaceId: string;
    readonly messages: Noted[];
    readonly began: number;
    /** When it stopped, also when it was cut off. */
    stopped: number;
    ended: boolean;
    failed: boolean;
    changed: boolean;
    /** Whether it began when the run with the refused message had gone on or had ended. */
    after: boolean;
  }[] = [];
  /** Whether the run with the refused message has given its next one, or has ended. */
  const wentOn = () => {
    const run = refused && runs[refused.run];
    return Boolean(
      run &&
      (run.stopped !== Number.POSITIVE_INFINITY ||
        (run.messages.length > refused.place && othersAfter(run.messages, refused.place) > 0)),
    );
  };
  /** Keep a run beside the one with the refused message from the messages that wait, so that it cannot be quicker. */
  async function hold(job: string, run: number, ctx: Pick<AddonJobContext, "now" | "sleep">) {
    if (!refused?.alone || job !== refused.job || run === refused.run || run < refused.from) return;
    const began = ctx.now();
    while (!wentOn()) {
      const waited = ctx.now() - began;
      if (waited >= (runs[refused.run] ? LONGEST_HOLD_MS : BESIDE_MS)) return;
      await ctx.sleep(HOLD_TICK_MS);
    }
  }
  const arrived: string[] = [];
  const watched =
    <C extends Pick<AddonJobContext, "deliver" | "fence" | "now" | "sleep" | "workspaceId">>(
      job: string,
      work: (ctx: C) => unknown,
    ) =>
    async (ctx: C) => {
      const run = runs.length;
      const noted = {
        job,
        workspaceId: ctx.workspaceId,
        messages: [] as Noted[],
        began: ctx.now(),
        stopped: Number.POSITIVE_INFINITY,
        ended: false,
        failed: false,
        changed: false,
        after: false,
      };
      runs.push(noted);
      const deliver = (service: string, message: DeliveryMessage) => {
        const place = noted.messages.push({ job, run, service, id: message.id, sent: false }) - 1;
        const headers = { ...message.headers, [MARK]: `${run} ${place}` };
        return ctx.deliver(service as never, { ...message, headers });
      };
      try {
        await hold(job, run, ctx);
        noted.after = wentOn();
        return await work({ ...ctx, deliver });
      } catch (error) {
        noted.failed = true;
        throw error;
      } finally {
        noted.stopped = ctx.now();
        // A run that lost its job was cut off, so its messages are not all that it had.
        noted.ended = await ctx.fence().then(
          () => true,
          () => false,
        );
      }
    };
  const jobs = Object.entries(addon.definition.jobs ?? {}).map(([name, job]) => [
    name,
    job.run ? { ...job, run: watched(name, job.run.bind(job)) } : job,
  ]);
  /** The message to refuse, once its run has given it. */
  const target = () => {
    const message = refused && runs[refused.run]?.messages[refused.place];
    return message?.job === refused?.job && message?.service === refused?.service
      ? message
      : undefined;
  };
  /** The other runs of the job in the same workspace beside this one that had messages for the service. */
  const besides = (run: number, service: string) => {
    const { job, workspaceId, began, stopped } = runs[run]!;
    return runs.filter(
      (other, index) =>
        index !== run &&
        other.job === job &&
        other.workspaceId === workspaceId &&
        other.began <= stopped + BESIDE_MS &&
        began <= other.stopped + BESIDE_MS &&
        other.messages.some((message) => message.service === service),
    );
  };
  const unclear = () =>
    judged() && refused!.own > 0 && !othersAfter(runs[refused!.run]!.messages, refused!.place);
  const over = () => Boolean(target()?.sent && runs[refused!.run]!.ended);
  const judged = () =>
    over() && besides(refused!.run, refused!.service).every(({ ended }) => ended);
  return {
    addon: jobs.length ? redefineAddon(addon, { jobs: Object.fromEntries(jobs) }) : addon,
    attach(receiver) {
      let own = receiver.answer;
      const next: OutsideAnswer[] = [];
      receiver.answer = async (call) => {
        const [run, place] = (call.headers.get(MARK) ?? "").split(" ");
        call.headers.delete(MARK);
        // The question about an earlier message has its headers too.
        const message =
          call.method === "POST" ? runs[Number(run)]?.messages[Number(place)] : undefined;
        const scripted = next.shift();
        const accept = async () => scripted ?? own(call);
        if (!message) return accept();
        message.sent = true;
        arrived.push(message.service);
        const first = target();
        if (message.service === first?.service && message.id === first.id) return 422;
        return first || scripted !== undefined ? accept() : answer(message, accept, call.body);
      };
      return Object.defineProperty(
        { ...receiver, answerNext: (...answers: OutsideAnswer[]) => void next.push(...answers) },
        "answer",
        { get: () => own, set: (answers: typeof own) => void (own = answers) },
      );
    },
    changes() {
      for (const run of runs) if (!run.ended) run.changed = true;
    },
    arrived,
    senders() {
      const found = new Map<string, MessageSender>();
      for (const [run, { job, messages, ended, failed, changed }] of runs.entries())
        for (const service of new Set(messages.map((message) => message.service))) {
          const key = `${job} ${service}`;
          const known = found.get(key);
          const given = messages.findIndex((message) => message.service === service);
          const place = messages.findIndex(
            (message) => message.service === service && message.sent,
          );
          const beside = besides(run, service);
          const whole = [{ ended, changed }, ...beside].every(
            (each) => each.ended && !each.changed,
          );
          const others = whole && place >= 0 ? othersAfter(messages, place, beside) : 0;
          const own = others && othersAfter(messages, place);
          const shared = beside.length > 0;
          const from = Math.min(run, ...beside.map((other) => runs.indexOf(other)));
          const first =
            own && (!known?.first || (known.first.shared && !shared))
              ? { job, service, run, place, others, own, shared, from }
              : known?.first;
          const several = known?.several || othersAfter(messages, given) > 0;
          if (failed && !several) continue;
          found.set(key, { job, service, several, ...(first && { first }) });
        }
      return [...found.values()];
    },
    get over() {
      return over();
    },
    get judged() {
      return judged();
    },
    get unclear() {
      return unclear();
    },
    leftUndone() {
      if (!judged()) return undefined;
      const { job, service, run, place, others } = refused!;
      const { messages } = runs[run]!;
      const missing = others - othersAfter(messages, place, besides(run, service));
      const refusal = `When ${service} refused the message ${JSON.stringify(messages[place]!.id)} of the job ${job} with HTTP 422, the job`;
      if (missing > 0)
        return `${refusal} did not send ${missing} of the ${others} other ${others === 1 ? "message" : "messages"} that it had for ${service}. Note the result of each message, and go on with the next one.`;
      return refused!.alone && unclear() && besides(run, service).every(({ after }) => after)
        ? `${refusal} ended, and only another run at the same time sent its other messages for ${service}. Without that run they stay unsent. Note the result of each message, and go on with the next one.`
        : undefined;
    },
  };
}

/** How long a service can ask the add-on to wait, in seconds. */
const LONGEST_WAIT_S = 2 * 3_600;

/** What a fault knows of the message that meets it. */
interface Meeting {
  readonly random: InvariantRandom;
  /** The answer of the service when it takes the message. */
  readonly accept: () => Promise<OutsideAnswer>;
  /** Write into the trace what the service does. */
  tell(what: string): void;
  /** Let the service answer HTTP 503 to this many messages after this one. */
  stayDown(messages: number): void;
  /** Let a person change the entry that the message names, or another one, and say what they did. */
  change(): Promise<string | undefined>;
  /** Let an admin decide on a request for time off or on a timesheet, and say what they did. */
  decide(): Promise<string | undefined>;
}

/** What goes wrong at an outside service when a message of a job arrives. */
export interface ServiceFault {
  readonly name: DefaultName;
  /** Whether it can happen to this add-on. */
  readonly applies: (facts: Declared) => boolean;
  answer(meeting: Meeting): OutsideAnswer | Promise<OutsideAnswer>;
}

const sendsMessages = ({ messages }: Declared) => messages;

export const SERVICE_FAULTS: readonly ServiceFault[] = [
  {
    name: "an outside service refuses a message",
    applies: sendsMessages,
    answer({ tell }) {
      tell("refuses with HTTP 422");
      return 422;
    },
  },
  {
    name: "an outside service is down",
    applies: sendsMessages,
    answer({ random, tell, stayDown }) {
      const more = random.int(3);
      stayDown(more);
      tell(`answers HTTP 503${more ? `, also to the next ${more}` : ""}`);
      return 503;
    },
  },
  {
    name: "an outside service asks to wait",
    applies: sendsMessages,
    answer({ random, tell }) {
      const retryAfter = 1 + random.int(LONGEST_WAIT_S);
      tell(`answers HTTP 429 and asks to wait ${retryAfter} s`);
      return { status: 429, retryAfter };
    },
  },
  {
    name: "the answer of an outside service gets lost",
    applies: sendsMessages,
    async answer({ accept, tell }) {
      tell("takes it, and its answer gets lost");
      await accept();
      return "drop" as const;
    },
  },
  {
    name: "a person changes an entry while an outside service answers",
    // The message can be a picture of its time, so only an add-on that hears of the change has to do something about it.
    applies: ({ messages, events }) =>
      messages &&
      ["TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED"].every((name) => events.includes(name)),
    async answer({ accept, tell, change }) {
      const what = await change();
      if (what) tell(`answers late, and meanwhile ${what}`);
      return accept();
    },
  },
  {
    name: "an admin decides on a request while an outside service answers",
    applies: (facts) => hearsOfTimeOff(facts) || hearsOfTimesheets(facts),
    async answer({ accept, tell, decide }) {
      const what = await decide();
      if (what) tell(`answers late, and meanwhile ${what}`);
      return accept();
    },
  },
];

/** The fault that plays a run once more: see `refused` of {@link watchMessages}. */
export const FIRST_REFUSED = {
  name: "an outside service refuses the first of several messages",
  applies: sendsMessages,
} as const satisfies Omit<ServiceFault, "answer">;

/**
 * Services that fail as a seed chooses. In each run of a job, a message that arrives meets one of `faults` with the
 * chance `rate`, until one did. After `recover` the services take everything, until `failAgain`.
 */
export function failingServices(
  faults: readonly ServiceFault[],
  randomOf: (run: number) => InvariantRandom,
  rate: number,
  met: (name: DefaultName, line: string) => void,
  people: {
    change(random: InvariantRandom, about: string): Promise<string | undefined>;
    decide(random: InvariantRandom): Promise<string | undefined>;
  },
): { readonly answer: MessageAnswer; recover(): void; failAgain(): void } {
  /** The random source of each run without a fault so far. Runs at the same time do not change each other's. */
  const sources = new Map<number, InvariantRandom | undefined>();
  /** How many more messages a service answers with 503. */
  const down = new Map<string, number>();
  let failing = true;
  return {
    async answer({ job, run, service, id }, accept, body) {
      if (!failing) return accept();
      const left = down.get(service) ?? 0;
      if (left) {
        down.set(service, left - 1);
        return 503;
      }
      if (!sources.has(run)) sources.set(run, randomOf(run));
      const random = sources.get(run);
      const fault = random?.chance(rate) ? random.pick(faults) : undefined;
      if (!random || !fault) return accept();
      sources.set(run, undefined);
      return fault.answer({
        random,
        accept,
        tell: (what) =>
          met(
            fault.name,
            `${service} ${what}: the message ${JSON.stringify(id)} of the job ${job}`,
          ),
        stayDown: (messages) => void down.set(service, messages),
        change: () => people.change(random, `${id} ${body}`),
        decide: () => people.decide(random),
      });
    },
    recover() {
      failing = false;
      down.clear();
    },
    failAgain() {
      failing = true;
    },
  };
}
