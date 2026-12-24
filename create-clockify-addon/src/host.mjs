import { AsyncLocalStorage } from "node:async_hooks";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { launchBrowser } from "./browser.mjs";
import { jobsEnded } from "./job-runs.mjs";
import { memoryCodec } from "./link-pages.mjs";
import { fits } from "./tested-routes.mjs";

export const HOST_ROLES = Object.freeze([
  "owner",
  "admin",
  "team_manager",
  "project_manager",
  "team_manager+project_manager",
  "member",
]);
export const HOST_PLANS = Object.freeze([
  "TRIAL",
  "FREE",
  "BASIC",
  "STANDARD",
  "PRO",
  "ENTERPRISE",
]);
export const HOST_THEMES = Object.freeze(["DEFAULT", "DARK"]);
const servicePath =
  /^\/(?:api\/v1|report\/v1|pto|locations|screenshots)(?:\/|$)/;
const loopbackHost = /^(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])$/;
const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;

/** Replace tokens and the given secrets in text, for anything a host shows or logs. */
export function hideSecrets(text, secrets = []) {
  return secrets
    .filter(Boolean)
    .reduce(
      (value, secret) => value.replaceAll(secret, "[secret]"),
      String(text),
    )
    .replace(jwt, "[token]");
}

function checkSwitches({ role, plan, currency, timeZone }) {
  if (!HOST_ROLES.includes(role))
    throw new TypeError(`Choose a role: ${HOST_ROLES.join(", ")}.`);
  if (!HOST_PLANS.includes(plan))
    throw new TypeError(`Choose a plan: ${HOST_PLANS.join(", ")}.`);
  if (currency !== undefined && !/^[A-Z]{3}$/.test(currency))
    throw new TypeError("Use a three-letter currency code such as EUR.");
  if (timeZone !== undefined) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone });
    } catch {
      throw new TypeError("Use an IANA time zone such as Europe/Belgrade.");
    }
  }
}

/**
 * The engine shared by Add-on Studio and the headless host: one simulated Clockify workspace
 * from the testkit emulator and one add-on instance, both served from `origin`.
 */
export async function openHostSession({
  load = (name) => import(name),
  addon,
  manifest,
  origin,
  role = "owner",
  plan = "PRO",
  currency,
  timeZone,
  seed,
  scenarios,
  decisions = "model",
  operations = [],
  db,
  codec,
  observe,
  onError,
  jobOptions,
}) {
  checkSwitches({ role, plan, currency, timeZone });
  const [
    { emulateAddon },
    { canPerform },
    sdk,
    { formatRefusal, outsideReceiver, refusalLog, withErrorText },
  ] = await Promise.all([
    load("@apet97/clockify115-testkit/addon"),
    load("@apet97/clockify115-sdk/capabilities"),
    load("@apet97/clockify115-sdk"),
    load("@apet97/clockify-addon-sdk/testing"),
  ]);
  const twin = refusalLog();
  // Takes the request that the emulator makes for `signed`, and no request of another call that runs at the same time.
  const claim = new AsyncLocalStorage();
  let app;
  let emulator;
  let outside;
  async function close() {
    try {
      await app?.shutdown();
    } finally {
      await emulator?.close();
      await outside?.close();
    }
  }
  try {
    // Stands in for the outside services and gives each operator variable an example value, unless OUTSIDE_LOCAL_ORIGIN names a receiver of the developer.
    if (addon.definition?.outside || addon.definition?.variables)
      outside = await outsideReceiver(
        addon.definition.outside,
        addon.definition.variables,
      );
    emulator = emulateAddon({
      manifest: { ...manifest, baseUrl: origin },
      serviceOrigin: origin,
      role,
      plan,
      ...(currency && { currency }),
      ...(timeZone && { timeZone }),
      ...(seed && { seed }),
      ...(scenarios && { scenarios }),
      // As checkInvariants runs the twin, so the host accepts the calls the invariants accept.
      decisions,
      // The twin's clock stands still, so a limit of requests in one second would hold for the whole session.
      rateLimit: false,
      handler: (request) =>
        claim.getStore()?.(request) ?? app.fetchHandler(request),
    });
    // The add-on reads the twin's clock, as under checkInvariants. It also ticks, so a wait on it ends.
    const began = Date.now();
    app = await addon.instantiate({
      now: () => emulator.now() + (Date.now() - began),
      parentOrigin: origin,
      developer: true,
      localEmulatorOrigin: origin,
      publicOrigin: origin,
      publicKey: emulator.publicKeyPem,
      fetch: twin.watch(emulator.fetch),
      variables: { ...outside?.variables, ...process.env },
      db,
      codec,
      observe,
      onError: onError && withErrorText(onError),
      jobOptions,
    });
  } catch (error) {
    await close();
    throw error;
  }
  const caller = role.includes("+") ? { roles: role.split("+") } : { role };
  // The plan check runs first; the role answer comes from the measured role x setting
  // table (clockify-ts-sdk spec/model/roles.json), never from a hand-written role list.
  const capabilities = operations.map((operation) => {
    const { status, evidence, reason, requiredPlan } = canPerform(operation, {
      ...caller,
      plan,
      tokenType: "apiKey",
      settings: emulator.settings,
    });
    if (requiredPlan)
      return { operation, status, evidence, reason: `needs ${requiredPlan}` };
    const measured = sdk.checkRole(operation, role, emulator.settings);
    if (measured.decision === "deny") {
      const { status: http, code } = measured.denial ?? {};
      return {
        operation,
        status: "restricted",
        evidence: "observed",
        reason: `measured ${http}${code === undefined ? "" : ` code ${code}`}`,
        source: measured.source,
      };
    }
    if (measured.decision === "unknown")
      return {
        operation,
        status,
        evidence,
        reason: reason ?? "",
        warning: measured.warning,
      };
    return {
      operation,
      status: measured.decision === "allow" ? "supported" : status,
      evidence: "observed",
      // The record, a setting or a cause that no recording shows can decide it. The SDK does not say which.
      reason:
        measured.decision === "varies"
          ? "the role alone does not decide it"
          : "",
      source: measured.source,
    };
  });
  // The plan's Feature flags from the shared plan matrix (spec/model/plans.json in the SDK).
  const tier = sdk.normalizePlan?.(plan);
  const features = tier ? [...sdk.planFeatureFlags(tier)] : [];
  const zone = timeZone ?? "UTC";
  const identity = {
    workspaceId: emulator.workspaceId,
    // Clockify gives a reinstalled add-on a new ID.
    get addonId() {
      return emulator.addonId;
    },
  };
  // The add-on may use a path that also starts one of Clockify's services, such as /pto. Its page and the calls of that page go to the add-on.
  const routes = app.getRegisteredRequests();
  const own = ({ method }, pathname) =>
    routes.some(
      (route) => route.method === method && fits(route.path, pathname),
    );
  return {
    role,
    plan,
    currency: currency ?? "USD",
    timeZone: zone,
    features,
    capabilities,
    canPerform,
    emulator,
    app,
    outside,
    identity,
    /** The add-on's requests that the twin refused for want of a measured answer, one line each. */
    refusals: () => twin.refusals.map(formatRefusal),
    /** The signed URL Clockify would open for a component path. */
    async signed(path, options) {
      let url;
      const take = (request) => {
        url = request.url;
        return new Response(null, { status: 204 });
      };
      await claim.run(take, () =>
        emulator.sendComponent(path, { timezone: zone, ...options }),
      );
      if (!url) throw new Error(`The emulator did not open ${path}.`);
      return url;
    },
    /** Route a browser or HTTP request: the add-on's routes to the add-on, Clockify's services to the emulator, the rest to the add-on. */
    route(request) {
      const { pathname } = new URL(request.url);
      if (servicePath.test(pathname) && !own(request, pathname))
        return request.headers.get("x-addon-token")
          ? emulator.fetch(request)
          : Response.json(
              { message: "Send the add-on token in X-Addon-Token." },
              { status: 403 },
            );
      return app.fetchHandler(request);
    },
    close,
  };
}

const second = (ms) =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/**
 * What a workspace user does in Clockify to make it send each webhook event. Each recipe changes
 * the twin through its REST API as that user, so the twin delivers the signed webhook to every
 * subscribed add-on path exactly as for any other write, with the payload it builds from state.
 */
const triggers = {
  NEW_TIME_ENTRY: (api) => api.entry(),
  TIME_ENTRY_UPDATED: async (api) => {
    const entry = await api.entry();
    await api.call("PUT", `/time-entries/${entry.id}`, {
      ...api.interval(),
      description: "Updated by the local host",
      billable: false,
    });
  },
  TIME_ENTRY_DELETED: async (api) =>
    api.call("DELETE", `/time-entries/${(await api.entry()).id}`),
  NEW_TIMER_STARTED: async (api) => {
    await api.call("POST", "/time-entries", { start: second(api.now()) });
    await api.stopTimer();
  },
  TIMER_STOPPED: async (api) => {
    await api.call("POST", "/time-entries", { start: second(api.now()) });
    await api.stopTimer();
  },
  NEW_TAG: (api) => api.named("tags"),
  TAG_UPDATED: async (api) => {
    const tag = await api.named("tags");
    await api.call("PUT", `/tags/${tag.id}`, {
      name: api.name(),
      archived: false,
    });
  },
  TAG_DELETED: async (api) =>
    api.call("DELETE", `/tags/${(await api.named("tags")).id}`),
  NEW_CLIENT: (api) => api.named("clients"),
  CLIENT_UPDATED: async (api) => {
    const client = await api.named("clients");
    await api.call("PUT", `/clients/${client.id}`, { name: api.name() });
  },
  CLIENT_DELETED: async (api) => {
    const client = await api.named("clients");
    // Clockify deletes only an archived client.
    await api.call("PUT", `/clients/${client.id}`, {
      name: client.name,
      archived: true,
    });
    await api.call("DELETE", `/clients/${client.id}`);
  },
  NEW_PROJECT: (api) => api.named("projects", { isPublic: true }),
  PROJECT_UPDATED: async (api) => {
    const project = await api.named("projects", { isPublic: true });
    await api.call("PUT", `/projects/${project.id}`, {
      name: api.name(),
      isPublic: true,
    });
  },
  PROJECT_DELETED: async (api) => {
    const project = await api.named("projects", { isPublic: true });
    // Clockify deletes only an archived project.
    await api.call("PUT", `/projects/${project.id}`, {
      name: project.name,
      isPublic: true,
      archived: true,
    });
    await api.call("DELETE", `/projects/${project.id}`);
  },
  NEW_TASK: async (api) => api.task(),
  TASK_UPDATED: async (api) => {
    const { project, task } = await api.task();
    await api.call("PUT", `/projects/${project.id}/tasks/${task.id}`, {
      name: api.name(),
      status: "DONE",
    });
  },
  TASK_DELETED: async (api) => {
    const { project, task } = await api.task();
    // Clockify deletes only a done task.
    await api.call("PUT", `/projects/${project.id}/tasks/${task.id}`, {
      name: task.name,
      status: "DONE",
    });
    await api.call("DELETE", `/projects/${project.id}/tasks/${task.id}`);
  },
  ...ratesGroupsAndProfiles(),
  ...expensesAndSchedule(),
  ...invoicesAndApprovals(),
  ...timeOff(),
  ...workspaceUsers(),
  TIME_ENTRY_SPLIT: async (api) =>
    api.act("timeEntries.split", { timeEntryId: (await api.entry()).id }),
  TIME_ENTRY_RESTORED: async (api) => {
    const { id } = await api.entry();
    await api.call("DELETE", `/time-entries/${id}`);
    await api.act("timeEntries.restore", { timeEntryId: id });
  },
};

/** Operations whose plan and role gates decide whether Clockify lets the user make each event's change. */
const gates = {
  BILLABLE_RATE_UPDATED: ["projects.updateUserHourlyRate"],
  COST_RATE_UPDATED: ["projects.updateUserCostRate"],
  USER_GROUP_CREATED: ["userGroups.create"],
  USER_GROUP_UPDATED: ["userGroups.create", "userGroups.update"],
  USER_GROUP_DELETED: ["userGroups.create", "userGroups.delete"],
  USER_UPDATED: ["users.updateUserCustomFieldValue"],
  EXPENSE_CREATED: ["expenses.create"],
  EXPENSE_UPDATED: ["expenses.create", "expenses.update"],
  EXPENSE_DELETED: ["expenses.create", "expenses.delete"],
  EXPENSE_RESTORED: ["expenses.create", "expenses.delete"],
  ASSIGNMENT_CREATED: ["scheduling.createRecurring"],
  ASSIGNMENT_UPDATED: [
    "scheduling.createRecurring",
    "scheduling.updateRecurring",
  ],
  ASSIGNMENT_DELETED: [
    "scheduling.createRecurring",
    "scheduling.deleteRecurring",
  ],
  ASSIGNMENT_PUBLISHED: ["scheduling.createRecurring", "scheduling.publish"],
  NEW_INVOICE: ["invoices.create"],
  INVOICE_UPDATED: ["invoices.create", "invoices.update"],
  NEW_APPROVAL_REQUEST: ["approvals.submit"],
  APPROVAL_REQUEST_STATUS_UPDATED: [
    "approvals.submit",
    "approvals.updateStatus",
  ],
  TIME_OFF_REQUESTED: ["timeOff.submit"],
  TIME_OFF_REQUEST_UPDATED: ["timeOff.submit"],
  TIME_OFF_REQUEST_APPROVED: [
    "timeOff.submit",
    "timeOff.changeTimeOffRequestStatus",
  ],
  TIME_OFF_REQUEST_REJECTED: [
    "timeOff.submit",
    "timeOff.changeTimeOffRequestStatus",
  ],
  TIME_OFF_REQUEST_STARTED: [
    "timeOff.submit",
    "timeOff.changeTimeOffRequestStatus",
  ],
  TIME_OFF_REQUEST_WITHDRAWN: ["timeOff.submit", "timeOff.withdraw"],
  BALANCE_UPDATED: ["balances.update"],
  USERS_INVITED_TO_WORKSPACE: ["workspaces.addUser"],
  LIMITED_USERS_ADDED_TO_WORKSPACE: ["workspaces.addUser"],
  USER_JOINED_WORKSPACE: ["workspaces.addUser"],
  USER_ACTIVATED_ON_WORKSPACE: ["workspaces.updateUserStatus"],
  USER_DEACTIVATED_ON_WORKSPACE: ["workspaces.updateUserStatus"],
  USER_DELETED_FROM_WORKSPACE: ["workspaces.removeMember"],
  USER_EMAIL_CHANGED: ["workspaces.updateUserStatus"],
};
/** Changes only an administrator makes: managing members, and approving time or time off. */
const administered = new Set([
  "APPROVAL_REQUEST_STATUS_UPDATED",
  "TIME_OFF_REQUEST_APPROVED",
  "TIME_OFF_REQUEST_REJECTED",
  "TIME_OFF_REQUEST_STARTED",
  "BALANCE_UPDATED",
  "USERS_INVITED_TO_WORKSPACE",
  "LIMITED_USERS_ADDED_TO_WORKSPACE",
  "USER_JOINED_WORKSPACE",
  "USER_ACTIVATED_ON_WORKSPACE",
  "USER_DEACTIVATED_ON_WORKSPACE",
  "USER_DELETED_FROM_WORKSPACE",
  "USER_EMAIL_CHANGED",
]);

function ratesGroupsAndProfiles() {
  const rate = (kind) => async (api) => {
    const project = await api.named("projects", { isPublic: true });
    await api.call(
      "PUT",
      `/projects/${project.id}/users/${api.userId}/${kind}`,
      { amount: 7500 },
    );
  };
  const group = () => async (api) => api.named("user-groups");
  return {
    BILLABLE_RATE_UPDATED: rate("hourly-rate"),
    COST_RATE_UPDATED: rate("cost-rate"),
    USER_GROUP_CREATED: group(),
    USER_GROUP_UPDATED: async (api) => {
      const { id } = await api.named("user-groups");
      await api.call("PUT", `/user-groups/${id}`, { name: api.name() });
    },
    USER_GROUP_DELETED: async (api) =>
      api.call("DELETE", `/user-groups/${(await api.named("user-groups")).id}`),
    USER_UPDATED: async (api) => {
      const field = await api.call("POST", "/custom-fields", {
        name: api.name(),
        type: "TXT",
        entityType: "USER",
        status: "VISIBLE",
        required: false,
        onlyAdminCanEdit: false,
      });
      await api.call(
        "PUT",
        `/users/${api.otherUserId}/custom-field/${field.id}/value`,
        { value: "Set by the local host" },
      );
    },
  };
}

function expensesAndSchedule() {
  const expense = async (api) => api.expense("POST", "/expenses");
  const assignment = async (api) => {
    const project = await api.named("projects", { isPublic: true });
    const [row] = await api.call("POST", "/scheduling/assignments/recurring", {
      ...api.future,
      note: project.name,
      userId: api.userId,
      projectId: project.id,
      recurringAssignment: { repeat: false, weeks: 1 },
      hoursPerDay: 1,
    });
    return row;
  };
  return {
    EXPENSE_CREATED: expense,
    EXPENSE_UPDATED: async (api) => {
      const { id } = await expense(api);
      await api.expense("PUT", `/expenses/${id}`);
    },
    EXPENSE_DELETED: async (api) =>
      api.call("DELETE", `/expenses/${(await expense(api)).id}`),
    EXPENSE_RESTORED: async (api) => {
      const { id } = await expense(api);
      await api.call("DELETE", `/expenses/${id}`);
      await api.act("expenses.restore", { expenseId: id });
    },
    ASSIGNMENT_CREATED: assignment,
    ASSIGNMENT_UPDATED: async (api) => {
      const { id } = await assignment(api);
      await api.call("PATCH", `/scheduling/assignments/recurring/${id}`, {
        ...api.future,
        seriesUpdateOption: "THIS_ONE",
        hoursPerDay: 2,
      });
    },
    ASSIGNMENT_DELETED: async (api) => {
      const { id } = await assignment(api);
      await api.call(
        "DELETE",
        `/scheduling/assignments/recurring/${id}?seriesUpdateOption=THIS_ONE`,
      );
    },
    ASSIGNMENT_PUBLISHED: async (api) => {
      await assignment(api);
      await api.call("PUT", "/scheduling/assignments/publish", {
        start: api.future.start,
        end: api.future.end,
      });
    },
  };
}

function invoicesAndApprovals() {
  const invoice = async (api) => {
    const client = await api.named("clients");
    const body = {
      clientId: client.id,
      currency: api.currency,
      number: api.name().slice(-8),
      issuedDate: second(api.now()),
      dueDate: second(api.now() + 7 * 86_400_000),
    };
    return { body, invoice: await api.call("POST", "/invoices", body) };
  };
  // Clockify refuses a week without time. The add-on can read the request, because its time is on a project as in each recorded one.
  const submit = async (api) => {
    const start = api.freeWeek();
    await api.entry({
      start,
      end: second(Date.parse(start) + 3_600_000),
      projectId: api.ownProject()?.id,
    });
    return api.act("approvals.submit", { start });
  };
  return {
    NEW_INVOICE: invoice,
    INVOICE_UPDATED: async (api) => {
      const { body, invoice: created } = await invoice(api);
      await api.call("PUT", `/invoices/${created.id}`, {
        ...body,
        note: "Updated by the local host",
      });
    },
    NEW_APPROVAL_REQUEST: submit,
    APPROVAL_REQUEST_STATUS_UPDATED: async (api) => {
      const { record } = await submit(api);
      await api.act("approvals.updateStatus", {
        approvalRequestId: record.id,
        state: "APPROVED",
      });
    },
  };
}

function timeOff() {
  const request = async (api) => {
    // Only an administrator creates a policy; anyone else requests under one that covers everyone.
    const policy = await api
      .call("POST", "/time-off/policies", {
        name: api.name(),
        approve: { requiresApproval: true },
        everyoneIncludingNew: true,
      })
      .catch((error) => {
        const shared = api.policy();
        if (error instanceof TriggerRefused && shared) return shared;
        throw error;
      });
    const day = api.freeDay();
    const created = await api.call(
      "POST",
      `/time-off/policies/${policy.id}/requests`,
      {
        note: "Requested by the local host",
        timeOffPeriod: { period: { start: day, end: day, days: 1 } },
      },
    );
    return { policy, request: created };
  };
  const decide = (status) => async (api) => {
    const { request: created } = await request(api);
    await api.act("timeOff.changeTimeOffRequestStatus", {
      requestId: created.id,
      status,
    });
    return created;
  };
  return {
    TIME_OFF_REQUESTED: request,
    TIME_OFF_REQUEST_UPDATED: async (api) => {
      const { request: created } = await request(api);
      await api.act("timeOff.update", {
        requestId: created.id,
        note: "Updated by the local host",
      });
    },
    TIME_OFF_REQUEST_APPROVED: decide("APPROVED"),
    TIME_OFF_REQUEST_REJECTED: decide("REJECTED"),
    TIME_OFF_REQUEST_STARTED: async (api) => {
      const { id } = await decide("APPROVED")(api);
      await api.act("timeOff.start", { requestId: id });
    },
    TIME_OFF_REQUEST_WITHDRAWN: async (api) => {
      const { policy, request: created } = await request(api);
      await api.call(
        "DELETE",
        `/time-off/policies/${policy.id}/requests/${created.id}`,
      );
    },
    BALANCE_UPDATED: async (api) => {
      const { policy } = await request(api);
      await api.call("PATCH", `/time-off/balance/policy/${policy.id}`, {
        userIds: [api.userId],
        value: 2,
        note: "Updated by the local host",
      });
    },
  };
}

function workspaceUsers() {
  const invite = async (api) => {
    const {
      record: [user],
    } = await api.act("workspaces.addUser", {
      emails: [`${crypto.randomUUID().slice(0, 8)}@example.invalid`],
    });
    return user;
  };
  const member = async (api) => {
    const user = await invite(api);
    await api.act("workspaces.joinUser", { userId: user.id });
    return user;
  };
  const status = (value) => async (api) => {
    const { id } = await member(api);
    if (value === "ACTIVE")
      await api.act("workspaces.updateUserStatus", {
        userId: id,
        status: "INACTIVE",
      });
    await api.act("workspaces.updateUserStatus", { userId: id, status: value });
  };
  return {
    USERS_INVITED_TO_WORKSPACE: invite,
    LIMITED_USERS_ADDED_TO_WORKSPACE: (api) =>
      api.act("workspaces.addLimitedUsers", { names: [api.name()] }),
    USER_JOINED_WORKSPACE: member,
    USER_ACTIVATED_ON_WORKSPACE: status("ACTIVE"),
    USER_DEACTIVATED_ON_WORKSPACE: status("INACTIVE"),
    USER_DELETED_FROM_WORKSPACE: async (api) =>
      api.act("workspaces.removeMember", { userId: (await member(api)).id }),
    USER_EMAIL_CHANGED: async (api) =>
      api.act("workspaces.changeUserEmail", {
        userId: (await member(api)).id,
        email: `${crypto.randomUUID().slice(0, 8)}@example.invalid`,
      }),
  };
}

/** The webhook events the host can make the twin send by changing its state. */
export const HOST_TRIGGERS = Object.freeze(Object.keys(triggers));

/** Why Clockify would not let this role on this plan make the event's change, if it would not. */
function gateReason(event, canPerform, { role, plan, settings }) {
  if (administered.has(event) && !["owner", "admin"].includes(role))
    return `Only an owner or admin makes the change behind ${event}; switch the role to owner or admin.`;
  const caller = role.includes("+") ? { roles: role.split("+") } : { role };
  for (const operation of gates[event] ?? []) {
    const { status, requiredPlan, reason } = canPerform(operation, {
      ...caller,
      plan,
      tokenType: "apiKey",
      settings,
    });
    if (status !== "restricted") continue;
    return requiredPlan
      ? `${event} needs the ${requiredPlan} plan or higher (${operation}); this workspace is on ${plan}.`
      : `The ${role} role cannot make the change behind ${event} (${operation}${reason ? `: ${reason}` : ""}).`;
  }
}

class TriggerRefused extends Error {}

function twinUser(emulator, currency) {
  const prefix = `/workspaces/${emulator.workspaceId}`;
  const api = {
    now: () => emulator.now(),
    userId: emulator.userId,
    otherUserId: emulator.state.users.find(
      (user) => user.id !== emulator.userId && user.status === "ACTIVE",
    )?.id,
    currency,
    policy: () =>
      emulator.state.policies.find(
        (row) => row.everyoneIncludingNew && !row.archived,
      ),
    /**
     * The last day, today included, that is no weekend and for which the user has no time-off request. Clockify
     * refuses a weekend, and no recording shows a second request for the same day. An approved request for a day
     * ahead would move the clock when it starts.
     */
    freeDay() {
      const taken = emulator.state.timeOffRequests
        .filter(({ userId }) => userId === emulator.userId)
        .map(({ timeOffPeriod: { period } }) => period);
      for (let at = emulator.now(); ; at -= 86_400_000) {
        const day = new Date(at).toISOString().slice(0, 10);
        if (
          ![0, 6].includes(new Date(at).getUTCDay()) &&
          !taken.some(
            ({ start, end }) =>
              start.slice(0, 10) <= day && day <= end.slice(0, 10),
          )
        )
          return day;
      }
    },
    /** This moment in the last week before the present one for which the user has no approval request. */
    freeWeek() {
      const taken = emulator.state.approvals
        .filter(({ owner }) => owner.userId === emulator.userId)
        .map(({ dateRange }) => dateRange);
      for (let at = emulator.now() - 7 * 86_400_000; ; at -= 7 * 86_400_000)
        if (
          !taken.some(
            ({ start, end }) =>
              Date.parse(start) <= at && at <= Date.parse(end),
          )
        )
          return second(at);
    },
    // Assignments are planned ahead of the twin's clock.
    future: { start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z" },
    /** Make a change as the user does in Clockify's app, which the REST API does not offer. */
    async act(change, input) {
      try {
        return await emulator.act(change, input);
      } catch (error) {
        if (error instanceof TypeError)
          throw new TriggerRefused(
            `The twin refused ${change}: ${error.message}`,
          );
        throw error;
      }
    },
    /** Send an expense as the multipart form Clockify's expense API takes. */
    async expense(method, path) {
      const body = new FormData();
      const category = emulator.state.expenseCategories[0];
      if (!category)
        throw new TriggerRefused("The twin has no expense category to use.");
      const fields = {
        amount: 1,
        billable: false,
        userId: emulator.userId,
        categoryId: category.id,
        date: second(emulator.now()),
        // Clockify's expense edit changes the notes it names in changeFields.
        notes: `${method === "PUT" ? "Updated" : "Created"} by the local host`,
      };
      for (const [key, value] of Object.entries(fields))
        body.append(key, String(value));
      if (method === "PUT") body.append("changeFields", "NOTES");
      return api.raw(method, path, { body });
    },
    name: () => `Local host ${crypto.randomUUID().slice(0, 8)}`,
    interval() {
      const now = emulator.now();
      return { start: second(now - 7_200_000), end: second(now - 3_600_000) };
    },
    /** Call the twin's REST API as the workspace user, not as the add-on. */
    call(method, path, body) {
      return api.raw(
        method,
        path,
        body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            },
      );
    },
    async raw(method, path, init) {
      const response = await emulator.fetch(prefix + path, { method, ...init });
      const result = await readBody(response);
      if (!response.ok)
        throw new TriggerRefused(
          `The twin answered ${method} ${path} with ${response.status}${
            result?.message
              ? `: ${String(result.message).replace(/\.$/, "")}`
              : ""
          }.`,
        );
      return result;
    },
    /** A project that the user is a member of. */
    ownProject: () =>
      emulator.state.projects.find(({ memberships }) =>
        memberships?.some(({ userId }) => userId === emulator.userId),
      ),
    entry: (fields = api.interval()) =>
      api.call("POST", "/time-entries", {
        ...fields,
        description: "Created by the local host",
      }),
    stopTimer: () =>
      api.call("PATCH", `/user/${emulator.userId}/time-entries`, {
        end: second(emulator.now() + 60_000),
      }),
    named: (table, extra = {}) =>
      api.call("POST", `/${table}`, { name: api.name(), ...extra }),
    async task() {
      const project = await api.named("projects", { isPublic: true });
      const task = await api.call("POST", `/projects/${project.id}/tasks`, {
        name: api.name(),
      });
      return { project, task };
    },
  };
  return api;
}

export function toRequest(incoming, origin) {
  const { method } = incoming;
  return new Request(origin + incoming.url, {
    method,
    headers: Object.entries(incoming.headersDistinct).flatMap(
      ([name, values]) => values.map((value) => [name, value]),
    ),
    ...(method !== "GET" &&
      method !== "HEAD" && {
        // An add-on that refuses a body stops reading it. That must not close the connection.
        body: ReadableStream.from(
          incoming.iterator({ destroyOnReturn: false }),
        ),
        duplex: "half",
      }),
  });
}

/** How long a request may go on sending after the add-on has answered it. */
const refusedBodyMs = 30_000;

/**
 * Send the answer when the request has arrived completely. A browser reads the answer after it has sent its whole
 * body. A connection that closes earlier is reset, and the page never sees why the add-on refused the request.
 */
export async function respond(outgoing, response) {
  await finished(outgoing.req.resume(), {
    signal: AbortSignal.timeout(refusedBodyMs),
  }).catch(() => undefined);
  // Names and values in turn: an object would hold only the last cookie.
  outgoing.writeHead(response.status, [...response.headers].flat());
  if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing);
  else outgoing.end();
}

/** Allow only loopback destinations through the global fetch until the returned function restores it. */
function blockNetwork(blocked) {
  const original = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    let url;
    try {
      url = new URL(input instanceof Request ? input.url : String(input));
    } catch {
      return original(input, init);
    }
    if (loopbackHost.test(url.hostname)) return original(input, init);
    blocked.push(url.origin);
    return Promise.reject(
      new TypeError(
        `The local Clockify host blocks network access to ${url.origin}.`,
      ),
    );
  };
  return () => {
    globalThis.fetch = original;
  };
}

async function readBody(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return text;
  }
}

/**
 * Run an add-on inside a simulated Clockify with fetch kept on loopback: install it, open and use
 * its pages, send webhooks and jobs, take screenshots in headless Chrome and uninstall it.
 * Switch role, plan, currency or time zone with `switch`, which starts a fresh workspace.
 */
export async function startLocalHost(options) {
  const {
    addon,
    load,
    port = 0,
    network = "blocked",
    chrome,
    db,
    operations,
    seed,
    scenarios,
    jobOptions,
  } = options;
  if (
    !addon ||
    typeof addon.instantiate !== "function" ||
    typeof addon.compile !== "function"
  )
    throw new TypeError("Pass the add-on that defineAddon returned.");
  let switches = {
    role: options.role ?? "owner",
    plan: options.plan ?? "PRO",
    currency: options.currency,
    timeZone: options.timeZone,
  };
  checkSwitches(switches);
  // One key for the whole host, so that the add-on still reads its secrets after `switch`.
  const codec =
    options.codec ?? (await memoryCodec(load ?? ((name) => import(name))));
  const events = [];
  const errors = [];
  const blocked = [];
  const restore =
    network === "blocked" ? blockNetwork(blocked) : () => undefined;
  let session;
  const server = createServer((incoming, outgoing) =>
    Promise.resolve()
      .then(() =>
        session
          ? session.route(toRequest(incoming, origin))
          : new Response("The add-on is not running.", { status: 503 }),
      )
      .catch(() => new Response("Internal Server Error", { status: 500 }))
      .then((response) => respond(outgoing, response))
      .catch(() => outgoing.destroy()),
  );
  let origin;
  let browser;
  let manifest;
  async function open() {
    session = await openHostSession({
      load,
      addon,
      manifest,
      origin,
      ...switches,
      seed,
      scenarios,
      operations,
      db,
      codec,
      jobOptions,
      observe: (event) => events.push(event),
      onError: (error, { source }, message) =>
        errors.push({ source, message, error }),
    });
  }
  try {
    await new Promise((done, fail) =>
      server.once("error", fail).listen(port, "127.0.0.1", done),
    );
    origin = `http://127.0.0.1:${server.address().port}`;
    ({ manifest } = await addon.compile({ publicOrigin: origin }));
    await open();
  } catch (error) {
    server.close();
    restore();
    throw error;
  }
  const secrets = () => [session?.emulator.authToken];
  const { jobs, projections } = addon.definition;
  const hasJobs = Object.keys({ ...jobs, ...projections }).length > 0;
  const host = {
    origin,
    manifest,
    /** Structured events from the add-on: requests, Clockify calls, webhooks, lifecycle, cleanup. */
    events,
    /** Errors the add-on reported: `message` is the text of the error and of its causes, `error` the redacted copy of a log. */
    errors,
    /** Origins that something in this process tried to reach and the host refused. */
    blocked,
    get session() {
      return session;
    },
    get identity() {
      return session.identity;
    },
    get emulator() {
      return session.emulator;
    },
    get app() {
      return session.app;
    },
    /** Stands in for the outside services that the add-on declares. */
    get outside() {
      return session.outside;
    },
    async install() {
      const response = await session.emulator.sendLifecycle("INSTALLED");
      return { status: response.status };
    },
    async setStatus(status) {
      const response = await session.emulator.sendLifecycle("STATUS_CHANGED", {
        status,
      });
      return { status: response.status };
    },
    async updateSettings(settings) {
      const response = await session.emulator.sendLifecycle(
        "SETTINGS_UPDATED",
        { settings },
      );
      return { status: response.status };
    },
    /** Uninstall, then count by table the rows of any table that still hold the workspace's ID. A clean uninstall leaves none. */
    async uninstall() {
      const response = await session.emulator.sendLifecycle("DELETED");
      return {
        status: response.status,
        residual: await session.app.residualData(session.identity),
      };
    },
    /** The signed URL that Clockify would frame for a component path. */
    url(path, options) {
      return session.signed(path, options);
    },
    /** Open a component as Clockify would and return its HTML. */
    async page(path, options) {
      const response = await session.emulator.sendComponent(path, {
        timezone: session.timeZone,
        ...options,
      });
      return { status: response.status, html: await response.text() };
    },
    /** Call a view or action as a component's script does, with a fresh viewer token. */
    async call(path, { method = "POST", body, ...options } = {}) {
      const response = await session.emulator.sendFromComponent(path, {
        method,
        ...(method === "POST" && { body }),
        timezone: session.timeZone,
        ...options,
      });
      return { status: response.status, body: await readBody(response) };
    },
    /** Wait until no job of the add-on runs. It gives false when one still does after 15 seconds. */
    async settled() {
      return !db || !hasJobs || jobsEnded(db);
    },
    /**
     * Make the twin send a webhook event as Clockify would: change its state as the workspace user,
     * wait for the jobs that this started, then report each signed delivery to the add-on that the change caused. `status` is
     * `delivered` when every delivery answered 2xx and the add-on reported no error, `failed`
     * otherwise, `not-triggered` when the change is not possible for this role and plan, and
     * `not-covered` when the host has no change that sends the event.
     */
    async trigger(event) {
      const declared = (manifest.webhooks ?? []).filter(
        (hook) => hook.event === event,
      );
      if (!declared.length)
        throw new TypeError(`The manifest declares no ${event} webhook.`);
      const paths = declared.map((hook) => hook.path);
      const recipe = triggers[event];
      if (!recipe)
        return {
          event,
          paths,
          status: "not-covered",
          reason: `The local host cannot produce ${event} from twin state. Send a payload with webhook().`,
          deliveries: [],
        };
      const { emulator } = session;
      const gate = gateReason(event, session.canPerform, {
        ...switches,
        settings: emulator.settings,
      });
      if (gate)
        return {
          event,
          paths,
          status: "not-triggered",
          reason: gate,
          deliveries: [],
        };
      // An error of a job that something else started says nothing about this event.
      await host.settled();
      const seen = new Set(emulator.events.map(({ id }) => id));
      const errorCount = errors.length;
      try {
        await recipe(twinUser(emulator, session.currency));
      } catch (error) {
        if (!(error instanceof TriggerRefused)) throw error;
        return {
          event,
          paths,
          status: "not-triggered",
          reason: error.message,
          deliveries: [],
        };
      }
      await host.settled();
      const deliveries = emulator.events
        .filter(({ id }) => !seen.has(id))
        .map(({ eventType, attempts, status }) => ({
          event: eventType,
          status: attempts[0]?.statusCode ?? 0,
          ...(status !== "SUCCEEDED" && { delivery: status }),
        }));
      const own = deliveries.filter((row) => row.event === event);
      const failed =
        errors.length > errorCount ||
        deliveries.some(({ status }) => status < 200 || status >= 300);
      return {
        event,
        paths,
        status: failed ? "failed" : own.length ? "delivered" : "not-triggered",
        ...(!failed &&
          !own.length && {
            reason:
              "The twin changed state but sent no delivery for this event.",
          }),
        deliveries,
      };
    },
    async webhook(event, payload, options) {
      const response = await session.emulator.sendWebhook(
        event,
        { ...payload, workspaceId: session.identity.workspaceId },
        options,
      );
      return { status: response.status, body: await readBody(response) };
    },
    runSchedules(options) {
      return session.app.runSchedules(options);
    },
    /**
     * Open a component in headless Chrome, optionally act on it, and capture a PNG.
     * `act` receives the page: click, fill, text, evaluate and waitFor.
     */
    async screenshot(path, { file, width, height, theme, act, waitFor } = {}) {
      // The promise, not its result: screenshots that start together share one Chrome.
      browser ??= launchBrowser({ executable: chrome }).catch((error) => {
        browser = undefined;
        throw error;
      });
      const page = await (await browser).newPage({ width, height });
      try {
        await page.goto(
          await session.signed(path, theme ? { theme } : undefined),
        );
        if (waitFor) await page.waitFor(waitFor);
        const acted = act ? await act(page) : undefined;
        const png = await page.screenshot();
        if (file) await writeFile(file, png);
        const outside = page.requests.filter(
          ({ url }) =>
            !url.startsWith(origin + "/") && !/^(?:data|blob|about):/.test(url),
        );
        return {
          png,
          file,
          text: await page.text(),
          acted,
          requests: page.requests.map(({ method, url }) => ({
            method,
            url: hideSecrets(url.split("?")[0], secrets()),
          })),
          outside: outside.map(({ url }) => new URL(url).origin),
        };
      } finally {
        await page.close();
      }
    },
    /** A summary for agents: switches, installation status, Clockify traffic, metrics and blocked attempts. No secrets. */
    async state() {
      const { app, emulator, identity } = session;
      const installation = await app.stores.installations.getStatus(
        identity.workspaceId,
        identity.addonId,
      );
      return {
        origin,
        ...switches,
        identity,
        installation: installation ?? "not installed",
        features: session.features,
        capabilities: session.capabilities,
        requests: emulator.requests.map(({ method, path, status, action }) => ({
          method,
          path: hideSecrets(String(path).split("?")[0], secrets()),
          status,
          action,
        })),
        refusals: session.refusals(),
        metrics: app.metrics(),
        blocked: [...blocked],
        errors: errors.map(({ source, message }) => ({
          source,
          message: hideSecrets(message, secrets()),
        })),
      };
    },
    /** Start a fresh workspace and add-on instance with other switches. */
    async switch(changes) {
      const next = { ...switches, ...changes };
      checkSwitches(next);
      const previous = session;
      session = undefined;
      await previous?.close();
      switches = next;
      await open();
      return switches;
    },
    async close() {
      try {
        await (await browser?.catch(() => undefined))?.close();
        await session?.close();
      } finally {
        session = undefined;
        server.closeAllConnections();
        await new Promise((done) => server.close(() => done()));
        restore();
      }
    },
  };
  return host;
}

const sandboxExec = "/usr/bin/sandbox-exec";
/** Deny every outbound connection except loopback and local sockets, for the host and Chrome. */
const offlineProfile =
  '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))';
const bootstrap =
  "const [entry, input] = process.argv.slice(1); import(entry).then(({ main }) => main((name) => import(name), input)).catch((error) => { console.error(error); process.exitCode = 1; });";

/**
 * Run a spec project's add-on in the local host in a child process: install it, open and
 * screenshot each page, make the twin send each declared webhook event (or only `triggers`),
 * uninstall it and check that no data or network access remains.
 */
export async function runLocalHost({
  directory = ".",
  screenshots,
  offline = false,
  triggers,
  ...switches
} = {}) {
  const cwd = resolve(directory);
  const entry = new URL("./host-run.mjs", import.meta.url).href;
  const input = JSON.stringify({
    ...switches,
    ...(triggers?.length && { triggers }),
    ...(screenshots && { screenshots: resolve(screenshots) }),
  });
  const args = ["--import", "tsx", "-e", bootstrap, entry, input];
  const sandboxed =
    offline && process.platform === "darwin" && existsSync(sandboxExec);
  if (offline && !sandboxed)
    throw new Error(
      "OS-level offline mode needs macOS sandbox-exec. Without --offline the host still refuses non-loopback fetches and Chrome network access.",
    );
  return new Promise((done, fail) => {
    const child = spawn(
      sandboxed ? sandboxExec : process.execPath,
      sandboxed ? ["-p", offlineProfile, process.execPath, ...args] : args,
      {
        cwd,
        env: {
          ...process.env,
          NO_COLOR: "1",
          ...(sandboxed && { CLOCKIFY_HOST_CHROME_NO_SANDBOX: "1" }),
        },
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      },
    );
    let stderr = "";
    let report;
    child.stderr.on(
      "data",
      (chunk) => (stderr = (stderr + chunk).slice(-8000)),
    );
    child.on("message", (message) => {
      if (message?.type === "report") report = message.report;
    });
    child.on("error", fail);
    child.once("exit", (code) => {
      if (report)
        done({ ...report, isolation: sandboxed ? "os-sandbox" : "process" });
      else
        fail(
          new Error(
            `The local host stopped (${code}).${
              sandboxed && /sandbox_apply/.test(stderr)
                ? " sandbox-exec could not apply the offline profile, which happens when this already runs inside a sandbox. Run without the OS-level sandbox (--no-offline, or offline: false); the host still refuses non-loopback fetches."
                : ""
            }\n${hideSecrets(stderr)}`,
          ),
        );
    });
  });
}
