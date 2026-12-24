/**
 * An update that changes more than it says. A PUT of Clockify replaces the record, and some PATCHes replace a list or a
 * group of fields: Clockify resets what the body leaves out, and its answer does not say so. The emulator holds the
 * record before and after a write, so a test can.
 */
import type { Operation } from "@apet97/clockify115-sdk/operations";
import type { TwinEmulator } from "./emulator";
import { loadOperations, pathOf } from "./operations";
import { TOKEN } from "./refusals";
import { watchTwin } from "./watcher";
import { cloneOf } from "../shared/clone";
import { once } from "../shared/once";

const loadUpdates = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/updates"));

type Updates = typeof import("@apet97/clockify115-sdk/updates", {
  with: { "resolution-mode": "import" },
});
type Json = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isRecords = (value: unknown): value is readonly Json[] =>
  Array.isArray(value) && value.every(isRecord);

/** Whether an operation takes a list of bodies. */
const isList = ({ properties = {} }: Operation["input"]) =>
  Object.entries(properties).some(([name, { type }]) => name === "body" && type === "array");

/** The part of a value that a message shows. */
const SHOWN = 80;

/**
 * The name of the function in `@apet97/clockify115-sdk/updates` that builds the body of an operation from the record as
 * it was read. `replacedBy` names it for a PUT. For a PATCH that replaces a list or a group, the function has the name
 * of the operation: `projectMembershipsBody` for `updateProjectMemberships`.
 */
function builderOf({ operationId, replacedBy, input }: Operation, updates: object) {
  // The update of many entries takes one body for each. `timeEntriesBulkUpdate` does not add the end, which Clockify needs.
  if (replacedBy && isList(input)) return "timeEntryUpdate";
  const name = operationId.replace(/^update(.)/, (_, first: string) => first.toLowerCase());
  return [replacedBy, `${name}Update`, `${name}Body`].find(
    (known) => known !== undefined && known in updates,
  );
}

/**
 * The code that builds the body of an operation from the record as it was read (`current`), so that the fields that do
 * not change keep their values. Undefined for an operation that resets nothing. `updates` is the module
 * `@apet97/clockify115-sdk/updates`. The handler stubs of `create-clockify-addon` and its `--check` show it too.
 */
export function updateBody(operation: Operation, updates: object): string | undefined {
  const builder = builderOf(operation, updates);
  if (!builder) return undefined;
  if (isList(operation.input))
    return `current.map((entry) => ({ id: entry.id, ...${builder}.body(entry, { ...changes }) }))`;
  // The default of a custom field in one project stands in a row of the field, not in the field itself.
  const record =
    builder === "projectCustomFieldUpdate"
      ? "current.projectDefaultValues?.find((row) => row.projectId === projectId) ?? {}"
      : "current";
  return `${builder}${builder.endsWith("Body") ? "" : ".body"}(${record}, { ...changes })`;
}

/** What the updates of an add-on changed and did not name. */
export interface UpdateLog {
  /** The number of records that updates of the add-on wrote and that were compared. With 0, an empty `lost` says nothing. */
  readonly compared: number;
  /**
   * One text for each operation and the fields that it lost: the record, the values before and after, and the code that
   * keeps them. It is empty when each update of the add-on named every field that it changed.
   */
  readonly lost: readonly string[];
}

/** An operation that replaces, as the requests of the add-on are compared with it. */
interface Replacing {
  readonly name: string;
  readonly method: string;
  readonly path: RegExp;
  readonly builder: string;
  readonly body: string;
  /** The fields of the body, or of one of its items. */
  readonly keys: readonly string[];
}

async function replacingOperations() {
  const [{ operations }, updates] = await Promise.all([loadOperations(), loadUpdates()]);
  const replacing = [...operations().values()].flatMap((operation): Replacing[] => {
    const builder = builderOf(operation, updates);
    const body = updateBody(operation, updates);
    if (!builder || !body) return [];
    const schema = operation.input.properties?.body;
    return [
      {
        name: operation.name,
        method: operation.method,
        path: pathOf(operation),
        builder,
        body,
        keys: Object.keys((schema?.items ?? schema)?.properties ?? {}),
      },
    ];
  });
  return { replacing, updates };
}

/** The record with this ID, in whichever table of the emulator it is. */
function recordOf(state: object, id: unknown): Json | undefined {
  for (const table of Object.values(state) as unknown[])
    if (isRecords(table)) {
      const record = table.find((row) => row.id === id);
      if (record) return structuredClone(record);
    }
  return undefined;
}

/** A record in the names of the body: each field that an update can send, with the value that keeps it. */
function sendable(
  updates: Updates,
  { builder, keys }: Replacing,
  record: Json | undefined,
  ids: Json,
): Json | undefined {
  if (!record) return undefined;
  if (builder === "projectEstimateBody") return { ...updates.projectEstimateBody(record, {}) };
  if (builder === "projectMembershipsBody")
    return { ...updates.projectMembershipsBody(record, { memberships: [] }) };
  // The default of a custom field in one project is a row of the field.
  const row =
    builder === "projectCustomFieldUpdate" && isRecords(record.projectDefaultValues)
      ? record.projectDefaultValues.find(({ projectId }) => projectId === ids.projectId)
      : record;
  if (!row) return undefined;
  const { previous } = updates[builder as "projectUpdate"];
  return Object.fromEntries(
    [...new Set([...keys, ...Object.keys(row)])].flatMap((key) => {
      try {
        return [[key, previous(row, [key])[key] ?? row[key]]];
      } catch {
        return []; // An update cannot send this field.
      }
    }),
  );
}

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length);
const isSame = (a: unknown, b: unknown) =>
  (isEmpty(a) && isEmpty(b)) || JSON.stringify(a) === JSON.stringify(b);

interface Change {
  readonly field: string;
  readonly was: unknown;
  readonly is: unknown;
}

/** The items of a list by their ID, such as the members of a project by `userId`. */
const byId = (items: readonly Json[]) =>
  new Map(
    items.map((item) => [Object.entries(item).find(([key]) => key.endsWith("Id"))?.[1], item]),
  );

/** A task says who works on it in both fields, so a body that names one names the other. */
const sameField: Readonly<Record<string, string>> = {
  assigneeId: "assigneeIds",
  assigneeIds: "assigneeId",
};

/**
 * The fields that differ between two states of a record and that the body does not name. A list in the body is the whole
 * list, so an item that it leaves out is removed on purpose. An item that it names can lose a field, such as the rate of
 * a member.
 */
function unnamed(was: Json, is: Json, sent: Json, path = ""): Change[] {
  return [...new Set([...Object.keys(was), ...Object.keys(is)])].flatMap((key) => {
    const [before, after, named] = [was[key], is[key], sent[key]];
    if (isSame(before, after)) return [];
    if (named === undefined)
      return sent[sameField[key] ?? key] === undefined
        ? [{ field: path + key, was: before, is: after }]
        : [];
    if (isRecord(before) && isRecord(after) && isRecord(named))
      return unnamed(before, after, named, `${path}${key}.`);
    if (isRecords(before) && isRecords(after) && isRecords(named)) {
      const [had, has] = [byId(before), byId(after)];
      return [...byId(named)].flatMap(([id, item]) => {
        const [earlier, later] = [had.get(id), has.get(id)];
        return earlier && later
          ? unnamed(earlier, later, item, `${path}${key}[${String(id)}].`)
          : [];
      });
    }
    return [];
  });
}

const shown = (value: unknown) => {
  if (isEmpty(value)) return "nothing";
  const text = JSON.stringify(value);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
};

/** The records of an update, by their ID, each with the body that the add-on sends for it. */
async function bodiesOf(request: Request, ids: Json) {
  const multipart = request.headers.get("content-type")?.startsWith("multipart/form-data");
  const body: unknown = await (
    multipart ? request.formData().then(Object.fromEntries) : request.json()
  ).catch(() => undefined);
  if (isRecords(body)) return body.map((sent) => ({ id: String(sent.id), sent }));
  return isRecord(body) ? [{ id: String(Object.values(ids).at(-1)), sent: body }] : [];
}

/**
 * Compare each update that the add-on sends with what it does to the record in the emulator. A field that changed
 * although the body did not name it is lost. The emulator's `fetch` answers as before.
 */
export function watchUpdates(clock: TwinEmulator): UpdateLog {
  // The generated end-to-end test starts the add-on without openTwin, and calls this one.
  watchTwin(clock);
  const send = clock.fetch;
  const lost: string[] = [];
  const reported = new Set<string>();
  let compared = 0;
  let loading: ReturnType<typeof replacingOperations> | undefined;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (!request.headers.has(TOKEN) || request.method === "GET") return send(request);
    const { replacing, updates } = await (loading ??= replacingOperations());
    const { pathname } = new URL(request.url);
    const operation = replacing.find(
      ({ method, path }) => method === request.method && path.test(pathname),
    );
    if (!operation) return send(request);
    const ids = operation.path.exec(pathname)?.groups ?? {};
    const bodies = await bodiesOf(cloneOf(request), ids);
    const stateOf = (id: string) => sendable(updates, operation, recordOf(clock.state, id), ids);
    const before = bodies.map(({ id }) => stateOf(id));
    const last = clock.requests?.at(-1);
    try {
      return await send(request);
    } finally {
      // The write may be done although its answer was lost.
      const requests = clock.requests ?? [];
      const writes = requests
        .slice(last ? requests.indexOf(last) + 1 : 0)
        .filter(({ method }) => method !== "GET");
      for (const [index, { id, sent }] of bodies.entries()) {
        const [was, is] = [before[index], stateOf(id)];
        const own = writes.filter(({ path }) => pathname.endsWith(path) || path.includes(id));
        // After a second write meanwhile, by a person or by the add-on's webhook handler, nobody can say which one
        // changed a field.
        if (!was || !is || own.length !== 1) continue;
        compared++;
        const changes = unnamed(was, is, sent);
        const key = [operation.name, ...changes.map(({ field }) => field)].join(" ");
        if (!changes.length || reported.has(key)) continue;
        reported.add(key);
        // The builder leaves an empty list of a task out, also one that the add-on names.
        const emptied =
          operation.builder === "taskUpdate"
            ? changes.filter(
                ({ was: before, is: after }) => Array.isArray(before) && isEmpty(after),
              )
            : [];
        lost.push(
          `E_PARTIAL_UPDATE ${operation.name} changed ${changes.map(({ field, was: before, is: after }) => `${field} from ${shown(before)} to ${shown(after)}`).join(", ")} ` +
            `in the record ${id}${typeof was.name === "string" ? ` (${shown(was.name)})` : ""}, and its body does not name ${changes.length === 1 ? "this field" : "these fields"}. Clockify resets what an update leaves out. ` +
            `Read the record first (current), and send ${operation.body} from "@apet97/clockify115-sdk/updates". To reset a field on purpose, name it in the body` +
            `${emptied.length ? `: { ...taskUpdate.body(current, { ...changes }), ${emptied.map(({ field }) => `${field}: []`).join(", ")} }` : ""}.`,
        );
      }
    }
  };
  Object.assign(clock, { fetch });
  return {
    get compared() {
      return compared;
    },
    lost,
  };
}
