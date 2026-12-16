import {
  ADDON_SCOPE_OPERATIONS as operations,
  scopesForOperations,
} from "@apet97/clockify115-sdk/addon-scopes";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES as events } from "@apet97/clockify115-sdk/webhook-events";
import { source, deferred } from "./harness.mjs";
import { forEachStore, ids, installation } from "./databases.mjs";

const {
  defineAddon,
  AddonDefinitionError,
  component,
  action,
  view,
  json,
  httpResponse,
  webhook,
  job,
  hostedSettings,
  managedSettings,
  text,
  number,
  checkbox,
  dropdown,
  dropdownMultiple,
  userDropdown,
  userDropdownMultiple,
  link,
} = source("define/index");
const {
  generateTestKeys,
  signTestToken,
  buildInstalledPayload,
  createTestLifecycleRequest,
  createTestComponentRequest,
  createTestWebhookRequest,
} = source("testing/index");
const { sql, defineInstallationTable } = source("stores/schema");
const {
  createJobStore,
  STANDARD_JOB_STATES,
  job: preset,
} = source("jobs/index");
const { readReceipt } = source("jobs/receipts");
const base = {
  key: "formal",
  name: "Checks",
  baseUrl: "https://addon.example",
};
const handler = () => ({ status: 200 });

async function signedRequests() {
  const keys = await generateTestKeys();
  const sign = (claims) =>
    signTestToken(keys.privateKey, base.key, { ...ids, ...claims });
  const payload = buildInstalledPayload(ids);
  const services = {
    user: payload.addonUserId,
    backendUrl: payload.apiUrl,
    reportsUrl: "https://reports.api.clockify.me",
  };
  const lifecycle = await sign({});
  const authToken = await sign(services);
  const hook = await sign({ delivery: "fixture" });
  const admin = await sign({ ...services, workspaceRole: "ADMIN" });
  const member = await sign({ ...services, workspaceRole: "USER" });
  const send = async (app, request) => (await app.handle(request)).status;
  const event = (app, type, data) => {
    const { path } = app.manifest.lifecycle.find((row) => row.type === type);
    return send(
      app,
      createTestLifecycleRequest(lifecycle, { ...ids, ...data }, { path }),
    );
  };
  return {
    env: { publicKey: keys.publicKey, parentOrigin: "https://app.clockify.me" },
    event,
    viewer: member,
    install(app) {
      const paths = new Set(app.manifest.webhooks.map((row) => row.path));
      const webhooks = [...paths].map((path) => ({
        path,
        webhookType: "ADDON",
        authToken: hook,
      }));
      return event(app, "INSTALLED", { ...payload, authToken, webhooks });
    },
    page: (app, path, isAdmin = false) =>
      send(app, createTestComponentRequest(isAdmin ? admin : member, { path })),
    deliver(app, name, data = delivery(name)) {
      const { path } = app.manifest.webhooks.find((row) => row.event === name);
      return send(app, createTestWebhookRequest(hook, name, data, { path }));
    },
  };
}

async function refused(r, name, steps, build, reason) {
  try {
    await build();
    r.equal(name, steps, "accepted", "refused");
  } catch (error) {
    if (!(error instanceof AddonDefinitionError)) throw error;
    r.equal(
      name,
      steps,
      reason.test(error.message) ? "refused" : error.message,
      "refused",
    );
  }
}

const componentTypes = {
  sidebar: "sidebar",
  widget: "widget",
  timeoffTab: "timeoff.tab",
  scheduleTab: "schedule.tab",
  approvalsTab: "approvals.tab",
  reportsTab: "reports.tab",
  activityTab: "activity.tab",
  teamTab: "team.tab",
  projectsTab: "projects.tab",
  invoicesAction: "invoices.action",
  timeentriesAction: "timeentries.action.uiblocks",
};

async function components(r, signed) {
  const all = {};
  r.equal(
    "component catalog",
    [],
    Object.keys(component).sort(),
    Object.keys(componentTypes).sort(),
  );
  for (const [name, type] of Object.entries(componentTypes)) {
    const widget = type === "widget";
    all[name] = component[name]({
      handler,
      ...(widget && { width: 40, height: 30 }),
    });
    for (const dimension of ["width", "height"]) {
      const input = { handler, [dimension]: widget ? 1.5 : 10 };
      const invalid = { ...base, components: { bad: { type, ...input } } };
      for (const build of [
        () => component[name](input),
        () => defineAddon(invalid).compile(),
      ]) {
        await refused(
          r,
          "only widgets accept integer dimensions",
          [name, dimension],
          build,
          new RegExp(dimension),
        );
        r.count("dimension refusals");
      }
    }
  }
  const app = await defineAddon({ ...base, components: all }).instantiate(
    signed.env,
  );
  try {
    r.equal(
      "component install",
      ["eleven components"],
      await signed.install(app),
      204,
    );
    for (const [name, type] of Object.entries(componentTypes)) {
      const path = "/components/" + name;
      const row = app.manifest.components.find((item) => item.path === path);
      r.equal(
        "component manifest and signed handler",
        [name],
        [row, await signed.page(app, path)],
        [
          {
            type,
            label: base.name,
            path,
            accessLevel: "EVERYONE",
            ...(type === "widget" && { width: 40, height: 30 }),
          },
          200,
        ],
      );
      r.count("components");
    }
  } finally {
    await app.shutdown();
  }
  await refused(
    r,
    "at most one sidebar",
    ["two distinct sidebar routes"],
    () =>
      defineAddon({
        ...base,
        components: { left: all.sidebar, right: all.sidebar },
      }).compile(),
    /one sidebar/i,
  );
}

function sharedPolicy(r) {
  const reads = [];
  const catalog = operations.map((row) => ({
    ...row,
    get path() {
      reads.push(row.operation);
      return row.path;
    },
  }));
  const names = ["workspaces.get", "projects.get"];
  const addon = defineAddon({
    ...base,
    webhooks: [
      webhook({ events: events.slice(0, 20), uses: [names[0]], handler }),
    ],
    components: { page: component.sidebar({ handler, uses: [names[1]] }) },
  });
  const plan = addon.compile({ operations: catalog });
  r.equal(
    "one route table for twenty subscriptions and a page",
    names,
    [...reads].sort(),
    [...names].sort(),
  );
  const guards = [
    plan.policy.guard(plan.subscriptions[0].spec),
    plan.policy.guard(plan.pages[0].spec),
  ];
  const ws = "a".repeat(24);
  const paths = [
    "/workspaces/" + ws,
    "/workspaces/" + ws + "/projects/" + "b".repeat(24),
  ];
  const { BridgeGuardError } = source("clockify115/index");
  for (const [index, guard] of guards.entries()) {
    for (const [target, path] of paths.entries()) {
      let granted;
      try {
        granted = guard.match("regular", "GET", path, ws).operation;
      } catch (error) {
        if (!(error instanceof BridgeGuardError)) throw error;
      }
      r.equal(
        "handler method and transport policies agree",
        [index, target],
        [guard.allows(names[target]), granted],
        [index === target, index === target ? names[target] : undefined],
      );
      r.count("shared policy checks");
    }
  }
}

async function scopes(r) {
  sharedPolicy(r);
  const compile = (uses, explicit) =>
    defineAddon({
      ...base,
      scopes: explicit,
      components: { page: component.sidebar({ handler, uses }) },
    }).compile();
  const reachable = operations.filter((row) => "scope" in row.addonScope);
  for (const { operation, addonScope } of reachable) {
    const plan = await compile([operation]);
    r.equal("minimal operation scope", [operation], plan.manifest.scopes, [
      addonScope.scope,
    ]);
    r.equal(
      "handler grants only its operation",
      [operation],
      plan.policy.guard(plan.pages[0].spec).allowedOperations,
      [operation],
    );
    await refused(
      r,
      "missing scope refused",
      [operation, "empty scopes"],
      () => compile([operation], []),
      /Missing scopes/,
    );
    r.count("derived operation scopes");
  }
  const uses = ["workspaces.get", "tags.create", "projects.get"];
  const expected = scopesForOperations(uses).scopes.slice().sort();
  const spec = {
    ...base,
    onInstalled: { handler, uses: [uses[0]] },
    webhooks: [webhook({ events: "NEW_TAG", handler, uses: [uses[1]] })],
    jobs: { audit: job({ run: handler, uses: [uses[2]] }) },
  };
  for (const scopes of [undefined, expected.slice().reverse()]) {
    const addon = defineAddon({ ...spec, scopes });
    for (const input of [{}, { operations }]) {
      const { manifest } = await addon.compile(input);
      r.equal(
        "lifecycle, webhook and job scope union",
        uses,
        manifest.scopes,
        expected,
      );
    }
  }
  await refused(
    r,
    "unused scope refused",
    ["unused"],
    () => compile([uses[0]], expected),
    /Unused scopes/,
  );
  await refused(
    r,
    "duplicate scope refused",
    ["duplicate"],
    () => compile(uses, [...expected, expected[0]]),
    /Duplicate/,
  );
  for (const { operation, addonScope } of operations.filter(
    (row) => !("scope" in row.addonScope),
  ))
    await refused(
      r,
      "unverified or unreachable operation not derived",
      [operation],
      () => compile([operation]),
      new RegExp(addonScope.status),
    );
}

const fields = {
  title: ["TXT", text, "Hello"],
  days: ["NUMBER", number, 7],
  show: ["CHECKBOX", checkbox, false],
  help: ["LINK", link, "https://example.org"],
  mode: ["DROPDOWN_SINGLE", dropdown, "week", ["week", "month"]],
  names: ["DROPDOWN_MULTIPLE", dropdownMultiple, ["one"], ["one", "two"]],
  user: ["USER_DROPDOWN_SINGLE", userDropdown, "alice"],
  users: ["USER_DROPDOWN_MULTIPLE", userDropdownMultiple, ["alice", "bob"]],
};
const defaults = Object.fromEntries(
  Object.entries(fields).map(([id, [, , value]]) => [id, value]),
);
const settings = managedSettings({
  tabs: {
    main: {
      name: "Preferences",
      settings: Object.fromEntries(
        Object.entries(fields).map(([id, [, create, value, allowedValues]]) => [
          id,
          create({ name: id, value, ...(allowedValues && { allowedValues }) }),
        ]),
      ),
    },
  },
});

async function settingsPages(r, signed) {
  const managed = await defineAddon({ ...base, settings }).instantiate(
    signed.env,
  );
  try {
    const declared = managed.manifest.settings.tabs[0].settings;
    r.equal("eight managed fields", [], declared.length, 8);
    r.equal("managed install", ["install"], await signed.install(managed), 204);
    const initial = await managed.stores.settings.load("W", "X");
    r.equal("managed defaults", ["install", "load"], initial, {
      generation: initial.generation,
      revision: 1,
      values: defaults,
    });
    for (const [id, [type, , value]] of Object.entries(fields)) {
      const field = declared.find((item) => item.id === id);
      r.equal(
        "managed field codec",
        [id],
        [field.type, field.accessLevel, field.value],
        [type, "ADMINS", value],
      );
      const status = await signed.event(managed, "SETTINGS_UPDATED", {
        settings: [{ id, name: id, value: {} }],
      });
      r.equal(
        "invalid setting leaves revision intact",
        [id],
        [status, await managed.stores.settings.load("W", "X")],
        [400, initial],
      );
      r.count("settings fields");
    }
  } finally {
    await managed.shutdown();
  }
  const hosted = await defineAddon({
    ...base,
    settings: hostedSettings({ handler }),
  }).instantiate(signed.env);
  try {
    await signed.install(hosted);
    r.equal(
      "hosted settings require admin",
      ["GET /settings"],
      [
        hosted.manifest.settings,
        await signed.page(hosted, "/settings"),
        await signed.page(hosted, "/settings", true),
      ],
      ["/settings", 403, 200],
    );
  } finally {
    await hosted.shutdown();
  }
}

function delivery(event) {
  const { workspaceId } = ids;
  const entity = { workspaceId, id: "item" };
  const user = { ...entity, email: "user@example.invalid", name: "Example" };
  const member = { ...entity, userId: "user" };
  const start = "2026-01-01T00:00:00Z",
    end = "2026-01-02T00:00:00Z";
  const dateRange = { start, end };
  if (/TIMER|TIME_ENTRY/.test(event))
    return {
      ...member,
      projectId: null,
      taskId: null,
      tagIds: [],
      description: "Test",
      timeInterval: { start, end: null, duration: null },
      billable: false,
      isLocked: false,
      hourlyRate: null,
      costRate: null,
      customFieldValues: [],
    };
  if (event.includes("INVOICE"))
    return {
      ...member,
      number: "1",
      status: "DRAFT",
      issuedDate: start,
      dueDate: end,
      subtotal: 1,
      discount: 0,
      tax: 0,
      tax2: 0,
      discountAmount: 0,
      taxAmount: 0,
      tax2Amount: 0,
      amount: 1,
      currency: "EUR",
      subject: "Test",
      note: "",
      clientId: "client",
      clientName: "Client",
      clientAddress: "",
      items: [],
    };
  if (event.startsWith("USER_GROUP"))
    return { ...entity, name: "Group", userIds: [], teamManagers: [] };
  if (event.startsWith("USER_"))
    return { ...user, oldEmail: "old@example.invalid" };
  if (event.includes("USERS_"))
    return {
      workspaceId,
      inviter: user,
      invitedUserEmails: [],
      invitedUserNames: [],
    };
  if (event.includes("APPROVAL"))
    return {
      ...entity,
      ownerId: "user",
      dateRange,
      status: {
        state: "PENDING",
        updatedBy: "user",
        updatedAt: start,
        note: "",
      },
    };
  if (event.startsWith("TIME_OFF"))
    return {
      ...member,
      policyId: "policy",
      timeZone: "UTC",
      halfDay: false,
      timeOffPeriod: { period: dateRange },
      note: null,
      balanceDiff: 1,
      createdAt: start,
      requesterUserId: "user",
      excludeDays: [],
      negativeBalanceUsed: 0,
      balanceValueAtRequest: 10,
      status: {
        statusType: "PENDING",
        changedByUserId: null,
        changedByUserName: null,
        changedAt: null,
        note: null,
      },
    };
  if (event === "BALANCE_UPDATED")
    return { ...member, value: "1", note: "", updatedBy: "user" };
  if (event.startsWith("EXPENSE"))
    return {
      ...member,
      expenseId: "item",
      projectId: "project",
      categoryId: "category",
      date: start,
      notes: "",
      quantity: 1,
      billable: false,
      fileId: "file",
      total: 1,
    };
  if (event.startsWith("ASSIGNMENT"))
    return { ...member, projectId: "project", assignmentId: "item" };
  if (event.includes("RATE_UPDATED"))
    return {
      workspaceId,
      rateChangeSource: "USER",
      currency: { id: "currency", code: "EUR" },
      amount: 1,
      since: start,
      modifiedEntity: {
        userId: "user",
        hourlyRate: { amount: 1 },
        costRate: { amount: 1 },
        targetId: "entity",
        membershipType: "WORKSPACE",
        membershipStatus: "ACTIVE",
      },
    };
  return entity;
}

async function startup(r, signed) {
  const run = () => true;
  const custom = {
    ...STANDARD_JOB_STATES,
    oneOpenPerWorkspace: { job: "sync" },
  };
  const input = { id: "sync", concurrency: "parallel", states: custom, run };
  let invalid;
  try {
    preset(input);
  } catch (error) {
    invalid = error;
  }
  r.equal(
    "a preset cannot silently discard a custom state table",
    ["preset", "variable with states"],
    invalid instanceof TypeError,
    true,
  );
  for (const [name, jobs, reason] of [
    ["array", [job({ run })], /map keyed by name/],
    ["mismatched ID", { sync: job({ id: "send", run }) }, /match its name/],
    ["preset ID", { send: preset({ id: "sync", run }) }, /match its name/],
    ["bare slot", { send: custom }, /oneOpenPerWorkspace/],
    ...["oneOpenPerWorkspace", "initial", "open", "moves"].map((field) => [
      "misplaced " + field,
      { sync: { run, [field]: custom[field] } },
      new RegExp(field),
    ]),
    [
      "implicit slot",
      { send: job({ states: custom, run }) },
      /oneOpenPerWorkspace/,
    ],
    ...["one-per-workspace", "one-per-job"].map((concurrency) => [
      concurrency,
      {
        sync: job({
          states: { ...STANDARD_JOB_STATES, open: ["idle", "interrupted"] },
          concurrency,
          run,
        }),
      },
      /running state open/,
    ]),
  ]) {
    await refused(
      r,
      "job declarations reserve named open slots",
      [name],
      () => defineAddon({ ...base, jobs }).compile(),
      reason,
    );
    r.count("invalid job declarations");
  }
  for (const [concurrency, oneOpenPerWorkspace] of [
    ["parallel", true],
    ["one-per-workspace", false],
    ["one-per-workspace", { job: "sync" }],
    ["one-per-job", ["run"]],
    ["one-per-job", { job: "other" }],
  ]) {
    const states = { ...STANDARD_JOB_STATES, oneOpenPerWorkspace };
    await refused(
      r,
      "explicit job policies agree with state slot limits",
      [concurrency, oneOpenPerWorkspace],
      () =>
        defineAddon({
          ...base,
          jobs: { sync: job({ states, concurrency, run }) },
        }).compile(),
      /oneOpenPerWorkspace/,
    );
    r.count("invalid job declarations");
  }
  const key = () => "tag";
  for (const mode of ["once", "reconcile", undefined]) {
    await refused(
      r,
      "a webhook has only one key selector",
      [mode ?? "default"],
      () =>
        defineAddon({
          ...base,
          webhooks: [
            webhook({
              mode,
              events: "NEW_TAG",
              handler,
              key,
              coalesceKey: key,
            }),
          ],
        }).compile(),
      /coalesceKey/,
    );
  }
  const cycle = {};
  cycle.self = cycle;
  for (const [name, value] of Object.entries({
    integer: 1n,
    time: new Date(0),
    number: NaN,
    infinity: Infinity,
    cycle,
    missing: undefined,
    callable: () => null,
  })) {
    const addon = defineAddon({
      ...base,
      components: {
        panel: component.widget({ handler, options: { x: [value] } }),
      },
    });
    await refused(
      r,
      "manifest is JSON without conversions",
      [name],
      () => addon.compile(),
      /manifest JSON/,
    );
    r.count("non-JSON manifest cases");
  }
  for (const parentOrigin of [
    undefined,
    "",
    " ",
    "*",
    "https://app.clockify.me/",
  ]) {
    await refused(
      r,
      "parent origin required before serving",
      [String(parentOrigin)],
      () => defineAddon(base).instantiate({ ...signed.env, parentOrigin }),
      /parentOrigin/,
    );
    r.count("parent origin refusals");
  }
  const path = "/hook";
  const hooks = ["NEW_TAG", "TAG_UPDATED"].map((events, index) =>
    webhook({ events, path, handler: () => ({ status: 201 + index }) }),
  );
  await refused(
    r,
    "same event cannot be registered twice on a path",
    [path],
    () => defineAddon({ ...base, webhooks: [hooks[0], hooks[0]] }).compile(),
    /Duplicate webhook/,
  );
  const app = await defineAddon({ ...base, webhooks: hooks }).instantiate(
    signed.env,
  );
  try {
    r.equal(
      "shared path dispatches each event to its own declaration",
      [path],
      [
        await signed.install(app),
        await signed.deliver(app, "NEW_TAG"),
        await signed.deliver(app, "TAG_UPDATED"),
      ],
      [204, 201, 202],
    );
  } finally {
    await app.shutdown();
  }
}

async function subscriptions(r, signed) {
  r.equal(
    "webhook catalog",
    [],
    [events.length, new Set(events).size],
    [51, 51],
  );
  r.bounds.events = events.length;
  for (const mode of ["reconcile", "once"]) {
    const spec = (names, work) =>
      webhook({
        mode,
        events: names,
        handler: work,
        ...(mode === "once" && { key: () => "same" }),
      });
    await refused(
      r,
      "webhook limit counts events",
      [mode, "21 events"],
      () =>
        defineAddon({
          ...base,
          webhooks: [spec(events.slice(0, 21), handler)],
        }).compile(),
      /20/,
    );
    for (let start = 0; start < events.length; start += 20) {
      const batch = events.slice(start, start + 20);
      const seen = [];
      const app = await defineAddon({
        ...base,
        webhooks: [
          spec(batch, (ctx) => {
            seen.push([ctx.event, ctx.payload.event]);
            return { status: 200 };
          }),
        ],
      }).instantiate(signed.env);
      try {
        r.equal(
          "manifest preserves webhook events",
          [mode, "offset " + start],
          app.manifest.webhooks.map((row) => row.event),
          batch,
        );
        r.equal(
          "webhook installation",
          [mode, "offset " + start],
          await signed.install(app),
          204,
        );
        for (const name of batch) {
          seen.length = 0;
          const first = await signed.deliver(app, name);
          const second = await signed.deliver(app, name);
          r.equal(
            "signed payload and duplicate decision",
            [mode, name],
            [first, second, [...seen]],
            mode === "once"
              ? [200, 204, [[name, name]]]
              : [
                  200,
                  200,
                  [
                    [name, name],
                    [name, name],
                  ],
                ],
          );
          r.count("event and mode cases");
        }
      } finally {
        await app.shutdown();
      }
    }
  }
  await refused(
    r,
    "once requires business key",
    ["missing key"],
    () =>
      defineAddon({
        ...base,
        webhooks: [webhook({ mode: "once", events: "NEW_TAG", handler })],
      }).compile(),
    /key function/,
  );
}

async function overlapping(r, signed, app, dialect, event, control) {
  const once = event === "TAG_UPDATED";
  const steps = [dialect, event];
  const deliver = () => signed.deliver(app, event);
  const first = deliver();
  try {
    const entered = await Promise.race([
      control.entered.promise.then(() => true),
      first.then(() => false),
    ]);
    r.equal("handler admitted", steps, entered, true);
    if (!entered) return;
    const overlap = await Promise.all([deliver(), deliver()]);
    r.equal(
      "overlap returns accepted without parallel work",
      steps,
      [overlap, control.calls],
      [[202, 202], 1],
    );
  } finally {
    control.release.resolve();
  }
  r.equal(
    "only reconciliation drains a trailing pass",
    steps,
    [await first, control.calls],
    [200, once ? 1 : 2],
  );
  r.equal(
    "once retains completion but reconciliation reopens",
    steps,
    [await deliver(), control.calls],
    once ? [204, 1] : [200, 3],
  );
  r.count("overlap schedules");
}

function controlledWebhook(event) {
  const state = { calls: 0, entered: deferred(), release: deferred() };
  const spec = webhook({
    events: event,
    ...(event === "TAG_UPDATED" && {
      mode: "once",
      key: (payload) => payload.id,
    }),
    async handler() {
      state.calls++;
      if (state.calls === 1) {
        state.entered.resolve();
        await state.release.promise;
      }
      return { status: 200 };
    },
  });
  return { state, spec };
}

async function coldStartAndDrain(r, signed, { dialect, first, clock }) {
  const locked = deferred(),
    migrate = deferred();
  const binding = deferred(),
    resume = deferred();
  let calls = 0;
  const addon = defineAddon({
    ...base,
    jobs: { sync: job({ run: () => calls++ }) },
  });
  const slow = addon.ready({
    ...signed.env,
    now: clock.now,
    jobOptions: { shutdownWaitMs: 75, autoRenew: false },
    db: {
      ...first.db,
      async withMigrationLock(...args) {
        locked.resolve();
        await migrate.promise;
        return first.db.withMigrationLock(...args);
      },
    },
  });
  try {
    await Promise.race([locked.promise, slow]);
    const invalid = await addon.ready({}).catch((error) => error.message);
    const fallback = addon.ready();
    migrate.resolve();
    const selected = await fallback.catch(() => undefined);
    r.equal(
      "a failed override retains the pending cold startup",
      [dialect, "pause migration", "reject missing parent", "select default"],
      [
        /parentOrigin/.test(invalid),
        slow === fallback,
        selected === (await slow),
      ],
      [true, true, true],
    );
    const app = await slow;
    await signed.install(app);
    const jobs = app.jobs.forInstallation(ids, async () => {
      await app.stores.settings.load("W", "X");
      binding.resolve();
      await resume.promise;
      return {};
    });
    const started = await jobs.start("sync");
    await Promise.race([binding.promise, started.completion]);
    await app.shutdown();
    resume.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    r.equal(
      "a binding resumed after shutdown cannot enter a job",
      [dialect, "pause after settings", "drain", "resume binding"],
      [started.status, (await started.completion).reason, calls],
      ["started", "shutting-down", 0],
    );
  } finally {
    migrate.resolve();
    resume.resolve();
    await (await slow).shutdown();
    await first.installations.delete(ids);
  }
}

async function settingsReinstall(r, signed, { dialect, first, second, clock }) {
  const callbacks = [];
  const addon = defineAddon({
    ...base,
    settings,
    onSettingsUpdated: (ctx) => {
      callbacks.push(ctx.settings.days);
    },
  });
  const app = await addon.instantiate({
    ...signed.env,
    db: first.db,
    now: clock.now,
  });
  const peer = first.db
    ? await addon.instantiate({ ...signed.env, db: second.db, now: clock.now })
    : app;
  const remove = () => signed.event(peer, "DELETED", { asUser: "owner" });
  const write = app.stores.settings.save;
  try {
    for (const side of ["before", "after"]) {
      await signed.install(peer);
      const previous = await peer.stores.settings.load("W", "X");
      const paused = deferred(),
        resume = deferred();
      const change = () =>
        signed.event(app, "SETTINGS_UPDATED", {
          settings: [{ id: "days", name: "days", value: 24 }],
        });
      app.stores.settings.save = async (input) => {
        const result = side === "after" ? await write(input) : undefined;
        paused.resolve();
        await resume.promise;
        return result ?? write(input);
      };
      const old = change();
      await Promise.race([paused.promise, old]);
      app.stores.settings.save = write;
      try {
        await remove();
        await signed.install(peer);
      } finally {
        resume.resolve();
      }
      const rejected = await old;
      const replacement = await peer.stores.settings.load("W", "X");
      const steps = [
        dialect,
        "stall " + side + " save",
        "delete",
        "reinstall at same time",
        "resume",
      ];
      r.equal(
        "stale managed settings cannot mutate or notify a replacement",
        steps,
        [
          rejected,
          callbacks.slice(),
          previous.generation !== replacement.generation,
          replacement.revision,
          replacement.values,
        ],
        [409, [], true, 1, defaults],
      );
      r.equal(
        "the replacement accepts its own update",
        steps,
        [await change(), callbacks.slice()],
        [204, [24]],
      );
      callbacks.length = 0;
      await remove();
      r.count("settings reinstalls");
    }
  } finally {
    app.stores.settings.save = write;
    await Promise.all([peer.shutdown(), app.shutdown()]);
  }
}

async function hostedSettingsReinstall(
  r,
  signed,
  { dialect, first, second, clock },
) {
  let calls = 0;
  const definition = defineAddon({
    ...base,
    settings: hostedSettings({ handler }),
    onSettingsUpdated: {
      uses: ["workspaces.get"],
      handler() {
        calls++;
      },
    },
  });
  const instantiate = ({ db }) =>
    definition.instantiate({ ...signed.env, db, now: clock.now });
  const app = await instantiate(first);
  const peer = first === second ? app : await instantiate(second);
  const installations = app.stores.installations;
  const { load } = installations;
  const remove = () => signed.event(peer, "DELETED", { asUser: "owner" });
  const change = () =>
    signed.event(app, "SETTINGS_UPDATED", {
      settings: [{ id: "days", name: "days", value: 24 }],
    });
  try {
    await signed.install(peer);
    installations.load = async (...ids) => {
      installations.load = load;
      const record = await load(...ids);
      await remove();
      await signed.install(peer);
      return record;
    };
    r.equal(
      "hosted settings callbacks recheck generation after binding a client",
      [dialect, "load client", "delete", "reinstall", "resume", "new update"],
      [
        await change(),
        calls,
        await change(),
        calls,
        await remove(),
        await change(),
        calls,
      ],
      [409, 0, 204, 1, 204, 401, 1],
    );
    r.count("hosted settings reinstalls");
  } finally {
    installations.load = load;
    await Promise.all([peer.shutdown(), app.shutdown()]);
  }
}

async function settingsWriteFence(
  r,
  signed,
  { dialect, first, second, clock },
) {
  for (const page of [settings, hostedSettings({ handler })]) {
    let entered = 0,
      writes = 0;
    const addon = defineAddon({
      ...base,
      settings: page,
      onSettingsUpdated: {
        uses: ["tags.create"],
        async handler(ctx) {
          entered++;
          await ctx.clockify.tags.create({ name: "Changed" });
        },
      },
    });
    const instantiate = ({ db }) =>
      addon.instantiate({
        ...signed.env,
        db,
        now: clock.now,
        fetch: async () => {
          writes++;
          return Response.json({ id: "tag", name: "Changed" });
        },
      });
    const app = await instantiate(first);
    const peer = first === second ? app : await instantiate(second);
    const remove = () => signed.event(peer, "DELETED", { asUser: "owner" });
    const change = () =>
      signed.event(app, "SETTINGS_UPDATED", {
        settings: [{ id: "days", name: "days", value: 24 }],
      });
    const { installations } = app.stores;
    const { getStatus } = installations;
    try {
      await signed.install(peer);
      const previous = await peer.stores.settings.load("W", "X");
      installations.getStatus = async (...args) => {
        installations.getStatus = getStatus;
        const status = await getStatus(...args);
        await remove();
        await signed.install(peer);
        return status;
      };
      const stale = await change();
      const replacement = await peer.stores.settings.load("W", "X");
      r.equal(
        "settings writes recheck generation after a delayed successful preflight",
        [
          dialect,
          page.kind,
          "read ACTIVE",
          "reinstall",
          "return ACTIVE",
          "write",
          "fresh update",
        ],
        [
          previous.generation !== replacement.generation,
          stale,
          entered,
          writes,
          await change(),
          entered,
          writes,
        ],
        [true, 401, 1, 0, 204, 2, 1],
      );
      r.count("delayed settings preflights");
    } finally {
      installations.getStatus = getStatus;
      await remove();
      await Promise.all([peer.shutdown(), app.shutdown()]);
    }
  }
}

async function lifecycle(r, signed, { dialect, first, second, clock }) {
  const { db } = first;
  const reconcile = controlledWebhook("NEW_TAG"),
    once = controlledWebhook("TAG_UPDATED");
  const hooks = [];
  const table = defineInstallationTable({
    name: "owned",
    columnsSql: "value TEXT",
    primaryKeySql: "workspace_id, addon_id",
  });
  const paused = deferred(),
    resume = deferred();
  let admission, jobControl;
  const addon = defineAddon({
    ...base,
    settings,
    components: { page: component.sidebar({ handler }) },
    webhooks: [reconcile.spec, once.spec],
    ...(db && {
      migrations: [{ version: 1, statements: [table] }],
      jobs: {
        other: job({
          states: { ...STANDARD_JOB_STATES, open: ["running"] },
          run: () => true,
        }),
        sync: job({
          async run(ctx) {
            await ctx.processRow({
              rowKey: "row",
              marker: "marker",
              send: () => ({ status: "created", targetId: "stored" }),
            });
            const saved = await ctx.store.getSubject(ctx.subjectId);
            const row = await ctx.store.getRow(ctx.subjectId, "row");
            const receipt = await ctx.store.getReceipt(ctx.receiptId);
            r.equal(
              "job context presents public IDs throughout",
              [dialect, "subject", "row", "receipt"],
              [
                saved?.id,
                saved?.kind,
                row?.subjectId,
                receipt?.subjectId,
                receipt?.kind,
              ],
              ["example", "run", "example", "example", "run"],
            );
            paused.resolve();
            await resume.promise;
          },
        }),
      },
    }),
    async onInstalled(ctx) {
      hooks.push("installed");
      jobControl = ctx.jobs;
      if (db)
        admission = await ctx.jobs.start("sync", { subjectId: "example" });
    },
    onStatusChanged(ctx) {
      hooks.push(ctx.payload.status);
    },
    onSettingsUpdated(ctx) {
      hooks.push(ctx.settings.days);
    },
    onDeleted(ctx) {
      hooks.push("clockify" in ctx ? "client exposed" : "deleted");
    },
  });
  const env = {
    ...signed.env,
    db,
    now: clock.now,
    jobOptions: {
      maxConcurrentJobs: 1,
      leaseMs: 1,
      autoRenew: false,
      shutdownWaitMs: 0,
    },
  };
  const app = await addon.instantiate(env);
  const status = (status) => signed.event(app, "STATUS_CHANGED", { status });
  const remove = () => signed.event(app, "DELETED", { asUser: "owner" });
  const page = () => signed.page(app, "/components/page");
  const update = () =>
    signed.event(app, "SETTINGS_UPDATED", {
      settings: [{ id: "days", name: "days", value: 9 }],
    });
  const tables = [
    "clockify_installations",
    "clockify_settings",
    "clockify_installation_webhook_leases",
    "clockify_job_subjects",
    "clockify_job_leases",
    "clockify_job_receipts",
    "clockify_job_rows",
    "owned",
  ];
  async function tableSizes() {
    const sizes = [];
    for (const name of tables) {
      const rows = await second.db.run(
        sql(
          "SELECT 1 FROM " + name + " WHERE workspace_id = ? AND addon_id = ?",
          ["W", "X"],
        ),
      );
      sizes.push(rows.length);
    }
    return sizes;
  }
  try {
    r.equal(
      "missing installation denied",
      [dialect],
      [await page(), await update(), await status("ACTIVE")],
      [403, 401, 401],
    );
    const installed = await signed.install(app);
    const initial = await app.stores.settings.load("W", "X");
    r.equal(
      "active installation",
      [dialect],
      [installed, await page(), await update()],
      [204, 200, 204],
    );
    r.equal(
      "managed update preserves defaults",
      [dialect],
      await app.stores.settings.load("W", "X"),
      {
        generation: initial.generation,
        revision: 2,
        values: { ...defaults, days: 9 },
      },
    );
    const managed = app.stores.settings;
    const { load, save } = managed;
    let reads = 0;
    const change = (value) =>
      signed.event(app, "SETTINGS_UPDATED", {
        settings: [{ id: "days", name: "days", value }],
      });
    const accepted = [];
    try {
      managed.load = (...args) => {
        reads++;
        return load(...args);
      };
      managed.save = async (input) => {
        const saved = await save(input);
        if (input.values.days === 2) accepted.push(await change(3));
        return saved;
      };
      accepted.push(await change(2));
      r.equal(
        "hook sees its own accepted revision with one load per update",
        [dialect, "save 2", "save 3", "deliver 3", "deliver 2"],
        [reads, accepted, hooks.slice(-2)],
        [2, [204, 204], [3, 2]],
      );
      r.count("settings interleavings");
    } finally {
      managed.load = load;
      managed.save = save;
    }
    await overlapping(r, signed, app, dialect, "NEW_TAG", reconcile.state);
    await overlapping(r, signed, app, dialect, "TAG_UPDATED", once.state);
    r.equal(
      "inactive installation denied",
      [dialect],
      [
        await status("INACTIVE"),
        await page(),
        await signed.deliver(app, "NEW_TAG"),
        await signed.deliver(app, "TAG_UPDATED"),
      ],
      [204, 403, 403, 403],
    );
    r.equal(
      "reactivation restores handlers",
      [dialect],
      [
        await status("ACTIVE"),
        await page(),
        await signed.deliver(app, "NEW_TAG"),
      ],
      [204, 200, 200],
    );
    if (db) {
      if (admission?.status !== "started")
        throw Error("Expected a running job after installation");
      await Promise.race([paused.promise, admission.completion]);
      const refused = await jobControl.start("other", { subjectId: "second" });
      r.equal(
        "admission capacity spans all state tables",
        [dialect, "first running", "second starts"],
        [refused.reason, await jobControl.status("second")],
        ["too-many-jobs", undefined],
      );
      const legacyId = JSON.stringify(["W", "X", "orphan"]);
      await db.run(
        sql(
          `INSERT INTO clockify_job_subjects
      (id,workspace_id,addon_id,kind,state,revision,open_key,data_json,created_at,updated_at,generation)
      VALUES (?,'W','X',?,'idle',0,?,'{}',1,1,?)`,
          [
            legacyId,
            JSON.stringify(["sync", "run"]),
            JSON.stringify(["W", "X"]),
            crypto.randomUUID(),
          ],
        ),
      );
      clock.time++;
      const restarted = await addon.instantiate({ ...env, db: second.db });
      try {
        r.equal(
          "startup removes stranded managed revision-zero reservations",
          [dialect, "insert without receipt", "restart"],
          await jobControl.status("orphan"),
          undefined,
        );
        const receipt = await readReceipt(db, admission.receiptId);
        r.equal(
          "runtime startup repairs before any subject read",
          [dialect, "expire", "instantiate"],
          receipt.status,
          "interrupted",
        );
        resume.resolve();
        r.equal(
          "old invocation cannot complete after startup repair",
          [dialect],
          (await admission.completion).status,
          "interrupted",
        );
        const leases = createJobStore(db, { now: clock.now });
        await leases.leaseAcquire(receipt.subjectId, "inspection");
      } finally {
        await restarted.shutdown();
      }
      await db.run(
        sql("INSERT INTO owned VALUES (?, ?, ?)", ["W", "X", "owned"]),
      );
      await second.installations.save({
        ...installation(),
        workspaceId: "other",
      });
      r.equal(
        "clean reconciliation removes its row and retains once completion",
        [dialect, "finish clean", "check persisted modes"],
        (
          await db.run(
            sql(
              "SELECT mode, status FROM clockify_installation_webhook_leases WHERE workspace_id = ? AND addon_id = ?",
              ["W", "X"],
            ),
          )
        ).map(({ mode, status }) => [mode, status]),
        [["once", "completed"]],
      );
      await app.stores.reconcileLeases.startReconcile({
        ...ids,
        key: "active",
        owner: "pending",
        leaseMs: 10,
      });
      r.equal(
        "cascade starts with every table populated",
        [dialect, ...tables],
        await tableSizes(),
        [1, 1, 2, 1, 1, 1, 1, 1],
      );
    }
    r.equal(
      "DELETED removes installation",
      [dialect],
      [
        await remove(),
        await page(),
        await update(),
        await signed.deliver(app, "NEW_TAG"),
      ],
      [204, 403, 401, 401],
    );
    if (db) {
      r.equal(
        "ON DELETE CASCADE clears only this installation",
        [dialect, ...tables],
        [
          await tableSizes(),
          await second.installations.getStatus("other", "X"),
        ],
        [tables.map(() => 0), "ACTIVE"],
      );
      r.bounds["cascade tables"] =
        (r.bounds["cascade tables"] ?? 0) + tables.length;
    }
    r.equal(
      "unconditional deletion omits clockify",
      [dialect, "repeat DELETED"],
      [await remove(), hooks],
      [204, ["installed", 9, 3, 2, "INACTIVE", "ACTIVE", "deleted", "deleted"]],
    );
    r.count("lifecycle histories");
  } finally {
    resume.resolve();
    reconcile.state.release.resolve();
    once.state.release.resolve();
    await app.shutdown();
    await admission?.completion;
  }
}

async function jobScopes(r, signed, { dialect, first, clock }) {
  const gate = deferred();
  const run = () => gate.promise;
  const { run: stage } = STANDARD_JOB_STATES.kinds;
  const stages = {
    ...STANDARD_JOB_STATES,
    kinds: { prepare: stage, review: stage },
  };
  let jobs;
  const app = await defineAddon({
    ...base,
    onInstalled(ctx) {
      jobs = ctx.jobs;
    },
    jobs: {
      workspace: job({ concurrency: "one-per-workspace", run }),
      stages: job({ states: { ...stages, oneOpenPerWorkspace: true }, run }),
      upload: job({ states: stages, concurrency: "one-per-job", run }),
      export: job({ concurrency: "one-per-job", run }),
    },
  }).instantiate({
    ...signed.env,
    db: first.db,
    now: clock.now,
    jobOptions: { maxConcurrentJobs: 6, autoRenew: false },
  });
  const completions = [];
  try {
    await signed.install(app);
    const priorSlot = (id, name, stage, generation) => {
      const kind = JSON.stringify([name, stage]);
      return sql(
        `INSERT INTO clockify_job_subjects
         (id,workspace_id,addon_id,kind,state,revision,open_key,data_json,created_at,updated_at,generation)
         VALUES (?,'W','X',?,'idle',2,?,'{}',1,1,?)`,
        [id, kind, JSON.stringify(["W", "X", kind]), generation],
      );
    };
    const previous = Array.from({ length: 65 }, (_, index) => {
      const name = "earlier-" + index;
      return priorSlot(
        JSON.stringify(["W", "X", name]),
        name,
        "run",
        crypto.randomUUID(),
      );
    });
    await first.db.atomic(previous);
    for (const [name, stage, other, next] of [
      ["workspace", "run", "stages", "review"],
      ["upload", "prepare", "upload", "review"],
    ]) {
      const id = JSON.stringify(["W", "X", "prior"]);
      const generation = crypto.randomUUID();
      await first.db.run(priorSlot(id, name, stage, generation));
      await app.jobs.repairInterrupted();
      const before = await jobs.status("prior");
      const attempt = await jobs.start(other, { kind: next });
      if (attempt.status === "started") completions.push(attempt.completion);
      r.equal(
        "legacy open slots retain their declared scope on upgrade",
        [dialect, name, stage, other, next],
        [before?.revision, before?.generation === generation, attempt.reason],
        [2, true, "open-subject-exists"],
      );
      await first.db.run(
        sql(
          "DELETE FROM clockify_job_subjects WHERE id = ? AND generation = ?",
          [id, generation],
        ),
      );
      r.count("legacy slot upgrades");
    }
    const earlier = await first.db.run(
      sql(
        "SELECT open_key FROM clockify_job_subjects WHERE creation = 'legacy' ORDER BY id",
      ),
    );
    r.equal(
      "slot recovery preserves earlier jobs from other declarations",
      [dialect, "page past unrelated slots"],
      earlier.map((row) => row.open_key).sort(),
      previous.map((statement) => statement.params[2]).sort(),
    );
    for (const [name, kind, expected] of [
      ["stages", "prepare", "started"],
      ["workspace", "run", "open-subject-exists"],
      ["upload", "prepare", "started"],
      ["upload", "review", "open-subject-exists"],
      ["export", "run", "started"],
    ]) {
      const subjectId = name + "-" + kind;
      const result = await jobs.start(name, { kind, subjectId });
      if (result.status === "started") completions.push(result.completion);
      r.equal(
        "workspace and job slots span the right stages",
        [dialect, name, kind],
        [result.reason ?? result.status, !!(await jobs.status(subjectId))],
        [expected, expected === "started"],
      );
      r.count("open slot admissions");
    }
  } finally {
    gate.resolve(true);
    const results = await Promise.all(completions);
    await app.shutdown();
    r.equal(
      "distinct slot owners can all finish",
      [dialect],
      results.map((x) => x.status),
      ["succeeded", "succeeded", "succeeded"],
    );
  }
}

async function slotChanges(r, signed, { dialect, first, second, clock }) {
  const db = first.db;
  const name = "staged";
  const states = {
    ...STANDARD_JOB_STATES,
    open: ["running", "succeeded"],
    kinds: {
      fetch: STANDARD_JOB_STATES.kinds.run,
      save: STANDARD_JOB_STATES.kinds.run,
    },
  };
  const gate = deferred();
  function start(concurrency) {
    return defineAddon({
      ...base,
      jobs: {
        [name]: job({
          concurrency,
          states: concurrency
            ? states
            : { ...states, open: ["running"], oneOpenPerWorkspace: ["save"] },
          run: (ctx) => (ctx.kind === "save" ? gate.promise : true),
        }),
      },
    }).instantiate({
      ...signed.env,
      db,
      now: clock.now,
      jobOptions: { autoRenew: false },
    });
  }
  const identity = JSON.stringify(["W", "X", "prior"]);
  const kind = (stage) => JSON.stringify([name, stage]);
  const generation = crypto.randomUUID();
  await db.run(
    sql(
      `INSERT INTO clockify_job_subjects
    (id, workspace_id, addon_id, kind, state, revision, data_json, created_at, updated_at, generation, creation)
    VALUES (?, 'W', 'X', ?, 'succeeded', 2, '{}', 1, 1, ?, 'admission')`,
      [identity, kind("fetch"), generation],
    ),
  );
  const workspace = JSON.stringify(["W", "X"]);
  const named = JSON.stringify(["W", "X", "job", name]);
  for (const [policy, slot] of [
    ["one-per-workspace", workspace],
    ["one-per-job", named],
    ["parallel", null],
    ["one-per-job", named],
    ["one-per-workspace", workspace],
    ["parallel", null],
  ]) {
    const app = await start(policy);
    try {
      const rows = await second.db.run(
        sql(
          "SELECT open_key, generation, revision FROM clockify_job_subjects WHERE id = ?",
          [identity],
        ),
      );
      r.equal(
        "restart applies the current policy past the first page",
        [dialect, policy],
        rows.map((row) => [row.open_key, row.generation, Number(row.revision)]),
        [[slot, generation, 2]],
      );
      r.count("slot policy changes");
    } finally {
      await app.shutdown();
    }
  }
  const app = await start();
  const jobs = app.jobs.forInstallation(ids, async () => ({}));
  const completions = [];
  async function admit(subjectId, stage) {
    const result = await jobs.start(name, { subjectId, kind: stage });
    if (result.status === "started") completions.push(result.completion);
    return result;
  }
  try {
    const other = await admit("another", "fetch");
    await other.completion;
    const active = await admit("prior", "save");
    await app.jobs.repairInterrupted();
    const blocked = await admit("another", "save");
    const subject = await jobs.status("prior");
    r.equal(
      "running stage binds the slot and receipt",
      [dialect, "fetch", "save", "repair", "second save"],
      [
        subject.kind,
        (await readReceipt(second.db, active.receiptId)).kind,
        blocked.reason,
        (await jobs.status("another")).kind,
      ],
      ["save", kind("save"), "open-subject-exists", "fetch"],
    );
    gate.resolve(true);
    await active.completion;
    const next = await admit("another", "save");
    r.equal(
      "closing the active stage releases its slot",
      [dialect, "finish", "second save"],
      [(await next.completion)?.status, (await jobs.status("another")).kind],
      ["succeeded", "save"],
    );
  } finally {
    gate.resolve(true);
    await Promise.all(completions);
    await app.shutdown();
  }
}

async function browser(r, signed) {
  const { callAction, callView, defineComponent } = source("ui/component");
  const scriptPath = "/assets/app.js",
    stylePath = "/assets/app.css";
  const assets = {
    [scriptPath]: { type: "module", body: "export const ready = true;" },
    [stylePath]: { type: "style", body: "main { display: block }" },
  };
  const results = [
    ["hello", "hello"],
    [
      { body: "raw", page: 2 },
      { body: "raw", page: 2 },
    ],
    [
      { status: 200, items: [1] },
      { status: 200, items: [1] },
    ],
    [
      { status: "active", items: [2] },
      { status: "active", items: [2] },
    ],
    [json({ status: 204 }), { status: 204 }],
    [httpResponse({ status: 200, body: "text" }), "text"],
    [
      httpResponse({
        status: 201,
        headers: { "content-type": "text/plain" },
        body: "created",
      }),
      "created",
    ],
    [httpResponse({ status: 204 }), undefined],
    [{ status: 204 }, { status: 204 }],
    [{ status: 200 }, { status: 200 }],
    [{ body: "text" }, { body: "text" }],
    [json({ at: new Date(0) }), { at: "1970-01-01T00:00:00.000Z" }],
  ];
  const app = await defineAddon({
    ...base,
    assets,
    components: {
      panel: component.sidebar({
        handler: defineComponent({ title: "Panel", scriptPath, stylePath }),
      }),
    },
    views: {
      current: view({ handler: () => ({ page: 2 }) }),
      status: view({ handler: () => ({ status: 204 }) }),
    },
    actions: {
      convert: action({
        parseBody(input) {
          if (typeof input?.countText !== "string") throw TypeError();
          return { count: Number(input.countText) };
        },
        handler: ({ body }) => body,
      }),
      save: action({
        parseBody(input) {
          if (!Number.isInteger(input)) throw Error();
          return input;
        },
        handler: ({ body }) => results[body][0],
      }),
    },
  }).instantiate(signed.env);
  try {
    await signed.install(app);
    for (const [path, asset] of Object.entries(assets)) {
      const res = await app.fetchHandler(new Request(base.baseUrl + path));
      r.equal(
        "public module and stylesheet routes",
        [path],
        [
          res.status,
          res.headers.get("content-type").split(";")[0],
          await res.text(),
        ],
        [
          200,
          asset.type === "module" ? "text/javascript" : "text/css",
          asset.body,
        ],
      );
      r.count("public assets");
    }
    for (const origin of [
      undefined,
      "",
      base.baseUrl,
      "https://other.invalid",
    ]) {
      for (const site of [
        undefined,
        "same-origin",
        "same-site",
        "cross-site",
      ]) {
        for (const method of ["GET", "POST"]) {
          const headers = { "x-addon-token": signed.viewer };
          if (origin !== undefined) headers.origin = origin;
          if (site !== undefined) headers["sec-fetch-site"] = site;
          const post = method === "POST";
          const res = await app.fetchHandler(
            new Request(
              base.baseUrl + (post ? "/actions/save" : "/views/current"),
              { method, headers, ...(post && { body: "0" }) },
            ),
          );
          const allowed =
            site !== "cross-site" &&
            (origin === base.baseUrl ||
              (!post && origin === undefined && site === "same-origin"));
          r.equal(
            "view fallback requires same-origin metadata and an absent Origin",
            [origin, site, method],
            res.status,
            allowed ? 200 : 403,
          );
          r.count("browser origin cases");
        }
      }
    }
    const dispatch = (path, init) => {
      const headers = new Headers(init.headers);
      headers.set("sec-fetch-site", "same-origin");
      if (init.method === "POST") headers.set("origin", base.baseUrl);
      return app.fetchHandler(
        new Request(base.baseUrl + path, { ...init, headers }),
      );
    };
    r.equal(
      "signed view without a scripted Origin",
      ["GET"],
      await callView("/views/current", signed.viewer, dispatch),
      { page: 2 },
    );
    r.equal(
      "status-only views preserve JSON data",
      ["GET", "status"],
      await callView("/views/status", signed.viewer, dispatch),
      { status: 204 },
    );
    r.equal(
      "actions transform the wire value before dispatch",
      ["POST", "convert"],
      await callAction(
        "/actions/convert",
        { countText: "42" },
        signed.viewer,
        dispatch,
      ),
      { count: 42 },
    );
    for (const [index, [, expected]] of results.entries()) {
      const result = await callAction(
        "/actions/save",
        index,
        signed.viewer,
        dispatch,
      );
      r.equal(
        "JSON and explicit HTTP actions round trip",
        ["POST", index],
        result,
        expected,
      );
      r.count("action results");
    }
  } finally {
    await app.shutdown();
  }
}

async function stalledHttp(r, running, trust) {
  const entered = deferred();
  const resume = deferred();
  running.addon.registerHandler("/pending", "GET", async () => {
    entered.resolve("entered");
    await resume.promise;
    return { status: 200 };
  });
  const response = fetch(running.url + "/pending", {
    signal: AbortSignal.timeout(3000),
  }).then(
    () => "returned",
    (error) => (error.name === "TimeoutError" ? "timeout" : "closed"),
  );
  let timer;
  try {
    const state = await Promise.race([entered.promise, response]);
    const drain = running.close();
    const shared = running.close() === drain;
    const result = await Promise.race([
      Promise.all([drain, response]).then(([, status]) => status),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("stalled"), 1_000);
      }),
    ]);
    r.equal(
      "Node closes a pending HTTP exchange within the shared drain",
      [trust, "enter handler", "close twice"],
      [
        state,
        shared,
        result,
        running.server.listening,
        running.addon.jobs.accepting,
      ],
      ["entered", true, "closed", false, false],
    );
    r.count("HTTP shutdown schedules");
  } finally {
    clearTimeout(timer);
    resume.resolve();
  }
}

async function requestIds(r, signed) {
  const { serve } = source("runtime/node");
  for (const trustIncomingRequestId of [false, true]) {
    const running = await serve(defineAddon({ ...base, store: "memory" }), {
      ...signed.env,
      trustIncomingRequestId,
      maxBodyBytes: 2,
      env: {},
      port: 0,
      jobOptions: { shutdownWaitMs: 40 },
    });
    const app = running.addon;
    try {
      let handlerId;
      app.registerHandler("/fail", "GET", (req) => {
        handlerId = req.headers["request-id"];
        throw Error("failed");
      });
      app.registerHandler("/invalid", "GET", (req) => {
        handlerId = req.headers["request-id"];
        return { body: new Map() };
      });
      const ids = new Set();
      for (const [adapter, dispatch] of [
        [
          "Fetch",
          (path, init) =>
            app.fetchHandler(new Request(base.baseUrl + path, init)),
        ],
        [
          "Node",
          (path, init) =>
            fetch(running.url + path, {
              ...init,
              signal: AbortSignal.timeout(3000),
            }),
        ],
      ]) {
        for (const [method, path, status, body] of [
          ["GET", "/missing", 404],
          ["POST", "/manifest", 405],
          ["OPTIONS", "/manifest", 204],
          ["POST", "/manifest", 413, "large"],
          ["GET", "/fail", 500],
          ["GET", "/invalid", 500],
        ]) {
          handlerId = undefined;
          const response = await dispatch(path, {
            method,
            body,
            headers: { "Request-Id": "incoming" },
          });
          const id = response.headers.get("request-id");
          await response.arrayBuffer();
          r.equal(
            "request ID covers parser, router, handler and encoding errors",
            [adapter, trustIncomingRequestId, method, path, status],
            [
              response.status,
              trustIncomingRequestId
                ? id === "incoming"
                : /^[a-f0-9-]{36}$/.test(id) && !ids.has(id),
              handlerId,
            ],
            [status, true, status === 500 ? id : undefined],
          );
          ids.add(id);
          r.count("request ID cases");
        }
      }
      await stalledHttp(r, running, trustIncomingRequestId);
    } finally {
      await running.close();
    }
  }
}

export async function run(r) {
  const signed = await signedRequests();
  await startup(r, signed);
  await requestIds(r, signed);
  await browser(r, signed);
  await components(r, signed);
  await scopes(r);
  await settingsPages(r, signed);
  await subscriptions(r, signed);
  await forEachStore(r, async (pair) => {
    if (pair.first.db) await coldStartAndDrain(r, signed, pair);
    await settingsReinstall(r, signed, pair);
    await hostedSettingsReinstall(r, signed, pair);
    await settingsWriteFence(r, signed, pair);
    await lifecycle(r, signed, pair);
    if (pair.first.db) {
      await jobScopes(r, signed, pair);
      await slotChanges(r, signed, pair);
    }
  });
}
