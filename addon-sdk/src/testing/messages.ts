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
  /** How many other messages the run gave to the service after it. */
  readonly others: number;
}

/** A job that had messages for a service. */
export interface MessageSender {
  readonly job: string;
  readonly service: string;
  /** Whether it had several in one run. */
  readonly several: boolean;
  /** The first message of the first such run that can come again. A run during which a person changed something cannot. */
  readonly first?: FirstMessage;
}

export interface WatchedMessages {
  /** The add-on to start. Its jobs note each message. */
  readonly addon: CompiledAddon;
  /** Answer the messages at this receiver. The result is the receiver for the test, which sets its own answers there. */
  attach(receiver: OutsideReceiver): OutsideReceiver;
  /** A person changes something now. The change can give the runs at this time more messages, or fewer. */
  changes(): void;
  /** Each job and service that had a message. A run that failed at its only message does not say how many it had. */
  senders(): MessageSender[];
  /** Whether the run whose first message was refused has ended. */
  readonly over: boolean;
  /** What that run left undone, as a sentence. */
  leftUndone(): string | undefined;
}

/** The request header that tells the receiver which message a call brings. */
const MARK = "x-addon-test-message";

/** How many other messages a run gave to the same service after the one at `place`. */
function othersAfter(messages: readonly JobMessage[], place: number): number {
  const { service, id } = messages[place]!;
  const later = messages.slice(place + 1).filter((message) => message.service === service);
  return new Set(later.map((message) => message.id).filter((other) => other !== id)).size;
}

/**
 * Note the messages of the add-on's jobs. `answer` decides what a service says to each. With `refused`, a message of
 * an earlier test with the same steps, the service refuses this one for good and then takes every other one.
 */
export function watchMessages(
  addon: CompiledAddon,
  answer: MessageAnswer = (_message, accept) => accept(),
  refused?: FirstMessage,
): WatchedMessages {
  type Noted = { -readonly [Key in keyof JobMessage]: JobMessage[Key] };
  const runs: {
    readonly job: string;
    readonly messages: Noted[];
    ended: boolean;
    failed: boolean;
    changed: boolean;
  }[] = [];
  const watched =
    <C extends Pick<AddonJobContext, "deliver" | "fence">>(
      job: string,
      work: (ctx: C) => unknown,
    ) =>
    async (ctx: C) => {
      const run = runs.length;
      const noted = {
        job,
        messages: [] as Noted[],
        ended: false,
        failed: false,
        changed: false,
      };
      runs.push(noted);
      const deliver = (service: string, message: DeliveryMessage) => {
        const place = noted.messages.push({ job, run, service, id: message.id, sent: false }) - 1;
        const headers = { ...message.headers, [MARK]: `${run} ${place}` };
        return ctx.deliver(service as never, { ...message, headers });
      };
      try {
        return await work({ ...ctx, deliver });
      } catch (error) {
        noted.failed = true;
        throw error;
      } finally {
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
  const over = () => Boolean(target()?.sent && runs[refused!.run]!.ended);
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
          const others = ended && !changed && place >= 0 ? othersAfter(messages, place) : 0;
          const first = known?.first ?? (others ? { job, service, run, place, others } : undefined);
          const several = known?.several || othersAfter(messages, given) > 0;
          if (failed && !several) continue;
          found.set(key, { job, service, several, ...(first && { first }) });
        }
      return [...found.values()];
    },
    get over() {
      return over();
    },
    leftUndone() {
      if (!over()) return undefined;
      const { job, service, run, place, others } = refused!;
      const { messages } = runs[run]!;
      const missing = others - othersAfter(messages, place);
      return missing > 0
        ? `When ${service} refused the message ${JSON.stringify(messages[place]!.id)} of the job ${job} with HTTP 422, the job did not send ${missing} of the ${others} other ${others === 1 ? "message" : "messages"} that it had for ${service}. Note the result of each message, and go on with the next one.`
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
