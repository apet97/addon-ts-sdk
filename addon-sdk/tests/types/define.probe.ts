import { expectTypeOf } from "vitest";
import type { WebhookEventOf } from "@apet97/clockify115-sdk/webhook-events";
import { job as presetJob, STANDARD_JOB_STATES } from "../../src/jobs";
import { callAction, callView, mountClockifyComponent } from "../../src/ui/component";
import type { BridgeWorkspace } from "../../src/clockify115";
import type { ClockifyStatusChangedLifecyclePayload } from "../../src";
import {
  action as unbound,
  defineAddon,
  handlersFor,
  hostedSettings,
  linkPage,
  managedSettings,
  number,
  timeEntriesIn,
  writeOnce,
  type AddonDefinition,
  type AddonJobContext,
  type ComponentContext,
  type DeliveryMessage,
  type HandlerContext,
  type LifecycleContext,
  type WithOutside,
  type WithVariables,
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
        ctx.clockify.workspaces.get({}, { timeoutInSeconds: 5 });
        // @ts-expect-error The add-on's client decides how often it sends a request again.
        ctx.clockify.workspaces.get({}, { maxRetries: 0 });
        // @ts-expect-error It never sends a write again by itself.
        ctx.clockify.workspaces.get({}, { retryMutationMethods: true });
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
        return days.toFixed();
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
    // @ts-expect-error Clockify refuses the new token until this handler has answered.
    void ctx.clockify;
  },
  onStatusChanged(ctx) {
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
// @ts-expect-error The wire format needs a parser to produce the declared body.
action<never, Values, Parsed, Parsed, Wire>({ handler: (ctx) => ctx.body });
// @ts-expect-error Every member of a wire union must be usable without a parser.
action<never, Values, Parsed, Parsed, Parsed | Wire>({ handler: (ctx) => ctx.body });
action<never, Values, Parsed, Parsed, Parsed & { note: string }>({ handler: (ctx) => ctx.body });
const explicit = action<never, Values, Parsed, Parsed, Wire>({
  parseBody,
  handler: (ctx) => ctx.body,
});
const copied: typeof explicit = { parseBody, handler: explicit.handler };
// @ts-expect-error A copy must still convert the wire body before dispatch.
const missing: typeof explicit = { handler: explicit.handler };
const needsExtra = (ctx: ComponentContext<never, Values, Parsed & { extra: string }>) => ctx.body;
// @ts-expect-error The parser supplies only count.
const narrowed: typeof explicit = { parseBody, handler: needsExtra };
// @ts-expect-error The returned action's handler is read-only.
explicit.handler = () => ({ count: 0 });
expectTypeOf<Parameters<typeof callAction<typeof convert>>[1]>().toEqualTypeOf<Wire>();
expectTypeOf<Parameters<typeof callAction<typeof explicit>>[1]>().toEqualTypeOf<Wire>();
action<never, Values, Parsed>({
  // @ts-expect-error A transforming parser needs its distinct Wire type.
  parseBody(input: Wire) {
    return parseBody(input);
  },
  handler: (ctx) => ctx.body,
});
view<never, Values, Parsed, Parsed>({
  // @ts-expect-error A GET view cannot parse a request body.
  parseBody,
  handler: (ctx) => ctx.body,
});
const viewer = view({ handler: (ctx) => ctx.userId });
// @ts-expect-error A returned view still forbids a body parser.
const parsedView: typeof viewer = { ...viewer, parseBody };
// @ts-expect-error The returned view's handler is read-only.
viewer.handler = () => "user";
defineAddon({ ...base, actions: { convert, direct, explicit, copied }, views: { viewer } });
const table: AddonDefinition<never, Values> = {
  ...base,
  actions: { convert, direct, explicit },
  components: {
    form: { type: "sidebar", handler: () => "1", actions: { explicit }, views: { viewer } },
  },
};
defineAddon({
  ...base,
  components: { form: component.sidebar({ handler: () => "1", actions: { convert, explicit } }) },
});
const narrowBody = (ctx: ComponentContext<never, Values, Parsed & { extra: string }>) =>
  ctx.body.extra.trim();
const narrowUser = (ctx: ComponentContext<never, Values> & { userId: "owner" }) => ctx.userId;
// @ts-expect-error A replacement view handler must accept every viewer.
const narrowedView: typeof viewer = { handler: narrowUser };
const narrowSettings = (ctx: ComponentContext<never, Values & { extra: string }>) =>
  ctx.settings.extra;
// @ts-expect-error The handler cannot declare extra settings on a bound action.
action({ handler: narrowSettings });
// @ts-expect-error A view uses the configured settings.
view({ handler: narrowSettings });
// @ts-expect-error Components also use the configured settings.
component.sidebar({ handler: narrowSettings });
// @ts-expect-error A parser cannot promise the additional field.
action<never, Values, Parsed, string, Wire>({ parseBody, handler: narrowBody });
// @ts-expect-error An inferred parser must also supply the whole handler body.
action({ parseBody, handler: narrowBody });
// @ts-expect-error Actions can receive other users.
action({ handler: narrowUser });
// @ts-expect-error Views can receive other users.
view({ handler: narrowUser });
// @ts-expect-error Views cannot parse even an unknown input.
view({ parseBody: (value: unknown) => value, handler: () => 1 });
// @ts-expect-error Inline views have no parser either.
defineAddon({ ...base, views: { read: { parseBody, handler: () => 1 } } });
// @ts-expect-error Inline views can receive other users.
defineAddon({ ...base, views: { read: { handler: narrowUser } } });
// @ts-expect-error Inline actions must accept the actual context.
defineAddon({ ...base, actions: { save: { handler: narrowBody } } });
// @ts-expect-error An inline parser cannot supply extra fields required by the handler.
defineAddon({ ...base, actions: { save: { parseBody, handler: narrowBody } } });
// @ts-expect-error Callback forms reject a narrowed view context as well.
defineAddon({ ...base, views: (make) => ({ read: make({ handler: narrowUser }) }) });
defineAddon({
  ...base,
  actions: {
    inline: {
      parseBody,
      handler(ctx) {
        expectTypeOf(ctx.body).toEqualTypeOf<Parsed>();
        return ctx.body.count;
      },
    },
  },
});
// @ts-expect-error An inline component cannot require a particular user.
defineAddon({ ...base, components: { page: { type: "sidebar", handler: narrowUser } } });
// @ts-expect-error Sidebar handlers cannot require a narrower context.
component.sidebar({ handler: narrowUser });
// @ts-expect-error Widget handlers cannot require a narrower context.
component.widget({ handler: narrowBody });
// @ts-expect-error Nested handlers obey the same context rules.
component.sidebar({ handler: () => 1, actions: { save: { handler: narrowUser } } });
// @ts-expect-error A nested view cannot declare a body parser.
component.sidebar({ handler: () => 1, views: { read: { parseBody, handler: () => 1 } } });
void [table, missing, narrowed, parsedView, narrowedView];

const self = view({
  handler: () => ({
    n: 1,
    toJSON() {
      return this;
    },
  }),
});
const date = view({ handler: () => new Date(0) });
const fields = view({
  handler: () => ({
    item: Object.assign(() => 0, { toJSON: () => 42 }),
    keyed: Object.assign(() => 0, { toJSON: (key: string) => key }),
    plain: () => 1,
    omitted: { toJSON: () => undefined },
    self: {
      n: 1,
      toJSON() {
        return this;
      },
    },
    date: new Date(0),
  }),
});
const returnedDate = view({ handler: () => ({ toJSON: () => new Date(0) }) });
const dated = view({ handler: () => ({ toJSON: () => ({ at: new Date(0) }) }) });
const array = view({ handler: (): (string | undefined)[] => ["ok", undefined] });
const returnedArray = view({
  handler: () => ({ toJSON: () => [new Date(0), undefined] as const }),
});
defineAddon({ ...base, views: { self, date, fields, returnedDate, dated, array, returnedArray } });
type ViewData<V> = Awaited<ReturnType<typeof callView<V>>>;
expectTypeOf<ViewData<typeof self>>().toEqualTypeOf<{ n: number } | undefined>();
expectTypeOf<ViewData<typeof date>>().toEqualTypeOf<string | undefined>();
expectTypeOf<ViewData<typeof fields>>().toEqualTypeOf<
  { item: 42; keyed: string; self: { n: number }; date: string } | undefined
>();
expectTypeOf<keyof NonNullable<ViewData<typeof returnedDate>>>().toBeNever();
expectTypeOf<ViewData<typeof dated>>().toEqualTypeOf<{ at: string } | undefined>();
expectTypeOf<ViewData<typeof array>>().toEqualTypeOf<(string | null)[] | undefined>();
expectTypeOf<ViewData<typeof returnedArray>>().toEqualTypeOf<readonly [string, null] | undefined>();
async function _serializedViews() {
  const value = await callView<typeof self>("/views/self", "token");
  // @ts-expect-error The serializer itself does not cross the wire.
  value?.toJSON();
  const result = await callView<typeof returnedDate>("/views/returned-date", "token");
  // @ts-expect-error The serializer returns a Date object whose methods are omitted.
  result?.toUpperCase();
  const values = await mountClockifyComponent().callView<typeof array>("/views/array");
  // @ts-expect-error An undefined array entry arrives as null.
  const missing: (string | undefined)[] | undefined = values;
  void missing;
}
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
const explicitJob = job<never, Record<never, never>>({ id: "sync", run });
const explicitPreset = presetJob<void>({ id: "sync", run });
defineAddon({ ...base, jobs: { sync: explicitJob } });
defineAddon({ ...base, jobs: { sync: explicitPreset } });
defineAddon({ ...base, jobs: { sync: presetJob<void>({ id: "sync", run }) } });
defineAddon({ ...base, jobs: (make) => ({ sync: make<never, Values>({ id: "sync", run }) }) });
const widened: string = "sync";
defineAddon({ ...base, jobs: { sync: { id: widened, run } } });
defineAddon({ ...base, jobs: { sync: job({ id: widened, states: named, run }) } });
// @ts-expect-error A known slot still has to match the map even when the ID is widened.
defineAddon({ ...base, jobs: { other: job({ id: widened, states: named, run }) } });
// @ts-expect-error Inline job IDs must match the job key.
defineAddon({ ...base, jobs: { other: { id: "sync", run } } });
// @ts-expect-error A wrapped job declares its workspace limit inside states.
defineAddon({ ...base, jobs: { sync: { run, oneOpenPerWorkspace: { job: "sync" } } } });
// @ts-expect-error Put initial on the state table.
defineAddon({ ...base, jobs: { sync: { run, initial: "idle" } } });
// @ts-expect-error Put open on the state table.
defineAddon({ ...base, jobs: { sync: { run, open: ["idle"] } } });
// @ts-expect-error Put moves on the state table.
defineAddon({ ...base, jobs: { sync: { run, moves: { idle: ["running"] } } } });
const misplaced = { run, states: named, oneOpenPerWorkspace: true };
// @ts-expect-error Wrapping the table cannot introduce a second policy.
job(misplaced);
// @ts-expect-error An inline variable with a misplaced policy is invalid too.
defineAddon({ ...base, jobs: { sync: misplaced } });
// @ts-expect-error A builder cannot put state fields on the wrapper.
defineAddon({ ...base, jobs: (make) => ({ sync: make({ run, initial: "idle" }) }) });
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

const untagged = () => ({ status: 200, foo: 1 });
const plain = handlersFor();
defineAddon({
  key: "untagged",
  name: "Untagged",
  // @ts-expect-error A lifecycle handler returns httpResponse() or json(), not an untagged object.
  onInstalled: untagged,
  // @ts-expect-error onDeleted returns httpResponse() or json(), not an untagged object.
  onDeleted: () => ({ status: 200, foo: 1 }),
  components: {
    // @ts-expect-error A component returns httpResponse() or json(), not an untagged object.
    panel: plain.component.sidebar({ handler: () => ({ status: 200, foo: 1 }) }),
  },
  // @ts-expect-error A settings page returns httpResponse() or json(), not an untagged object.
  settings: hostedSettings({ handler: untagged }),
  // @ts-expect-error A webhook returns httpResponse() or json(), not an untagged object.
  webhooks: [plain.webhook({ events: "NEW_TAG", handler: untagged })],
  links: {
    // @ts-expect-error A link page returns httpResponse() or json(), not an untagged object.
    review: linkPage({ handler: untagged, submit: untagged }),
  },
  actions: { save: plain.action({ handler: untagged }) },
  views: { read: plain.view({ handler: untagged }) },
});

// A declared body types ctx.body, as a declared query types ctx.query. The creator generates a handler
// whose context has the declared fields, and that handler must fit the action.
const declaredBody = { start: "date", text: "string", note: "string?" } as const;
type DeclaredBodyContext = ComponentContext<never, Values> & {
  readonly body: { readonly start: string; readonly text: string; readonly note?: string };
};
const generatedHandler = (ctx: DeclaredBodyContext) => ({ text: ctx.body.text });
action({ path: "/api/fill", body: declaredBody, handler: generatedHandler });
action({
  body: declaredBody,
  handler: (ctx) => {
    expectTypeOf(ctx.body.start).toEqualTypeOf<string>();
    expectTypeOf(ctx.body.note).toEqualTypeOf<string | undefined>();
    // @ts-expect-error A field that the body does not declare is not on ctx.body.
    void ctx.body.missing;
    return {};
  },
});
// @ts-expect-error Without a declared body, a handler cannot require body fields.
action({ path: "/api/fill", handler: generatedHandler });

// timeEntriesIn needs users.list only when it has to find the users itself.
declare const ownEntries: BridgeWorkspace<"users.getCurrentUser" | "timeEntries.listForUser">;
declare const everyEntry: BridgeWorkspace<"users.list" | "timeEntries.listForUser">;
declare const entriesOnly: BridgeWorkspace<"timeEntries.listForUser">;
const week = { start: "2026-11-02T00:00:00Z", end: "2026-11-09T00:00:00Z" };
void timeEntriesIn(ownEntries, week, { userId: "user", types: ["REGULAR"] });
void timeEntriesIn(ownEntries, week, { userIds: ["user"], running: true, types: "all" });
void timeEntriesIn(entriesOnly, week, { userId: "user", types: ["REGULAR", "BREAK"] });
void timeEntriesIn(everyEntry, week, { types: "all" });
void timeEntriesIn(everyEntry, week, { running: true, types: "all" });
// @ts-expect-error The author says which entries count: breaks, holidays and time off are entries too.
void timeEntriesIn(everyEntry, week);
// @ts-expect-error The options of another choice do not say it.
void timeEntriesIn(everyEntry, week, { userId: "user" });
// @ts-expect-error An empty list would read nothing.
void timeEntriesIn(everyEntry, week, { types: [] });
declare const fence: () => Promise<{ readonly ok: true }>;
void writeOnce(() => Promise.resolve({ id: "1" }), { beforeResend: fence });
void writeOnce((entry) => Promise.resolve({ id: entry.id }), {
  read: () => Promise.resolve({ id: "1" }),
});
// @ts-expect-error Without userId or userIds the helper lists the users, which needs users.list.
void timeEntriesIn(ownEntries, week, { types: "all" });
// @ts-expect-error The running option names no user, so the helper still needs users.list.
void timeEntriesIn(entriesOnly, week, { running: true, types: "all" });

// A helper that takes the public context accepts the context of an add-on with services and variables.
declare const helper: (ctx: HandlerContext) => string;
declare const declared: WithVariables<
  WithOutside<
    ComponentContext,
    {
      mail: {
        address: { url: string };
        variables: { MAIL_KEY: { type: "secret"; description: string } };
      };
    }
  >,
  { LICENSE_KEY: { type: "secret"; description: string } }
>;
helper(declared);
expectTypeOf(declared.outside.mail.variables.MAIL_KEY).toEqualTypeOf<string>();
expectTypeOf(declared.variables.LICENSE_KEY).toEqualTypeOf<string>();
// @ts-expect-error The spec does not declare this variable.
void declared.variables.OTHER;
// The same holds for a job, whose ctx.deliver takes only the declared services.
declare const jobHelper: (ctx: AddonJobContext) => string;
declare const message: DeliveryMessage;
declare const declaredJob: WithOutside<
  AddonJobContext,
  { mail: { address: { url: string } }; chat: { address: { typedBy: "ADMINS" } } }
>;
jobHelper(declaredJob);
void declaredJob.deliver("mail", message);
// @ts-expect-error The spec does not declare this service.
void declaredJob.deliver("fax", message);
// @ts-expect-error Without a declaration there is nothing to send to.
job({ run: (ctx) => ctx.deliver("mail", message) });
job({ run: (ctx: typeof declaredJob) => jobHelper(ctx) });
// The kit gives a handler that asks for its services and variables a fitting context.
action({ handler: (ctx: typeof declared) => ({ ok: helper(ctx) !== "" }) });
defineAddon({
  key: "probe",
  name: "Probe",
  onStatusChanged: (
    ctx: WithOutside<
      LifecycleContext<ClockifyStatusChangedLifecyclePayload>,
      { mail: { address: { url: string } } }
    >,
  ) => void helper(ctx),
});
defineAddon({
  key: "probe",
  name: "Probe",
  store: "sqlite",
  onInstalled: { start: "setup" },
  jobs: { setup: { run: () => undefined } },
});
defineAddon({
  key: "probe",
  name: "Probe",
  // @ts-expect-error A handler of INSTALLED has no Clockify client, so it takes no uses.
  onInstalled: { uses: ["workspaces.get"], handler: () => undefined },
});
defineAddon({
  key: "probe",
  name: "Probe",
  store: "sqlite",
  // @ts-expect-error Start a job or write a handler, not both.
  onInstalled: { start: "setup", handler: () => undefined },
  jobs: { setup: { run: () => undefined } },
});
