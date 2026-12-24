import { describe, expect, it, onTestFinished, vi } from "vitest";
import { AddonDefinitionError, defineAddon, OutsideAddressError } from "../src/define";
import {
  openOutside,
  type OutsideDeclarations,
  type OutsideService,
  type TypedOutsideService,
} from "../src/define/outside";
import { serve } from "../src/runtime/node";
import { worker } from "../src/runtime/worker";
import { checkInvariants, outsideReceiver, type OutsideReceiver } from "../src/testing";
import { bareWorld } from "./bare-world";

const mail = {
  address: { variable: "MAIL_API_URL" },
  sends: ["the hours of each person"],
  variables: {
    MAIL_API_KEY: { type: "secret", description: "The API key." },
    MAIL_FROM: { type: "email", description: "The sender." },
  },
} as const;
const hook = { address: { typedBy: "ADMINS" }, sends: ["the hours"] } as const;
const chat = { address: { url: "https://chat.example.com/api/v2" }, sends: ["the hours"] } as const;
const valid = {
  MAIL_API_URL: "https://mail.example.com/v1",
  MAIL_API_KEY: "key-1",
  MAIL_FROM: "Reports <reports@example.com>",
};

type Hooked = { hook: TypedOutsideService };

async function open(outside: OutsideDeclarations, more: object = {}, values: object = {}) {
  const receiver = await outsideReceiver(outside);
  onTestFinished(() => receiver.close());
  const { services } = await openOutside(outside, {
    variables: { ...valid, ...values, OUTSIDE_LOCAL_ORIGIN: receiver.origin },
    ...more,
  });
  return {
    receiver,
    services: services as { mail: OutsideService; chat: OutsideService; hook: TypedOutsideService },
  };
}

const addon = (outside?: OutsideDeclarations) =>
  defineAddon({
    key: "outside-test",
    name: "Outside",
    ...(outside && { outside }),
    onInstalled: (ctx) =>
      (ctx.outside as { mail?: OutsideService }).mail
        ?.fetch("/messages", { method: "POST", body: "hello" })
        .then(() => undefined),
    onDeleted: (ctx) =>
      (ctx.outside as { mail?: OutsideService }).mail
        ?.fetch("/removed", { method: "POST", body: "bye" })
        .then(() => undefined),
  } as Parameters<typeof defineAddon>[0]);

describe("the operator's variables", () => {
  it("refuses to start with a missing or malformed one, and names it without its value", async () => {
    const start = (env: object) =>
      serve(addon({ mail }), {
        env: { CLOCKIFY_PARENT_ORIGIN: "https://app.clockify.me", ...env },
        publicOrigin: "https://addon.example.com",
        listener: false,
        store: "memory",
      }).then(
        (running) => running.close(),
        (error: unknown) => error as Error,
      );
    const missing = await start({});
    expect(missing).toBeInstanceOf(AddonDefinitionError);
    for (const name of ["MAIL_API_URL", "MAIL_API_KEY", "MAIL_FROM"])
      expect(missing?.message).toContain(`Set ${name}`);
    for (const [name, value] of [
      ["MAIL_API_URL", "http://mail.example.com"],
      ["MAIL_API_URL", "https://user:pw@mail.example.com"],
      ["MAIL_API_URL", "mail-service"],
      ["MAIL_API_URL", "http://192.168.1.20:4400/api"],
      ["MAIL_API_URL", "http://127.0.0.1.example.com"],
      ["MAIL_API_URL", "http://user:pw@127.0.0.1:4400"],
      ["MAIL_API_KEY", "bad\nkey"],
      ["MAIL_FROM", "not-an-address"],
      ["OUTSIDE_LOCAL_ORIGIN", "https://mail.example.com"],
      ["OUTSIDE_LOCAL_ORIGIN", "http://10.0.0.8"],
    ] as const) {
      const error = await start({ ...valid, [name]: value });
      expect(error?.message, `${name}=${value}`).toContain(`${name} is malformed`);
      expect(error?.message).not.toContain(value);
    }
    expect(await start(valid)).toBeUndefined();
  });

  it("answers 503 on a Worker, starts once the value is set, and an add-on without services needs none", async () => {
    const errors: string[] = [];
    const running = worker(addon({ mail }), {
      publicOrigin: "https://addon.example.com",
      parentOrigin: "https://app.clockify.me",
      store: "memory",
      onError: (error) => errors.push(String(error)),
    });
    const ask = (env: object) =>
      running.fetch(new Request("https://addon.example.com/healthz"), env);
    expect((await ask({ ...valid, MAIL_FROM: "" })).status).toBe(503);
    expect(errors.join()).toContain("Set MAIL_FROM");
    expect((await ask(valid)).status).toBe(200);
    expect((await ask({ ...valid, MAIL_FROM: "x" })).status).toBe(503);
  });
});

describe("a service on the operator's own computer", () => {
  it("is called over plain http when the operator's variable gives its address", async () => {
    const receiver = await outsideReceiver({ mail });
    onTestFinished(() => receiver.close());
    const { services } = await openOutside(
      { mail },
      { variables: { ...valid, MAIL_API_URL: `${receiver.origin}/api` } },
    );
    const answer = await (services as { mail: OutsideService }).mail.fetch("/messages?draft=1", {
      method: "POST",
      body: "hello",
    });
    expect(answer.status).toBe(200);
    expect(receiver.calls.map(({ method, path }) => [method, path])).toEqual([
      ["POST", "/api/messages?draft=1"],
    ]);
  });

  it("is refused when a person types its address or the author fixes it in the spec", async () => {
    const { services } = await openOutside({ hook }, {});
    const typed = (services as Hooked).hook;
    expect(typed.problem("http://127.0.0.1:4400/hook")).toBeDefined();
    await expect(typed.fetch("http://127.0.0.1:4400/hook")).rejects.toThrow(OutsideAddressError);
    const fixed = addon({ chat: { ...chat, address: { url: "http://127.0.0.1:4400" } } });
    await expect(fixed.compile()).rejects.toThrow(/address\.url must be an https URL/);
  });
});

describe("a variable of the add-on itself", () => {
  const variables = { LICENSE_KEY: { type: "secret", description: "The license." } } as const;
  const licensed = (seen: unknown[] = []) =>
    defineAddon({
      key: "licensed",
      name: "Licensed",
      variables,
      onInstalled: (ctx) => void seen.push(ctx.variables),
      onDeleted: (ctx) => void seen.push(ctx.variables),
    });

  it("is needed at the start, and each handler reads it, the removal included", async () => {
    await expect(
      licensed().instantiate({ variables: {}, parentOrigin: "https://app.clockify.me" }),
    ).rejects.toThrow("Set LICENSE_KEY: the add-on needs it.");
    const seen: unknown[] = [];
    const report = await checkInvariants({
      ...bareWorld,
      addon: licensed(seen),
      runs: 1,
      length: 1,
      steps: [{ name: "nothing", run: () => undefined }],
      invariants: [{ name: "it runs", check: (world) => world.compared(1, "a run") }],
    });
    expect(report.failures).toEqual([]);
    expect(seen).toEqual(seen.map(() => ({ LICENSE_KEY: "example-secret-value" })));
    expect(seen.length).toBeGreaterThan(1);
  });

  it.each([
    ["PORT", "the runtime uses"],
    ["licenseKey", "capital letters"],
  ])("has a name of its own: %s", async (name, reason) => {
    const wrong = defineAddon({
      key: "licensed",
      name: "Licensed",
      variables: { [name]: variables.LICENSE_KEY },
    });
    await expect(wrong.compile()).rejects.toThrow(reason);
  });
});

describe("a declaration that contradicts itself", () => {
  it.each([
    [{ chat: { address: { url: "http://chat.example.com" }, sends: ["x"] } }, "address.url"],
    [{ chat: { address: { url: "https://chat.example.com" } } }, "neither what"],
    [{ mail: { ...mail, variables: { PORT: mail.variables.MAIL_FROM } } }, "the runtime uses"],
    [{ mail: { ...mail, variables: { MAIL_API_URL: mail.variables.MAIL_FROM } } }, "one type"],
    [{ mail: { ...mail, variables: { mailKey: mail.variables.MAIL_FROM } } }, "capital letters"],
  ] as [OutsideDeclarations, string][])("is refused: %j", async (outside, reason) => {
    await expect(addon(outside).compile()).rejects.toThrow(reason);
  });
});

describe("a call to an outside service", () => {
  it("continues the declared address and cannot leave it", async () => {
    const { receiver, services } = await open({ mail, chat });
    await services.mail.fetch("/messages?draft=1", { method: "POST", body: "hello" });
    await services.chat.fetch("");
    expect(receiver.calls.map(({ method, path, body }) => [method, path, body])).toEqual([
      ["POST", "/v1/messages?draft=1", "hello"],
      ["GET", "/api/v2", ""],
    ]);
    for (const path of ["https://other.example.com/", "../admin", "/%2e%2e/admin", "x/../../admin"])
      await expect(services.chat.fetch(path), path).rejects.toBeInstanceOf(OutsideAddressError);
    expect(receiver.calls).toHaveLength(2);
    expect(services.mail.variables).toEqual({
      MAIL_API_KEY: "key-1",
      MAIL_FROM: "Reports <reports@example.com>",
    });
  });

  it("keeps the declared query, adds one without a slash and takes a colon in a path", async () => {
    const { receiver, services } = await open(
      { mail, chat },
      {},
      { MAIL_API_URL: "https://mail.example.com/run?sig=KEY&v=1" },
    );
    for (const path of ["", "/x", "/x?a=1", "?a=1"]) await services.mail.fetch(path);
    for (const path of ["?a=1", "bot1:ABC/send", "users:batchGet", "//other.example.com/x"])
      await services.chat.fetch(path);
    expect(receiver.calls.map(({ path }) => path)).toEqual([
      "/run?sig=KEY&v=1",
      "/run/x?sig=KEY&v=1",
      "/run/x?sig=KEY&v=1&a=1",
      "/run?sig=KEY&v=1&a=1",
      "/api/v2?a=1",
      "/api/v2/bot1:ABC/send",
      "/api/v2/users:batchGet",
      "/api/v2/other.example.com/x",
    ]);
  });

  it("takes no body for a service whose declaration sends nothing", async () => {
    const reads = { sends: undefined, reads: ["holidays"] };
    const { receiver, services } = await open({
      chat: { ...chat, ...reads },
      hook: { ...hook, ...reads },
    });
    const init = { method: "POST", body: "a name" };
    await expect(services.chat.fetch("/x", init)).rejects.toThrow("outside.chat");
    await expect(services.hook.fetch("https://hooks.example.com/a", init)).rejects.toThrow(
      OutsideAddressError,
    );
    expect(receiver.calls).toEqual([]);
    expect((await services.chat.fetch("/x", { method: "POST" })).status).toBe(200);
  });

  it("gets the example that the spec has for this service and this path", async () => {
    const answers = { "": "no rates", "/latest": { EUR: 0.92 }, "/latest/week": [0.92, 0.93] };
    const rates = {
      address: { url: "https://rates.example.com/v1" },
      reads: ["the rates"],
      answers,
    };
    const { receiver, services } = await open({ chat: rates, hook });
    for (const [path, body] of [
      ["/latest?base=USD", '{"EUR":0.92}'],
      ["/latest/week", "[0.92,0.93]"],
      ["/other", "no rates"],
    ] as const)
      expect(await (await services.chat.fetch(path)).text()).toBe(body);
    // A service without examples gets the answer of one that took a message, whatever the path.
    const other = await services.hook.fetch("https://hooks.example.com/latest");
    expect(await other.json()).toEqual({ ok: true });
    expect(receiver.calls.map(({ service }) => service)).toEqual(["chat", "chat", "chat", "hook"]);
    expect(receiver.calls.some(({ headers }) => headers.has("x-addon-outside-service"))).toBe(
      false,
    );
  });

  it("tells the name of the service to the local receiver only", async () => {
    const sent = vi.fn<typeof fetch>(async () => new Response("{}"));
    vi.stubGlobal("fetch", sent);
    onTestFinished(() => void vi.unstubAllGlobals());
    const { services } = await openOutside({ chat }, {});
    await (services as { chat: OutsideService }).chat.fetch("/x", {
      headers: { "x-kind": "rates" },
    });
    const [[address, init]] = sent.mock.calls as [Parameters<typeof fetch>];
    expect(String(address)).toBe("https://chat.example.com/api/v2/x");
    expect([...new Headers(init?.headers)]).toEqual([["x-kind", "rates"]]);
  });

  it("ends a call after 10 seconds, or 30 for a GET, the lookup of the host name included", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });
    const never = () => new Promise<never>(() => undefined);
    const sent = vi.fn(never);
    vi.stubGlobal("fetch", sent);
    const { hook: silent } = (await openOutside({ hook }, {})).services as Hooked;
    const { hook: unresolved } = (await openOutside({ hook }, { resolveHost: never }))
      .services as Hooked;
    for (const [service, method, ms, calls] of [
      [silent, "POST", 10_000, 1],
      [silent, "GET", 30_000, 1],
      [unresolved, "POST", 10_000, 0],
      [unresolved, "GET", 30_000, 0],
    ] as const) {
      sent.mockClear();
      let ended = false;
      const call = service
        .fetch("https://hooks.example.com/a", { method })
        .catch((error: Error) => {
          ended = true;
          return error;
        });
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(ended, `${method} before ${ms}`).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await call).toBeInstanceOf(Error);
      expect(sent).toHaveBeenCalledTimes(calls);
    }
  });

  it("looks a host name up on Node", async () => {
    let resolveHost: ((name: string) => Promise<readonly string[]>) | undefined;
    const definition = addon({ hook });
    const running = await serve(
      {
        ...definition,
        compile: definition.compile,
        instantiate: (env: NonNullable<Parameters<typeof definition.instantiate>[0]>) => {
          ({ resolveHost } = env);
          return definition.instantiate(env);
        },
      } as typeof definition,
      {
        env: { CLOCKIFY_PARENT_ORIGIN: "https://app.clockify.me" },
        publicOrigin: "https://addon.example.com",
        listener: false,
        store: "memory",
      },
    );
    onTestFinished(() => running.close());
    const found = await resolveHost?.("localhost");
    expect(found?.some((ip) => ["127.0.0.1", "::1"].includes(ip))).toBe(true);
  });

  it("sends a typed address to public https hosts only", async () => {
    const { receiver, services } = await open({ hook });
    for (const address of [
      "http://hooks.example.com/a",
      "https://127.0.0.1/a",
      "https://169.254.169.254/latest",
      "https://[::1]/a",
      "https://printer.local/a",
      // A local origin allows itself and nothing else.
      "http://127.0.0.1:1/a",
      "nonsense",
    ]) {
      expect(services.hook.problem(address), address).toEqual(expect.any(String));
      await expect(services.hook.fetch(address)).rejects.toBeInstanceOf(OutsideAddressError);
    }
    expect(receiver.calls).toEqual([]);
    expect(services.hook.problem("https://hooks.example.com/a")).toBeUndefined();
    expect((await services.hook.fetch("https://hooks.example.com/a?b=1")).status).toBe(200);
    expect(receiver.calls[0]?.path).toBe("/a?b=1");
    // The address of the receiver itself is the one exception, for the labs of an add-on.
    expect(services.hook.problem(`${receiver.origin}/lab`)).toBeUndefined();
    expect((await services.hook.fetch(`${receiver.origin}/lab`)).status).toBe(200);
  });

  it("refuses a public name that belongs to a private address, before it sends", async () => {
    const { services } = await openOutside(
      { hook },
      { resolveHost: () => Promise.resolve(["93.184.216.34", "10.0.0.7"]) },
    );
    await expect(
      (services as { hook: TypedOutsideService }).hook.fetch("https://hooks.example.com/a"),
    ).rejects.toBeInstanceOf(OutsideAddressError);
  });

  it("follows no redirect and refuses an answer over the size limit", async () => {
    const { receiver, services } = await open({ hook });
    receiver.answer = () =>
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
    const moved = await services.hook.fetch("https://hooks.example.com/a");
    expect([moved.status, moved.headers.get("location")]).toEqual([302, "http://169.254.169.254/"]);
    expect(receiver.calls).toHaveLength(1);
    receiver.answer = () => new Response("x".repeat(16 * 1024 * 1024 + 1));
    await expect(
      services.hook.fetch("https://hooks.example.com/a").then((answer) => answer.text()),
    ).rejects.toThrow();
  });
});

it("gives an invariant the calls to the outside services, and sends them nowhere else", async () => {
  const report = await checkInvariants({
    ...bareWorld,
    addon: addon({ mail }),
    runs: 1,
    length: 1,
    steps: [{ name: "nothing", run: () => undefined }],
    invariants: [
      {
        name: "one message at installation",
        check(world) {
          const { calls } = world.outside;
          world.compared(calls.length, "a message");
          return calls.map(({ path, body }) => path + body).join() === "/messageshello";
        },
      },
    ],
  });
  expect(report.failures).toEqual([]);
});

it("gives the handler of the removal the outside services too", async () => {
  const receivers: OutsideReceiver[] = [];
  await checkInvariants({
    ...bareWorld,
    addon: addon({ mail }),
    runs: 1,
    length: 1,
    steps: [{ name: "nothing", run: () => undefined }],
    invariants: [{ name: "seen", check: ({ outside }) => void receivers.push(outside) }],
  });
  expect(receivers[0]?.calls.map(({ path }) => path)).toContain("/removed");
});

describe("an assertion that fails inside `answer`", () => {
  const wrong = () => {
    throw new Error("The message has no subject.");
  };

  it("comes out when the receiver closes, unless the test takes it", async () => {
    const send = async () => {
      const receiver = await outsideReceiver({ mail });
      receiver.answer = wrong;
      await expect(fetch(`${receiver.origin}/messages`)).rejects.toThrow();
      return receiver;
    };
    await expect((await send()).close()).rejects.toThrow("The message has no subject.");
    const taken = await send();
    expect(taken.errors.splice(0)).toEqual([new Error("The message has no subject.")]);
    await taken.close();
  });

  it("comes out when an answer cannot be sent, and one Response is an answer to each call", async () => {
    const receiver = await outsideReceiver({ mail });
    const answer = new Response("taken", { status: 202 });
    receiver.answer = () => answer;
    for (let call = 0; call < 2; call++)
      expect(await (await fetch(`${receiver.origin}/messages`)).text()).toBe("taken");
    receiver.answer = () => ({ status: 99, retryAfter: 1 });
    await expect(fetch(`${receiver.origin}/messages`)).rejects.toThrow();
    expect(receiver.errors.splice(0)).toEqual([expect.any(RangeError)]);
    await receiver.close();
  });

  it("does not come out for a call whose answer is lost on purpose", async () => {
    const receiver = await outsideReceiver({ mail });
    receiver.answerNext("drop");
    await expect(fetch(`${receiver.origin}/messages`)).rejects.toThrow();
    await receiver.close();
  });

  it("fails the run of checkInvariants, which names it", async () => {
    const report = await checkInvariants({
      ...bareWorld,
      addon: addon({ mail }),
      runs: 1,
      length: 1,
      steps: [{ name: "a stricter service", run: ({ outside }) => void (outside.answer = wrong) }],
      invariants: [],
    });
    expect(report.failures).toMatchObject([
      {
        invariant: "the run completes",
        phase: "uninstall",
        message: "world.outside.answer threw: The message has no subject. (during the uninstall)",
      },
    ]);
  });
});
