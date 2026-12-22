import { givesReason, refuse } from "./schema.mjs";

/**
 * The events that tell the whole story of a record: it appears, changes, goes and comes back. They follow the
 * request-to-event table of the Clockify emulator and the recorded deliveries of the Clockify SDK. A record is
 * here only when they show that its events complete each other. NEW_TIMER_STARTED is not here: the finished
 * entry of a timer arrives with TIMER_STOPPED.
 */
const stories = {
  "time entry": [
    "NEW_TIME_ENTRY",
    "TIMER_STOPPED",
    "TIME_ENTRY_UPDATED",
    "TIME_ENTRY_DELETED",
  ],
  expense: [
    "EXPENSE_CREATED",
    "EXPENSE_UPDATED",
    "EXPENSE_DELETED",
    "EXPENSE_RESTORED",
  ],
  project: ["NEW_PROJECT", "PROJECT_UPDATED", "PROJECT_DELETED"],
  task: ["NEW_TASK", "TASK_UPDATED", "TASK_DELETED"],
  client: ["NEW_CLIENT", "CLIENT_UPDATED", "CLIENT_DELETED"],
  tag: ["NEW_TAG", "TAG_UPDATED", "TAG_DELETED"],
  "user group": [
    "USER_GROUP_CREATED",
    "USER_GROUP_UPDATED",
    "USER_GROUP_DELETED",
  ],
  assignment: [
    "ASSIGNMENT_CREATED",
    "ASSIGNMENT_UPDATED",
    "ASSIGNMENT_PUBLISHED",
    "ASSIGNMENT_DELETED",
  ],
  "time-off request": [
    "TIME_OFF_REQUESTED",
    "TIME_OFF_REQUEST_UPDATED",
    "TIME_OFF_REQUEST_APPROVED",
    "TIME_OFF_REQUEST_REJECTED",
    "TIME_OFF_REQUEST_WITHDRAWN",
  ],
  "approval request": ["APPROVAL_REQUEST_STATUS_UPDATED"],
  "user's status": [
    "USER_ACTIVATED_ON_WORKSPACE",
    "USER_DEACTIVATED_ON_WORKSPACE",
  ],
};

/**
 * Events that the story of their record does not need. Recorded on Clockify's page: a split also sends
 * TIME_ENTRY_UPDATED for the first part and NEW_TIME_ENTRY for the second, and an undone deletion also sends
 * NEW_TIME_ENTRY with the old ID. A new approval request is always pending in the recordings, and the other event
 * brings each later state, so an add-on that keeps the approved ones misses nothing without NEW_APPROVAL_REQUEST.
 */
const beside = {
  TIME_ENTRY_SPLIT: "time entry",
  TIME_ENTRY_RESTORED: "time entry",
  NEW_APPROVAL_REQUEST: "approval request",
};

/** The event that completes each one, also for an add-on that keeps nothing. Without it the add-on misses the fact below. */
const completedBy = {
  NEW_TIME_ENTRY: "TIMER_STOPPED",
  TIMER_STOPPED: "TIME_ENTRY_UPDATED",
  TIME_ENTRY_UPDATED: "TIMER_STOPPED",
  TIME_ENTRY_SPLIT: "NEW_TIME_ENTRY",
  EXPENSE_DELETED: "EXPENSE_RESTORED",
};

/** What the add-on misses without the event. */
const facts = {
  NEW_TIME_ENTRY:
    "NEW_TIME_ENTRY names each entry that a person adds, the second part of a split entry, which TIME_ENTRY_SPLIT does not name, and an entry whose deletion a person undid.",
  TIMER_STOPPED:
    "Clockify reports a stopped timer only with TIMER_STOPPED, not with NEW_TIME_ENTRY or TIME_ENTRY_UPDATED.",
  TIME_ENTRY_UPDATED:
    "TIME_ENTRY_UPDATED reports each edit. It alone reports the end of the first part when a person splits a running timer: TIMER_STOPPED does not come then.",
  TIME_ENTRY_RESTORED:
    "A person can undo a deletion. TIME_ENTRY_RESTORED tells that the entry is back. NEW_TIME_ENTRY does too, but it also names each new entry.",
  EXPENSE_RESTORED:
    "A person can undo a deletion. Only EXPENSE_RESTORED tells that the expense is back.",
  APPROVAL_REQUEST_STATUS_UPDATED:
    "Only APPROVAL_REQUEST_STATUS_UPDATED tells that a person approved, rejected or withdrew a submitted timesheet.",
  TIME_OFF_REQUESTED:
    "A policy without approval approves a request at the moment that a person makes it, so read the status of each new request.",
  TIME_OFF_REQUEST_WITHDRAWN:
    "Clockify deletes a request that a person withdraws. No later read names it, only TIME_OFF_REQUEST_WITHDRAWN does.",
};

/**
 * The events that one record cannot send twice with the same body and another state between: it appears or ends
 * once, or the body has the time of the decision. Every other event can, so `once` would drop a real change.
 * TIMER_STOPPED can too: a recorded update without an end makes a stopped entry run again. So can NEW_TIME_ENTRY:
 * Clockify sends it again, with the old ID, when a person undoes a deletion.
 */
const happensOnce = new Set([
  "NEW_TIMER_STARTED",
  "NEW_PROJECT",
  "NEW_TASK",
  "NEW_CLIENT",
  "NEW_TAG",
  "NEW_INVOICE",
  "EXPENSE_CREATED",
  "ASSIGNMENT_CREATED",
  "USER_GROUP_CREATED",
  // No event brings these records back.
  "PROJECT_DELETED",
  "TASK_DELETED",
  "CLIENT_DELETED",
  "TAG_DELETED",
  "ASSIGNMENT_DELETED",
  "USER_GROUP_DELETED",
  // The recorded bodies have status.updatedAt, createdAt or status.changedAt.
  "NEW_APPROVAL_REQUEST",
  "APPROVAL_REQUEST_STATUS_UPDATED",
  "TIME_OFF_REQUESTED",
  "TIME_OFF_REQUEST_APPROVED",
  "TIME_OFF_REQUEST_REJECTED",
  "TIME_OFF_REQUEST_WITHDRAWN",
]);

/** The manifest schemas that lack some of these events, such as TIME_ENTRY_RESTORED and TIME_ENTRY_SPLIT. */
const olderSchemas = ["1.2", "1.3", "1.4"];

/**
 * A creation alone can be all that an add-on needs: it does something for each new project. It is never enough for an
 * add-on with tables when the record is an amount to add up (a time entry, an expense) or waits for a decision.
 */
const reactsOnly = (event) =>
  /^NEW_|_CREATED$/.test(event) &&
  !["NEW_TIME_ENTRY", "EXPENSE_CREATED", "NEW_APPROVAL_REQUEST"].includes(
    event,
  );

const eventsOf = (hook) => [hook.events].flat();
const list = (items) => new Intl.ListFormat("en-GB").format(items);
const recordOf = (event) =>
  beside[event] ??
  Object.keys(stories).find((record) => stories[record].includes(event));

/** The events of a hook that can come back with the same body, for which mode once is wrong. */
export const returningEvents = (hook) =>
  eventsOf(hook).filter((event) => !happensOnce.has(event));

/**
 * The events that complete those of the hooks, each with the hook and the record that need it. An event that is asked
 * for can need another one in turn, unless the add-on leaves it out on purpose. The SDK receives the events in `kept`.
 */
function completing(hooks, keeps, left, kept) {
  const needed = new Map();
  const followed = hooks.flatMap(([id, hook]) =>
    eventsOf(hook).map((event) => ({ event, id })),
  );
  const has = (event) =>
    kept.includes(event) || followed.some((row) => row.event === event);
  const need = (event, id, record) => {
    if (has(event) || needed.has(event)) return;
    needed.set(event, { id, record });
    if (!left.has(event)) followed.push({ event, id });
  };
  // The list grows while the loop runs.
  for (const { event, id } of followed) {
    const record = recordOf(event);
    if (keeps && record && !reactsOnly(event))
      for (const name of stories[record]) need(name, id, record);
    if (completedBy[event]) need(completedBy[event], id, record);
  }
  // Either event tells that the entry is back. The one that is asked for reports nothing else.
  const deletion = followed.find(({ event }) => event === "TIME_ENTRY_DELETED");
  if (deletion && !has("NEW_TIME_ENTRY"))
    need("TIME_ENTRY_RESTORED", deletion.id, "time entry");
  return needed;
}

/**
 * Refuse a spec whose webhooks miss an event that completes the ones they receive, or whose mode drops a change.
 * An add-on with tables of its own keeps what it learned about a record, so it needs every event of the record.
 */
export function checkWebhookEvents(spec) {
  const hooks = Object.entries(spec.webhooks ?? {});
  const received = new Set(hooks.flatMap(([, hook]) => eventsOf(hook)));
  const keeps = Boolean(spec.migrations?.length);
  const left = new Set(
    hooks.flatMap(([, hook]) => Object.keys(hook.without ?? {})),
  );
  // A projection receives the whole story of a time entry. The SDK refuses a webhook of the add-on on one of its events.
  const kept = spec.projections ? stories["time entry"] : [];
  const needed = completing(hooks, keeps, left, kept);
  const wanted = new Set([
    ...needed.keys(),
    ...completing(hooks, keeps, new Set(), kept).keys(),
  ]);
  for (const [id, hook] of hooks)
    for (const [event, reason] of Object.entries(hook.without ?? {})) {
      if (!givesReason(reason))
        refuse(
          "E_SPEC_SCHEMA",
          `$.webhooks.${id}.without.${event}`,
          "Write the reason: why the add-on does not need this event.",
        );
      if (!wanted.has(event))
        refuse(
          "E_WEBHOOK_EVENTS",
          `webhooks.${id}.without.${event}`,
          received.has(event)
            ? "A webhook of this spec receives this event. Remove it here."
            : "Nothing in this spec needs this event. Remove it here.",
        );
    }
  for (const [id] of hooks) {
    const missing = [...needed].filter(
      ([event, need]) => need.id === id && !left.has(event),
    );
    if (!missing.length) continue;
    const names = missing.map(([event]) => event);
    const records = [...new Set(missing.map(([, { record }]) => record))];
    refuse(
      "E_WEBHOOK_EVENTS",
      `webhooks.${id}.events`,
      [
        `Add ${list(names)}.`,
        ...names.flatMap((name) => facts[name] ?? []),
        ...(keeps
          ? [
              `The add-on has tables of its own, so what it keeps about each ${list(records)} goes stale without every event of it.`,
            ]
          : []),
        ...(olderSchemas.includes(spec.schemaVersion)
          ? [
              `Manifest schema ${spec.schemaVersion} does not have every event: set schemaVersion to 1.5 or later when it refuses one.`,
            ]
          : []),
        `The handler must handle each event. To leave one out on purpose, give the reason, which the proposal shows: "without": { "${names[0]}": "<why the add-on does not need it>" }.`,
      ].join(" "),
    );
  }
  for (const [id, hook] of hooks) {
    const events = hook.mode === "once" ? returningEvents(hook) : [];
    if (events.length)
      refuse(
        "E_WEBHOOK_MODE",
        `webhooks.${id}.mode`,
        `${list(events)} can come back with a body that was sent before: 1 h, 2 h, then 1 h again, or deleted, restored and deleted. Mode once drops that last change. Use reconcile: remove mode, read the record again with an operation in uses, and keep what the read returns. For work that must happen once for each record, store the ID of the record with the work.`,
      );
  }
}
