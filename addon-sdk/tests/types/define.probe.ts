import { expectTypeOf } from "vitest";
import type { WebhookEventOf } from "@apet97/clockify115-sdk/webhook-events";
import { job as presetJob, STANDARD_JOB_STATES } from "../../src/jobs";
import { callAction, mountClockifyComponent } from "../../src/ui/component";
import type { BridgeWorkspace } from "../../src/clockify115";
import {
  action as unbound,
  defineAddon,
  handlersFor,
  managedSettings,
  number,
} from "../../src/define";

const settings = managedSettings({
  tabs: { general: { name: "General", settings: { days: number({ name: "Days", value: 1 }) } } },
});
const base = { key: "probe", name: "Probe", settings };
const { component, action, view, job, webhook } = handlersFor(settings);
type Values = { days: number };
type Client = BridgeWorkspace<"workspaces.get">;
const uses = ["workspaces.get"] as const;

defineAddon({
  ...base,
  components: (c) => ({
    panel: c.sidebar({
      uses,
      handler(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
        // @ts-expect-error The client is already bound to the current workspace.
        ctx.clockify.workspaces.get({ workspaceId: "another" });
        // @ts-expect-error Another handler cannot grant this handler access.
        ctx.clockify.users.getCurrentUser();
      },
    }),
  }),
  webhooks: (w) => [
    w({
      events: "NEW_TAG",
      uses,
      handler(ctx) {
        expectTypeOf(ctx.payload).toEqualTypeOf<WebhookEventOf<"NEW_TAG">>();
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
      },
    }),
  ],
  jobs: (j) => ({
    sync: j({
      uses,
      run(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
      },
    }),
  }),
  actions: (a) => ({
    save: a({
      uses,
      handler(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
      },
    }),
  }),
  views: (v) => ({
    read: v({
      uses: ["users.getCurrentUser"],
      handler(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<BridgeWorkspace<"users.getCurrentUser">>();
      },
    }),
  }),
});

defineAddon({
  ...base,
  components: {
    panel: component.sidebar({
      uses,
      handler(ctx) {
        const days: number = ctx.settings.days;
        // @ts-expect-error The setting name must match a declared field.
        void ctx.settings.missing;
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
        return days;
      },
      actions: {
        first: {
          uses: ["tags.list"],
          handler(ctx) {
            expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
            expectTypeOf(ctx.clockify).toEqualTypeOf<BridgeWorkspace<"tags.list">>();
          },
        },
        second: {
          handler(ctx) {
            expectTypeOf(ctx.clockify).toEqualTypeOf<BridgeWorkspace<never>>();
          },
        },
      },
    }),
  },
  webhooks: [
    webhook({
      events: "NEW_TAG",
      uses,
      handler(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
        expectTypeOf(ctx.payload).toEqualTypeOf<WebhookEventOf<"NEW_TAG">>();
      },
    }),
  ],
  jobs: {
    sync: job({
      uses,
      run(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
      },
    }),
  },
  actions: {
    save: action({
      uses,
      handler(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
      },
    }),
  },
  views: {
    read: view({
      uses,
      handler(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
      },
    }),
  },
});

defineAddon({
  ...base,
  components: {
    panel: {
      type: "sidebar",
      uses: ["workspaces.get"],
      handler(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
        // @ts-expect-error A raw component receives only its own operations.
        ctx.clockify.users.getCurrentUser();
      },
      views: {
        first: {
          uses: ["users.getCurrentUser"],
          handler(ctx) {
            expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
            expectTypeOf(ctx.clockify).toEqualTypeOf<BridgeWorkspace<"users.getCurrentUser">>();
          },
        },
        second: {
          handler(ctx) {
            expectTypeOf(ctx.clockify).toEqualTypeOf<BridgeWorkspace<never>>();
          },
        },
      },
    },
  },
  webhooks: [
    {
      id: "one",
      events: "NEW_TAG",
      uses,
      mode: "once",
      key: (p) => p.id ?? p.event,
      handler(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
        expectTypeOf(ctx.payload).toEqualTypeOf<WebhookEventOf<"NEW_TAG">>();
      },
    },
    {
      id: "two",
      events: ["NEW_TIME_ENTRY", "TIMER_STOPPED"],
      handler(ctx) {
        expectTypeOf(ctx.clockify).toEqualTypeOf<BridgeWorkspace<never>>();
        expectTypeOf(ctx.payload).toEqualTypeOf<
          WebhookEventOf<"NEW_TIME_ENTRY" | "TIMER_STOPPED">
        >();
      },
    },
  ],
  jobs: {
    sync: {
      uses: ["workspaces.get"],
      run(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
      },
    },
  },
  actions: {
    save: {
      uses: ["workspaces.get"],
      handler(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
      },
    },
    other: {
      uses: ["tags.list"],
      handler(ctx) {
        expectTypeOf(ctx.clockify).toEqualTypeOf<BridgeWorkspace<"tags.list">>();
      },
    },
  },
  views: {
    read: {
      uses: ["workspaces.get"],
      handler(ctx) {
        expectTypeOf(ctx.settings).toEqualTypeOf<Values>();
        expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
      },
    },
  },
  onInstalled(ctx) {
    // @ts-expect-error An empty operation list grants no workspace methods.
    ctx.clockify.users.getCurrentUser();
  },
  onDeleted(ctx) {
    // @ts-expect-error Deleted installations have no live client.
    void ctx.clockify;
  },
});

const convert = action({
  parseBody(input: { countText: string }) {
    if (typeof input.countText !== "string") throw new TypeError();
    return { count: Number(input.countText) };
  },
  handler(ctx) {
    expectTypeOf(ctx.body).toEqualTypeOf<{ count: number }>();
    return ctx.body;
  },
});
const direct = action<never, Values, { count: number }>({ handler: (ctx) => ctx.body });
type Wire = { countText: string };
type Parsed = { count: number };
const parseBody = (input: Wire) => ({ count: Number(input.countText) });
const explicit = action<never, Values, Parsed, Parsed, Wire>({
  parseBody,
  handler: (ctx) => ctx.body,
});
expectTypeOf<Parameters<typeof callAction<typeof convert>>[1]>().toEqualTypeOf<Wire>();
expectTypeOf<Parameters<typeof callAction<typeof explicit>>[1]>().toEqualTypeOf<Wire>();
action<never, Values, Parsed>({
  // @ts-expect-error Supply Wire when a parser requires a narrower input than unknown.
  parseBody(input: Wire) {
    return parseBody(input);
  },
  handler: (ctx) => ctx.body,
});
view<never, Values, Parsed, Parsed>({
  // @ts-expect-error Partial arguments also leave the view parser input unknown.
  parseBody,
  handler: (ctx) => ctx.body,
});
defineAddon({ ...base, actions: { convert, direct, explicit } });
async function _wireBody() {
  const panel = mountClockifyComponent();
  const body = { countText: "42" };
  const result = await callAction<typeof convert>("/actions/convert", body, "token");
  expectTypeOf(result).toEqualTypeOf<{ count: number } | undefined>();
  panel.callAction<typeof convert>("/actions/convert", body);
  // @ts-expect-error The parser requires text on the wire.
  callAction<typeof convert>("/actions/convert", { count: 42 }, "token");
  // @ts-expect-error Mounted actions also receive the parser input.
  panel.callAction<typeof convert>("/actions/convert", { count: 42 });
  callAction<typeof direct>("/actions/direct", { count: 42 }, "token");
  // @ts-expect-error Without a parser, the declared handler body is required.
  panel.callAction<typeof direct>("/actions/direct", body);
}

const handler = () => {};
unbound({
  handler(ctx) {
    // @ts-expect-error A standalone helper needs an explicit source of settings.
    void ctx.settings.missing;
  },
});
// @ts-expect-error Only a widget accepts width.
component.sidebar({ width: 12, handler });
// @ts-expect-error Only a widget accepts height.
component.activityTab({ height: 5, handler });
// @ts-expect-error Raw components also enforce widget dimensions.
defineAddon({ ...base, components: { invalid: { type: "sidebar", height: 1, handler } } });
// @ts-expect-error A once handler must supply a business key.
webhook({ events: "NEW_TAG", mode: "once", handler });
const hook = { events: "NEW_TAG", handler } as const;
const key = () => "tag";
webhook({ ...hook, mode: "once", key });
webhook({ ...hook, mode: "reconcile", key });
webhook({ ...hook, coalesceKey: key });
// @ts-expect-error A once webhook cannot coalesce deliveries.
webhook({ ...hook, mode: "once", key, coalesceKey: key });
// @ts-expect-error Reconciliation can use only one key selector.
webhook({ ...hook, mode: "reconcile", key, coalesceKey: key });
// @ts-expect-error Reconcile is the default even without an explicit mode.
webhook({ ...hook, key, coalesceKey: key });
// @ts-expect-error Inline definitions follow the same once policy.
defineAddon({ ...base, webhooks: [{ ...hook, mode: "once", key, coalesceKey: key }] });

const workspace = { ...STANDARD_JOB_STATES, oneOpenPerWorkspace: true } as const;
const parallel = { ...STANDARD_JOB_STATES, oneOpenPerWorkspace: false } as const;
const named = { ...STANDARD_JOB_STATES, oneOpenPerWorkspace: { job: "sync" } } as const;
const stages = { ...STANDARD_JOB_STATES, oneOpenPerWorkspace: ["run"] } as const;
const run = handler;
job({ states: workspace, concurrency: "one-per-workspace", run });
job({ states: parallel, concurrency: "parallel", run });
job({ states: named, concurrency: "one-per-job", run });
job({ states: stages, run });
job({ states: STANDARD_JOB_STATES, concurrency: "one-per-job", run });
// @ts-expect-error A workspace slot conflicts with parallel admission.
job({ states: workspace, concurrency: "parallel", run });
// @ts-expect-error An unrestricted table cannot require a workspace slot.
job({ states: parallel, concurrency: "one-per-workspace", run });
// @ts-expect-error A per-stage list cannot reserve a shared job slot.
job({ states: stages, concurrency: "one-per-job", run });
// @ts-expect-error A named job slot is distinct from a workspace slot.
job({ states: named, concurrency: "one-per-workspace", run });
// @ts-expect-error A named job slot must agree with an explicit job ID.
job({ id: "other", states: named, concurrency: "one-per-job", run });
const preset = presetJob({ id: "sync", run });
const namedPreset = presetJob({ id: "sync", concurrency: "one-per-job", run });
const slotted = job({ states: named, concurrency: "one-per-job", run });
const identified = job({ id: "sync", run });
job<never, Values, "sync">({ id: "sync", states: named, concurrency: "one-per-job", run });
type Limit = NonNullable<NonNullable<typeof slotted.states>["oneOpenPerWorkspace"]>;
expectTypeOf<Extract<Limit, { job: string }>["job"]>().toEqualTypeOf<"sync">();
expectTypeOf<NonNullable<typeof identified.id>>().toEqualTypeOf<"sync">();
expectTypeOf(namedPreset.id).toEqualTypeOf<"sync">();
expectTypeOf(namedPreset.states.oneOpenPerWorkspace.job).toEqualTypeOf<"sync">();
defineAddon({ ...base, jobs: { sync: slotted, free: job({ run }) } });
defineAddon({ ...base, jobs: { sync: identified } });
defineAddon({ ...base, jobs: { sync: namedPreset } });
defineAddon({ ...base, jobs: { sync: named } });
defineAddon({ ...base, jobs: (make) => ({ sync: make({ id: "sync", states: named, run }) }) });
defineAddon({
  ...base,
  // @ts-expect-error The map key must equal the slot even when the inline ID agrees.
  jobs: { other: { id: "other", states: named, concurrency: "one-per-job", run } },
});
// @ts-expect-error Omitting the ID in the helper must preserve the slot.
defineAddon({ ...base, jobs: { other: job({ states: named, concurrency: "one-per-job", run }) } });
// @ts-expect-error The builder must preserve the slot even with no explicit ID.
defineAddon({ ...base, jobs: (make) => ({ other: make({ states: named, run }) }) });
// @ts-expect-error A separately declared helper still has a named slot.
defineAddon({ ...base, jobs: { other: slotted } });
// @ts-expect-error Every key is checked independently.
defineAddon({ ...base, jobs: { sync: slotted, other: identified } });
// @ts-expect-error Bare tables also reserve their own job's slot.
defineAddon({ ...base, jobs: { other: named } });
// @ts-expect-error A named slot applies even without an explicit concurrency policy.
defineAddon({ ...base, jobs: { other: job({ states: named, run }) } });
// @ts-expect-error The builder also preserves an explicit ID.
defineAddon({ ...base, jobs: (make) => ({ other: make({ id: "sync", run }) }) });
// @ts-expect-error A preset keeps its ID with the default policy.
defineAddon({ ...base, jobs: { other: preset } });
// @ts-expect-error A preset also keeps a named slot.
defineAddon({ ...base, jobs: { other: namedPreset } });
const bypass = { id: "sync", concurrency: "parallel", states: named, run } as const;
// @ts-expect-error A preset always supplies its own states, including for nonliteral inputs.
presetJob(bypass);
const invalidPreset = { ...preset, states: workspace, concurrency: "parallel" } as const;
// @ts-expect-error A preset cannot bypass the same job policy.
defineAddon({ ...base, jobs: { sync: invalidPreset } });
// @ts-expect-error Inline jobs must use a consistent admission policy.
defineAddon({ ...base, jobs: { sync: { states: workspace, concurrency: "parallel", run } } });
// @ts-expect-error Bare state tables cannot contradict the declared policy either.
defineAddon({ ...base, jobs: { sync: { ...workspace, concurrency: "parallel" } } });
// @ts-expect-error This operation is unreachable with an add-on credential.
action({ uses: ["webhooks.create"], handler });
// @ts-expect-error A rejected operation cannot be registered.
defineAddon({ ...base, actions: { save: { uses: ["webhooks.create"], handler } } });
const read = action({ uses: ["sharedReports.view"], handler });
// @ts-expect-error An unverified operation needs explicit acceptance.
defineAddon({ ...base, actions: { read } });
defineAddon({ ...base, acceptUnverifiedOperations: ["sharedReports.view"], actions: { read } });
// @ts-expect-error An unverified operation in a nested route also needs acceptance.
defineAddon({ ...base, components: { page: component.sidebar({ handler, actions: { read } }) } });
// @ts-expect-error Only webhooks have events.
defineAddon({ ...base, actions: { save: { events: "NEW_TAG", handler } } });
// @ts-expect-error Only components have nested views.
defineAddon({ ...base, actions: { save: { views: {}, handler } } });
// @ts-expect-error A declaration group must be a map, array or builder callback.
defineAddon({ ...base, actions: "invalid" });

// @ts-expect-error Jobs are keyed by name even when other declaration groups accept arrays.
defineAddon({ ...base, jobs: [{ run() {} }] });
defineAddon({
  key: "settings",
  name: "Settings",
  settings: {
    kind: "hosted",
    uses,
    handler(ctx) {
      expectTypeOf(ctx.clockify).toEqualTypeOf<Client>();
      // @ts-expect-error A hosted page has no managed fields.
      void ctx.settings.days;
    },
    views: {
      members: {
        uses: ["users.getCurrentUser"],
        handler(ctx) {
          expectTypeOf(ctx.clockify).toEqualTypeOf<BridgeWorkspace<"users.getCurrentUser">>();
        },
      },
    },
  },
});
