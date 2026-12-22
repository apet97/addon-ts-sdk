import { refuse } from "./schema.mjs";

// What a webhook handler must know about the record of an event: it can be gone when the handler reads it, a split
// makes a second entry that no event names, and a bulk edit can send no event at all.

const define = "@apet97/clockify-addon-sdk/define";
const entryEvent =
  /^(?:NEW_TIME_ENTRY|NEW_TIMER_STARTED|TIMER_STOPPED|TIME_ENTRY_\w+)$/;
const splitEvent = "TIME_ENTRY_SPLIT";
const entryRead = "timeEntries.get";
const entryList = "timeEntries.listForUser";
/** Reads that show every entry of a period, so a job that repeats one finds what no event named. */
const entryLists = [entryList, "reports.detailed"];

/** The other records whose events carry the record's own ID, each with the read that the ID fits. */
const records = [
  { name: "project", id: "projectId", read: "projects.get" },
  { name: "client", id: "clientId", read: "clients.get" },
  { name: "tag", id: "tagId", read: "tags.get" },
];

const eventsOf = (hook) => [hook.events].flat();
const reads = (item, operations) =>
  operations.some((operation) => item.uses?.includes(operation));
const listsEntries = (jobs) => jobs.some((job) => reads(job, entryLists));

/** Refuse a webhook that gets a split and has no way to find the second entry of it. */
export function checkSplits(spec) {
  for (const [id, hook] of Object.entries(spec.webhooks ?? {}))
    if (
      eventsOf(hook).includes(splitEvent) &&
      reads(hook, [entryRead]) &&
      !reads(hook, [entryList]) &&
      !listsEntries(Object.values(spec.jobs ?? {}))
    )
      refuse(
        "E_SPLIT_SECOND_ENTRY",
        `webhooks.${id}.uses`,
        `${splitEvent} names one entry, and the split makes a second one that no event names. Add ${entryList} to uses: deliveredEntries from ${define} then gives the handler both.`,
      );
}

/** The points of the webhooks that a person accepts in the proposal. */
export function recordRisks(spec) {
  const scheduled = Object.values(spec.jobs ?? {}).filter((job) => job.every);
  if (listsEntries(scheduled)) return [];
  return Object.entries(spec.webhooks ?? {})
    .filter(
      ([, hook]) =>
        eventsOf(hook).some((event) => entryEvent.test(event)) &&
        reads(hook, [entryRead]),
    )
    .map(
      ([id]) =>
        `\`webhooks.${id}\` follows time entries, and no scheduled job reads them again. A bulk edit in Clockify can send one event for each entry, or none, and Clockify stops sending a refused delivery again after 24 hours. What the add-on misses stays wrong until that entry changes again. Accept this, or add a job with \`every\` that uses \`${entryList}\`.`,
    );
}

/** The first version of a webhook handler that reads its record again, or undefined when the SDK names no such read. */
export function webhookStub(descriptor, uses = []) {
  const events = eventsOf(descriptor);
  if (
    events.every((event) => entryEvent.test(event)) &&
    uses.includes(entryRead)
  ) {
    if (!events.includes(splitEvent) || uses.includes(entryList))
      return {
        imports: `import {deliveredEntries} from "${define}";`,
        body: `async (ctx) => {
          // Each entry of the delivery as Clockify has it now${events.includes(splitEvent) ? ", for a split both parts" : ""}. The payload can be out of date.
          // A bulk edit can send no event: a job with \`every\` that reads the entries again finds what this misses.
          for (const {entry} of await deliveredEntries(ctx.clockify, ctx)) {
            if (!entry) continue; // Clockify no longer has it: remove what the add-on keeps for its id.
            // Store entry here.
          }
        }`,
      };
    return recordStub(
      { name: "entry", id: "timeEntryId", read: entryRead },
      events,
      `// A split makes a second entry that no event names. The job that lists the entries finds it: start it here.`,
    );
  }
  const record = records.find(
    ({ name, read }) =>
      uses.includes(read) &&
      events.every((event) =>
        new RegExp(
          `^(?:NEW_X|X_UPDATED|X_DELETED)$`.replaceAll("X", name.toUpperCase()),
        ).test(event),
      ),
  );
  return record && recordStub(record, events);
}

function recordStub({ name, id, read }, events, note = "") {
  const deleted = events.filter((event) => event.endsWith("_DELETED"));
  // A deletion needs no read, so a webhook without another event has nothing to read.
  if (deleted.length === events.length) return undefined;
  const current = `await currentRecord(() => ctx.clockify.${read}({${id}: id}))`;
  const value = deleted.length
    ? `ctx.event === ${JSON.stringify(deleted[0])} ? undefined : ${current}`
    : current;
  // The payload type of a time entry always has an ID. The other records leave it optional.
  const guard = read === entryRead ? "" : "if (!id) return;";
  return {
    imports: `import {currentRecord} from "${define}";`,
    body: `async (ctx) => {
      ${note}
      const {id} = ctx.payload;
      ${guard}
      // The ${name} as Clockify has it now. The payload can be out of date.
      const ${name} = ${value};
      if (!${name}) return; // Clockify no longer has it: remove what the add-on keeps for id.
      // Store ${name} here.
    }`,
  };
}
