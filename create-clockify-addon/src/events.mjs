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
    "TIME_ENTRY_SPLIT",
    "TIME_ENTRY_DELETED",
    "TIME_ENTRY_RESTORED",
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
  "user's status": [
    "USER_ACTIVATED_ON_WORKSPACE",
    "USER_DEACTIVATED_ON_WORKSPACE",
  ],
};

/** Events that report the same kind of change through another event, so that one without the other has a gap. */
const alsoSentAs = {
  NEW_TIME_ENTRY: ["TIMER_STOPPED"],
  TIME_ENTRY_UPDATED: ["TIMER_STOPPED", "TIME_ENTRY_SPLIT"],
  TIME_ENTRY_DELETED: ["TIME_ENTRY_RESTORED"],
  EXPENSE_DELETED: ["EXPENSE_RESTORED"],
};

const facts = {
  TIMER_STOPPED:
    "Clockify reports a stopped timer only with TIMER_STOPPED, not with NEW_TIME_ENTRY or TIME_ENTRY_UPDATED.",
  TIME_ENTRY_SPLIT:
    "TIME_ENTRY_SPLIT reports an entry that was cut in two: the delivery names the first part, which is now shorter, and the second part is a new entry.",
  TIME_ENTRY_RESTORED: "TIME_ENTRY_RESTORED brings a deleted entry back.",
  EXPENSE_RESTORED: "EXPENSE_RESTORED brings a deleted expense back.",
};

/**
 * The events that one record cannot send twice with the same body and another state between: it appears or ends
 * once, or the body has the time of the decision. Every other event can, so `once` would drop a real change.
 * TIMER_STOPPED can too: a recorded update without an end makes a stopped entry run again.
 */
const happensOnce = new Set([
  "NEW_TIME_ENTRY",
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
 * A creation alone can be all that an add-on needs: it does something for each new project. A time entry and an
 * expense are amounts that an add-on with tables adds up, so there the creation alone is never enough.
 */
const reactsOnly = (event) =>
  /^NEW_|_CREATED$/.test(event) &&
  !["NEW_TIME_ENTRY", "EXPENSE_CREATED"].includes(event);

const eventsOf = (hook) => [hook.events].flat();
const list = (items) => new Intl.ListFormat("en-GB").format(items);

/** The events of a hook that can come back with the same body, for which mode once is wrong. */
export const returningEvents = (hook) =>
  eventsOf(hook).filter((event) => !happensOnce.has(event));

/**
 * Refuse a spec whose webhooks miss an event that completes the ones they receive, or whose mode drops a change.
 * An add-on with tables of its own keeps what it learned about a record, so it needs every event of the record.
 */
export function checkWebhookEvents(spec) {
  const hooks = Object.entries(spec.webhooks ?? {});
  const received = new Set(hooks.flatMap(([, hook]) => eventsOf(hook)));
  const keeps = Boolean(spec.migrations?.length);
  const needed = new Map();
  for (const [id, hook] of hooks)
    for (const event of eventsOf(hook)) {
      const [record, story] =
        Object.entries(stories).find(([, events]) => events.includes(event)) ??
        [];
      const wanted =
        keeps && story && !reactsOnly(event)
          ? story
          : (alsoSentAs[event] ?? []);
      for (const name of wanted)
        if (!received.has(name) && !needed.has(name))
          needed.set(name, { id, record });
    }
  const left = new Set();
  for (const [id, hook] of hooks)
    for (const [event, reason] of Object.entries(hook.without ?? {})) {
      if (!givesReason(reason))
        refuse(
          "E_SPEC_SCHEMA",
          `$.webhooks.${id}.without.${event}`,
          "Write the reason: why the add-on does not need this event.",
        );
      if (!needed.has(event))
        refuse(
          "E_WEBHOOK_EVENTS",
          `webhooks.${id}.without.${event}`,
          received.has(event)
            ? "A webhook of this spec receives this event. Remove it here."
            : "Nothing in this spec needs this event. Remove it here.",
        );
      left.add(event);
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
              `The add-on has tables of its own, so what it keeps about a ${list(records)} goes stale without every event of it.`,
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
