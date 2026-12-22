import { describe, expect, it, onTestFinished } from "vitest";
import { AddonDefinitionError, defineAddon, OutsideAddressError } from "../src/define";
import {
  openOutside,
  type OutsideDeclarations,
  type OutsideService,
  type TypedOutsideService,
} from "../src/define/outside";
import { serve } from "../src/runtime/node";
import { worker } from "../src/runtime/worker";
import { checkInvariants, outsideReceiver } from "../src/testing";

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

async function open(outside: OutsideDeclarations, more: object = {}) {
  const receiver = await outsideReceiver(outside);
  onTestFinished(() => receiver.close());
  const { services } = await openOutside(outside, {
    variables: { ...valid, OUTSIDE_LOCAL_ORIGIN: receiver.origin },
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

describe("a declaration that contradicts itself", () => {
  it.each([
    [{ chat: { address: { url: "http://chat.example.com" }, sends: ["x"] } }, "address.url"],
    [{ chat: { address: { url: "https://chat.example.com" } } }, "neither what"],
    [{ mail: { ...mail, variables: { PORT: mail.variables.MAIL_FROM } } }, "the runtime uses"],
    [{ mail: { ...mail, variables: { MAIL_API_URL: mail.variables.MAIL_FROM } } }, "one type"],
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
    for (const path of ["https://other.example.com/", "../admin", "/%2e%2e/admin"])
      await expect(services.chat.fetch(path), path).rejects.toBeInstanceOf(OutsideAddressError);
    expect(receiver.calls).toHaveLength(2);
    expect(services.mail.variables).toEqual({
      MAIL_API_KEY: "key-1",
      MAIL_FROM: "Reports <reports@example.com>",
    });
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
    expect(services.hook.problem(receiver.origin + "/a")).toBeUndefined();
    expect((await services.hook.fetch("https://hooks.example.com/a?b=1")).status).toBe(200);
    expect(receiver.calls[0]?.path).toBe("/a?b=1");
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
    addon: addon({ mail }),
    runs: 1,
    length: 1,
    steps: [{ name: "nothing", run: () => undefined }],
    invariants: [
      {
        name: "one message at installation",
        check: ({ outside }) =>
          outside.calls.map(({ path, body }) => path + body).join() === "/messageshello",
      },
    ],
  });
  expect(report.failures).toEqual([]);
});
