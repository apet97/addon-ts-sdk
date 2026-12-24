import { undoableDeletions } from "./late-deletions.mjs";

// What a webhook handler must know about the record of an event: it can be gone, or not readable yet, when the handler
// reads it, and a bulk edit can send no event at all.

const define = "@apet97/clockify-addon-sdk/define";
const entryEvent =
  /^(?:NEW_TIME_ENTRY|NEW_TIMER_STARTED|TIMER_STOPPED|TIME_ENTRY_\w+)$/;
const entryList = "timeEntries.listForUser";
/** Reads that show every entry of a period, so a job that repeats one finds what no event named. */
const entryLists = [entryList, "reports.detailed"];

/** The records whose events carry the record's own ID, each with the read that the ID fits. */
const records = [
  { name: "entry", id: "timeEntryId", read: "timeEntries.get" },
  { name: "project", id: "projectId", read: "projects.get" },
  { name: "client", id: "clientId", read: "clients.get" },
  { name: "tag", id: "tagId", read: "tags.get" },
  { name: "expense", id: "expenseId", read: "expenses.get" },
];

const eventsOf = (hook) => [hook.events].flat();

/** The points of the webhooks that a person accepts in the proposal. */
export function recordRisks(spec) {
  // The hourly job of a projection reads the entries again too.
  const repaired =
    spec.projections !== undefined ||
    Object.values(spec.jobs ?? {}).some(
      (job) =>
        job.every &&
        entryLists.some((operation) => job.uses?.includes(operation)),
    );
  if (repaired) return [];
  return Object.entries(spec.webhooks ?? {})
    .filter(([, hook]) =>
      eventsOf(hook).some((event) => entryEvent.test(event)),
    )
    .map(
      ([id]) =>
        `\`webhooks.${id}\` follows time entries, and no scheduled job reads them again. A bulk edit in Clockify can send one event for each entry, or none, and by its documentation Clockify sends a refused delivery again at most four times, the last one 72 hours later. What the add-on misses stays wrong until that entry changes again. Accept this, or add a job with \`every\` that uses \`${entryList}\`.`,
    );
}

/** Whether each event is about this kind of record and carries the record's own ID. */
const about = (name, events) => {
  const pattern =
    name === "entry"
      ? entryEvent
      : new RegExp(
          "^(?:NEW_X|X_(?:CREATED|UPDATED|DELETED|RESTORED))$".replaceAll(
            "X",
            name.toUpperCase(),
          ),
        );
  return events.every((event) => pattern.test(event));
};

/** The first version of a webhook handler that reads its record again, or undefined when the SDK names no such read. */
export function webhookStub(descriptor, uses = []) {
  const events = eventsOf(descriptor);
  // A record whose deletion nobody can undo stays deleted, so its deletion needs no read.
  if (
    events.every(
      (event) =>
        event.endsWith("_DELETED") && !undoableDeletions.includes(event),
    )
  )
    return undefined;
  const record = records.find(
    ({ name, read }) => uses.includes(read) && about(name, events),
  );
  if (!record) return undefined;
  const { name, id, read } = record;
  if (name === "entry")
    return {
      imports: `import {deliveredEntry} from "${define}";`,
      body: `async (ctx) => {
        // The entry as Clockify has it now. The payload can be out of date, and it has no tagIds and no taskId.
        // A bulk edit can send no event: a job with \`every\` that reads the entries again finds what this misses.
        const entry = await deliveredEntry(ctx.clockify, ctx);
        if (!entry) return; // Clockify no longer has it: remove what the add-on keeps for ctx.payload.id.
        // Store entry here. It can still run, and the add-on can already know its ID.
      }`,
    };
  return {
    imports: `import {currentRecord} from "${define}";`,
    body: `async (ctx) => {
      const {id} = ctx.payload;
      if (!id) return;
      // The ${name} as Clockify has it now. The payload can be out of date.
      const ${name} = await currentRecord(ctx, () => ctx.clockify.${read}({${id}: id}));
      if (!${name}) return; // Clockify no longer has it: remove what the add-on keeps for id.
      // Store ${name} here.
    }`,
  };
}
