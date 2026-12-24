import { loadAll } from "../shared/once";
import type { SqlDatabase, SqlStatement } from "../stores/sql";

/**
 * A test's clock. Work that runs on it does not wait in real time: when the work has nothing left to do but wait, the
 * clock goes straight to the end of the earliest wait. So the order of events is the order that a real clock gives:
 * a wait lets all other work run first, and two waits end in the order of their times.
 *
 * It holds every wait that starts inside `run`: the timers of the runtime (`setTimeout`, `setInterval`,
 * `AbortSignal.timeout`, `node:timers/promises`), and so the pauses of the Clockify SDK, `writeOnce`, `ctx.sleep`, the
 * request budget and the job runner, which have no other hook in common. Code outside `run` keeps the real timers.
 */
export interface VirtualTime {
  /** Epoch milliseconds on this clock. */
  now(): number;
  /**
   * What the add-on reads as the time: `now()` and one millisecond for each event so far. Code takes no time on this
   * clock, but two requests never come at the same millisecond, and an add-on may compare their times. The sum keeps
   * an hour of `advance` at least an hour for the add-on.
   */
  addonNow(): number;
  /** A request reaches the add-on, or its schedule runs. */
  event(): void;
  /** Run work whose waits pass on this clock. */
  run<T>(work: () => T): T;
  /** Wait `ms` on this clock, as any code on it does. */
  sleep(ms: number): Promise<void>;
  /** Let `ms` pass and wait until the add-on has answered each delivery of Clockify that was due by then. */
  advance(ms: number): Promise<void>;
  /** Do real input and output, such as a database call. The clock waits for its end, at most as long as a real clock. */
  outside<T>(work: () => Promise<T>): Promise<T>;
  /** Drop the waits that are left. They never end. */
  close(): void;
}

/** The emulator's clock, which moves with this one. */
export interface DrivenClock {
  now(): number;
  advance(ms: number): Promise<void>;
  readonly events?: readonly { readonly status: string; readonly dueAt?: number }[];
}

type Callback = (...args: unknown[]) => void;

/** Turns of the event loop without any news after which the work on the clock has nothing to do but wait. */
const QUIET_TURNS = 3;
/**
 * A long wait is often the deadline of work that the clock cannot see, such as the first import of a module. While the
 * process has such work, or a child process, a long wait ends only after this much real time without any news.
 */
const LONG_WAIT_MS = 5_000;
const LONG_WAIT_QUIET_MS = 50;
/** How often to look at an open socket or child process: nothing tells when it stops keeping the process alive. */
const HANDLE_POLL_MS = 10;
const MAX_TIMER_MS = 2_147_483_647;

/** The parts of Node that this module needs. The `testing` entry stays portable, so it never imports them. */
interface Hooks {
  readonly AsyncLocalStorage: new <T>() => {
    getStore(): T | undefined;
    run<R>(store: T, work: () => R): R;
    exit<R>(work: () => R): R;
  };
  readonly AsyncResource: { bind(work: () => void): () => void };
  createHook(hooks: {
    init(id: number, type: string, trigger: number, resource: object): void;
    before(id: number): void;
    destroy(id: number): void;
    /** A report of each promise costs time and says nothing here. Node 22 does not know this option. */
    trackPromises: false;
  }): { enable(): void; disable(): void };
}
/** What the runtime keeps open: a socket, a child process, a message port, or a timer of `node:timers`. */
interface Handle {
  hasRef(): boolean;
}
type TimersPromises = {
  setTimeout: (ms?: number, value?: unknown, options?: WaitOptions) => Promise<unknown>;
};
interface WaitOptions {
  readonly signal?: AbortSignal;
  readonly ref?: boolean;
}

/** A module of Node, for a file that a Worker can load too. */
export function builtin<T>(name: string): T {
  const { process } = globalThis as {
    process?: { getBuiltinModule?: (name: string) => unknown };
  };
  const found = process?.getBuiltinModule?.(name);
  if (!found) throw new Error("The test harness needs Node 22.13 or later.");
  return found as T;
}

/** What `setTimeout` and `setInterval` return on the clock. It has the methods of a Node timer. */
class VirtualTimer {
  /** Whether it moves the clock on its own. A deadline does that only while a call into `run` waits for its answer. */
  held: boolean | "deadline" = true;
  /** When it started in real time. */
  since = 0;
  constructor(
    private readonly clock: Clock,
    /** When it ends on the clock. */
    public at: number,
    readonly order: number,
    readonly delay: number,
    readonly every: boolean,
    readonly fire: () => void,
    /** A wait of the harness itself: it is no deadline, and the emulator's due deliveries come before it. */
    public delivers = false,
  ) {}
  ref() {
    this.held = true;
    this.clock.news();
    return this;
  }
  unref() {
    this.held = false;
    this.clock.news();
    return this;
  }
  hasRef() {
    return this.held === true;
  }
  refresh() {
    if (this.clock.remove(this)) this.clock.add(this, this.clock.now() + this.delay);
    return this;
  }
  close() {
    this.clock.remove(this);
    return this;
  }
}

/** The runtime's own functions while the timers are replaced. */
interface Real {
  readonly setTimeout: typeof globalThis.setTimeout;
  readonly clearTimeout: typeof globalThis.clearTimeout;
  readonly setInterval: typeof globalThis.setInterval;
  readonly clearInterval: typeof globalThis.clearInterval;
  readonly setImmediate: (work: () => void) => unknown;
  readonly performanceNow: () => number;
}

let real: Real | undefined;
let restore: (() => void) | undefined;
let users = 0;
let scope: InstanceType<Hooks["AsyncLocalStorage"]> | undefined;
const current = () => scope?.getStore() as Clock | undefined;

const later = (ms: number) =>
  new Promise<void>((resolve) => void real!.setTimeout(() => resolve(), ms));

/** Node's rule for a delay: a whole number of milliseconds from 1 to the largest timer. */
const delayOf = (ms: unknown) => {
  const value = Number(ms);
  return value >= 1 && value <= MAX_TIMER_MS ? Math.trunc(value) : 1;
};

/** `setTimeout` of `node:timers/promises` on a clock. */
function waitOn(clock: Clock, ms: unknown, value: unknown, options: WaitOptions = {}) {
  return new Promise((resolve, reject) => {
    const { signal } = options;
    const abort = () => {
      timer.close();
      reject(
        Object.assign(new Error("The operation was aborted", { cause: signal?.reason }), {
          name: "AbortError",
          code: "ABORT_ERR",
        }),
      );
    };
    const timer = clock.timer(
      () => {
        signal?.removeEventListener("abort", abort);
        resolve(value);
      },
      ms,
      false,
    );
    if (options.ref === false) timer.unref();
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
}

/** The runtime's names of work that ends with one callback: files, hashes, key derivation, name lookups, immediates. */
const ONE_CALLBACK =
  /^(?!HTTP).*REQ|^(?:TCPCONNECT|PIPECONNECT|WRITE|SHUTDOWN|UDPSEND|QUERY)WRAP$|^Immediate$/;
/** The runtime's names of what stays open while nothing happens: the standard streams, a server and a watched file. */
const STANDING = /^(?:PipeWrap|TTYWrap|TCPServerWrap|PipeServerWrap|SignalWrap|FSEventWrap)$/;

/** The clocks that run now. */
const clocks = new Set<Clock>();
/** Calls that a stand-in for an outside service took and has not answered. */
let held = 0;
/** Work with one callback that code on no clock started. */
let elsewhere = 0;
/** The sockets that a server of this process accepted. One stays open between two requests. */
const accepted = new Map<number, Handle>();

/**
 * A stand-in for an outside service took a call and does not answer it yet. No work goes on for it, so a clock does not
 * wait for the answer in real time. Call the result when the answer goes out or the caller has gone.
 */
export function holdCall(): () => void {
  const change = (by: number) => {
    held += by;
    for (const clock of clocks) clock.news();
  };
  change(1);
  let over = false;
  return () => {
    if (!over) change(-1);
    over = true;
  };
}

/**
 * What the process does that no clock can see: `busy` for work that ends by itself, such as a file, a real timer or a
 * request, and `child` for a child process, which may do something or not.
 */
function unseen(): "nothing" | "child" | "busy" {
  if (elsewhere) return "busy";
  const { process } = globalThis as unknown as {
    process: { getActiveResourcesInfo(): readonly string[] };
  };
  // The callers of the held calls wait too.
  let sockets = -held;
  for (const socket of accepted.values()) if (socket.hasRef()) sockets--;
  let child = false;
  for (const name of process.getActiveResourcesInfo())
    if (name === "TCPSocketWrap") sockets++;
    else if (name === "ProcessWrap") child = true;
    else if (!STANDING.test(name)) return "busy";
  return sockets > 0 ? "busy" : child ? "child" : "nothing";
}

/**
 * Count the work that code hands to the runtime, whichever module it uses: for its clock, or as work elsewhere. The
 * runtime names each piece when it starts and calls back when it ends.
 */
function watchWork(): () => void {
  const { createHook } = builtin<Hooks>("node:async_hooks");
  const pending = new Map<number, () => void>();
  const servers = new Set<number>();
  const busyElsewhere = () => {
    elsewhere++;
    return () => void elsewhere--;
  };
  /** Requests of `node:http`. They have a callback for each part of the answer. */
  const requests = new Set<number>();
  const ended = (id: number) => {
    pending.get(id)?.();
    pending.delete(id);
  };
  const hook = createHook({
    trackPromises: false,
    init(id, type, trigger, resource) {
      if (type === "PROMISE") return;
      if (type === "TCPSERVERWRAP") servers.add(id);
      else if (type === "TCPWRAP" && servers.has(trigger)) accepted.set(id, resource as Handle);
      const clock = current();
      const busy = clock ? () => clock.busy() : busyElsewhere;
      // A hash or a compressor is work from the call that starts it. A synchronous one returns an array.
      const start = type === "ZLIB" ? "write" : "run" in resource ? "run" : undefined;
      // An answer may come from a child process that starts for it.
      const answers = !clock && held > 0 && type === "PROCESSWRAP";
      if (type === "HTTPCLIENTREQUEST") requests.add(id);
      else if (type !== "ZLIB" && !answers && !ONE_CALLBACK.test(type)) {
        if (type !== "TCPSERVERWRAP" && "hasRef" in resource) clock?.open(resource as Handle);
        return;
      }
      if (!start) return void pending.set(id, busy());
      const job = resource as Record<string, (...args: unknown[]) => unknown>;
      const original = job[start]!;
      job[start] = function (...args) {
        const result = original.apply(this, args);
        if (!Array.isArray(result)) pending.set(id, busy());
        return result;
      };
    },
    before(id) {
      if (!requests.has(id)) ended(id);
    },
    destroy(id) {
      requests.delete(id);
      servers.delete(id);
      accepted.delete(id);
      ended(id);
    },
  });
  hook.enable();
  return () => {
    hook.disable();
    pending.clear();
    accepted.clear();
    elsewhere = 0;
  };
}

/** A value that all asynchronous work sees which `run` started, however late it goes on. */
export const followed = <T>() => new (builtin<Hooks>("node:async_hooks").AsyncLocalStorage)<T>();

/** Replace the runtime's timers for code that runs on a clock. Other code gets the real ones through the same names. */
function install() {
  const { AsyncLocalStorage } = builtin<Hooks>("node:async_hooks");
  scope ??= new AsyncLocalStorage<unknown>();
  const target = globalThis as unknown as Record<string, unknown>;
  const kept = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    fetch: globalThis.fetch,
  };
  const { performance } = globalThis;
  const performanceNow = performance.now.bind(performance);
  const ownPerformanceNow = Object.getOwnPropertyDescriptor(performance, "now");
  real = {
    ...kept,
    setImmediate: target.setImmediate as Real["setImmediate"],
    performanceNow,
  };
  const start =
    (every: boolean, original: Callback) =>
    (work: Callback, ms?: unknown, ...args: unknown[]) => {
      const clock = current();
      return clock
        ? clock.timer(() => work(...args), ms, every)
        : (original as (...all: unknown[]) => unknown)(work, ms, ...args);
    };
  const stop = (original: (timer: never) => void) => (timer: unknown) =>
    timer instanceof VirtualTimer ? void timer.close() : original(timer as never);
  const promises = builtin<TimersPromises>("node:timers/promises");
  const { syncBuiltinESMExports } = builtin<{ syncBuiltinESMExports(): void }>("node:module");
  const delay = promises.setTimeout;
  const wait: TimersPromises["setTimeout"] = (ms, value, options) => {
    const clock = current();
    return clock ? waitOn(clock, ms, value, options) : delay(ms, value, options);
  };
  Object.assign(target, {
    setTimeout: Object.defineProperty(
      start(false, kept.setTimeout as unknown as Callback),
      Symbol.for("nodejs.util.promisify.custom"),
      { value: wait },
    ),
    setInterval: start(true, kept.setInterval as unknown as Callback),
    clearTimeout: stop(kept.clearTimeout),
    clearInterval: stop(kept.clearInterval),
    fetch: ((input, init) => {
      const clock = current();
      return clock ? clock.outside(() => kept.fetch(input, init)) : kept.fetch(input, init);
    }) satisfies typeof fetch,
  });
  promises.setTimeout = wait;
  syncBuiltinESMExports();

  Object.defineProperty(performance, "now", {
    configurable: true,
    writable: true,
    value: () => current()?.elapsed() ?? performanceNow(),
  });
  const timeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => {
    const clock = current();
    if (!clock) return timeout.call(AbortSignal, ms);
    const controller = new AbortController();
    const timer = clock.timer(
      () =>
        controller.abort(
          new DOMException("The operation was aborted due to timeout", "TimeoutError"),
        ),
      ms,
      false,
    );
    timer.held = "deadline";
    return controller.signal;
  };
  const stopWatching = watchWork();

  return () => {
    Object.assign(target, kept);
    promises.setTimeout = delay;
    syncBuiltinESMExports();
    if (ownPerformanceNow) Object.defineProperty(performance, "now", ownPerformanceNow);
    else delete (performance as { now?: unknown }).now;
    AbortSignal.timeout = timeout;
    stopWatching();
  };
}

class Clock implements VirtualTime {
  private readonly timers: VirtualTimer[] = [];
  private readonly began: number;
  private time: number;
  private order = 0;
  /** Real work in flight, and the real time from which a wait beside it counts. */
  private inFlight = 0;
  private busySince = 0;
  /** Sockets, child processes and the like that this work opened. One that keeps a process alive is work. */
  private readonly handles = new Set<Handle>();
  /** Calls into `run` whose promise has not settled: somebody waits for them. */
  private calls = 0;
  /** Counts what happened: a wait that starts or is dropped, real work that starts or ends. */
  private happened = 0;
  private wake: (() => void) | undefined;
  /** The emulator makes its due deliveries, and may wait for the add-on to answer one. */
  private delivering = false;
  private delivery: Promise<void> | undefined;
  private failed: { readonly error: unknown } | undefined;
  private driving = false;
  private closed = false;
  private seen = 0;

  constructor(
    private readonly emulator: DrivenClock,
    private readonly deliver: (ms: number) => Promise<void>,
  ) {
    this.began = this.time = emulator.now();
    clocks.add(this);
  }

  now() {
    return Math.max(this.time, this.emulator.now());
  }

  addonNow() {
    return this.now() + this.seen;
  }

  event() {
    this.seen++;
  }

  elapsed() {
    return this.now() - this.began;
  }

  run<T>(work: () => T): T {
    if (this.closed) return work();
    const result = scope!.run(this, work);
    if (result instanceof Promise) {
      this.calls++;
      const ended = () => {
        this.calls--;
        this.news();
      };
      result.then(ended, ended);
    }
    return result;
  }

  news() {
    this.happened++;
    this.wake?.();
    this.wake = undefined;
    if (!this.driving && !this.closed) {
      this.driving = true;
      void scope!.exit(() => this.drive());
    }
  }

  add(timer: VirtualTimer, at: number) {
    if (this.closed) return;
    timer.at = at;
    timer.since = real!.performanceNow();
    const after = this.timers.findIndex(
      (other) => other.at > at || (other.at === at && other.order > timer.order),
    );
    this.timers.splice(after < 0 ? this.timers.length : after, 0, timer);
    this.news();
  }

  remove(timer: VirtualTimer) {
    const index = this.timers.indexOf(timer);
    if (index < 0) return false;
    this.timers.splice(index, 1);
    this.news();
    return true;
  }

  timer(work: () => void, ms: unknown, every: boolean, delivers = false): VirtualTimer {
    const { AsyncResource } = builtin<Hooks>("node:async_hooks");
    const delay = delivers ? Number(ms) : delayOf(ms);
    const at = this.now() + delay;
    const fire = AsyncResource.bind(work);
    const timer = new VirtualTimer(this, at, this.order++, delay, every, fire, delivers);
    this.add(timer, at);
    return timer;
  }

  sleep(ms: number): Promise<void> {
    return this.run(() => new Promise<void>((done) => void this.timer(done, ms, false)));
  }

  async advance(ms: number): Promise<void> {
    if (!Number.isSafeInteger(ms) || ms < 0)
      throw new RangeError("Advance the clock by a whole number of milliseconds, 0 or more.");
    await this.run(() => new Promise<void>((done) => void this.timer(done, ms, false, true)));
    await this.delivery;
    const { failed } = this;
    this.failed = undefined;
    if (failed) throw failed.error;
  }

  /** Real work starts. Call the result when it ends. */
  busy(): () => void {
    if (!this.working()) this.busySince = real!.performanceNow();
    this.inFlight++;
    this.news();
    return () => {
      this.inFlight--;
      this.news();
    };
  }

  open(handle: Handle) {
    if (!this.working()) this.busySince = real!.performanceNow();
    this.handles.add(handle);
    this.news();
  }

  /** Whether real work is in flight. */
  private working() {
    return this.inFlight > 0 || this.holding();
  }

  /** Whether something that this work opened keeps the process alive. */
  private holding() {
    for (const handle of this.handles) if (handle.hasRef()) return true;
    return false;
  }

  /** Whether all work in flight is a call that its service holds. Only other work of the process could answer it. */
  private unanswered() {
    return this.inFlight > 0 && this.inFlight <= held && !this.holding() && unseen() !== "busy";
  }

  outside<T>(work: () => Promise<T>): Promise<T> {
    const result = scope!.exit(work);
    const ended = this.busy();
    result.then(ended, ended);
    return result;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clocks.delete(this);
    this.timers.length = 0;
    this.handles.clear();
    this.wake?.();
    if (!--users) {
      restore!();
      restore = undefined;
    }
  }

  /** Move the clock from wait to wait until none is left that somebody waits for. */
  private async drive() {
    try {
      while (!this.closed) {
        const { timers, emulator } = this;
        // A delivery that waited for the add-on held the emulator's clock back.
        if (!this.delivering && emulator.now() < this.time) this.moveEmulator(this.time);
        const waited = timers.some(({ held }) => (held === "deadline" ? this.calls > 0 : held));
        const next = waited ? timers[0]! : undefined;
        if (!next && !this.delivering) return;
        if (!next) await this.nextNews();
        else if (!(await this.quiet(next))) continue;
        else if (!this.delivering && (emulator.now() < next.at || next.delivers))
          this.moveEmulator(next.at, next);
        else this.end(next);
      }
    } finally {
      this.driving = false;
    }
  }

  private nextNews() {
    return new Promise<void>((resolve) => (this.wake = resolve));
  }

  /** Whether the work has nothing to do but wait for `next`. False when something happened meanwhile. */
  private async quiet(next: VirtualTimer): Promise<boolean> {
    const seen = this.happened;
    const same = () => this.happened === seen && !this.closed;
    if (this.unanswered()) {
      await later(LONG_WAIT_QUIET_MS);
      return same() && this.unanswered();
    }
    if (this.working()) {
      // Real work, such as a request to a local server, may take as long as on a real clock.
      const waited = real!.performanceNow() - Math.max(next.since, this.busySince);
      const left = next.at - this.now() - waited;
      if (left <= 0) return true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.nextNews(),
        new Promise<void>((resolve) => {
          timer = real!.setTimeout(
            resolve,
            // Nothing tells when the work ends that a held call may wait for.
            Math.min(
              left,
              held ? LONG_WAIT_QUIET_MS : this.inFlight ? MAX_TIMER_MS : HANDLE_POLL_MS,
            ),
          );
        }),
      ]);
      real!.clearTimeout(timer);
      return false;
    }
    for (let turn = 0; turn < QUIET_TURNS; turn++) {
      await new Promise<void>((resolve) => void real!.setImmediate(resolve));
      if (!same()) return false;
    }
    if (!next.delivers && next.at - this.now() >= LONG_WAIT_MS && unseen() !== "nothing")
      await later(LONG_WAIT_QUIET_MS);
    return same();
  }

  /** Move the emulator's clock to `to`, or to its next delivery before that. */
  private moveEmulator(to: number, wait?: VirtualTimer) {
    let target = to;
    for (const { status, dueAt } of this.emulator.events ?? [])
      if (
        dueAt !== undefined &&
        dueAt > this.emulator.now() &&
        (status === "PENDING" || status === "RETRYING")
      )
        target = Math.min(target, dueAt);
    if (wait && target === to) wait.delivers = false;
    this.delivering = true;
    const ended = () => {
      this.delivering = false;
      this.news();
    };
    this.delivery = this.run(() => this.deliver(target - this.emulator.now())).then(
      ended,
      (error: unknown) => {
        this.failed ??= { error };
        ended();
      },
    );
  }

  private end(timer: VirtualTimer) {
    this.time = Math.max(this.now(), timer.at);
    this.busySince = real!.performanceNow();
    this.timers.splice(this.timers.indexOf(timer), 1);
    if (timer.every) this.add(timer, this.time + timer.delay);
    this.happened++;
    timer.fire();
  }
}

/** A clock that starts at the emulator's time and moves the emulator's clock with it. Close it after the run. */
export async function virtualTime(emulator: DrivenClock): Promise<VirtualTime> {
  // The clock cannot see a load, and with a loader in another thread not even the question for a loaded module. So a
  // deadline could end meanwhile.
  await loadAll();
  const deliver = emulator.advance.bind(emulator);
  if (!users++) restore = install();
  const clock = new Clock(emulator, deliver);
  // Everyone who lets time pass moves both clocks.
  emulator.advance = (ms) => clock.advance(ms);
  return clock;
}

/** The same database, whose calls are real work to the clock. `wait` can hold a call back. */
export function databaseOn(
  time: VirtualTime,
  db: SqlDatabase,
  wait: (statements: readonly SqlStatement[]) => Promise<void> | undefined = () => undefined,
): SqlDatabase {
  const call = <T>(statements: readonly SqlStatement[], work: () => Promise<T>) => {
    const over = wait(statements);
    return over ? over.then(() => time.outside(work)) : time.outside(work);
  };
  return {
    dialect: db.dialect,
    run: (statement) => call([statement], () => db.run(statement)),
    atomic: (statements) => call(statements, () => db.atomic(statements)),
    ...(db.queries && { queries: db.queries }),
    ...(db.withMigrationLock && {
      withMigrationLock: (namespace, work) =>
        time.outside(() =>
          db.withMigrationLock!(namespace, (locked) =>
            time.run(() => work(databaseOn(time, locked))),
          ),
        ),
    }),
    ...(db.close && { close: () => db.close!() }),
  };
}
