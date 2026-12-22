import { client, peer } from "./compile.mjs";

/** Every property name in a JSON schema, at any depth. */
function keysOf(schema, found = []) {
  if (schema === null || typeof schema !== "object") return found;
  found.push(...Object.keys(schema.properties ?? {}));
  for (const part of Object.values(schema)) keysOf(part, found);
  return found;
}

const plain = (name) => name.toLowerCase().replace(/[^a-z]/g, "");

/**
 * The operations that change one record of a list and do not say which one. The path ends in a list, such as
 * `/user/{userId}/time-entries`, whose records have an ID in another path of the catalog, such as
 * `/time-entries/{timeEntryId}`, and no field of the request carries that ID. Clockify then picks the record itself
 * when the request arrives. Stopping a timer is such an operation.
 */
export function unnamedOperations(directory) {
  let find;
  try {
    ({ findOperation: find } = peer(client + "/operations", directory));
  } catch {
    return new Set();
  }
  const { ADDON_SCOPE_OPERATIONS: rows } = peer(
    client + "/addon-scopes",
    directory,
  );
  /** The ID parameter of the records of each list. */
  const ids = new Map();
  for (const { path } of rows)
    for (const [, list, id] of path.matchAll(/\/([\w-]+)\/\{(\w+)\}/g))
      ids.set(list, id);
  return new Set(
    rows
      .filter(({ operation, method, path }) => {
        const id = ids.get(path.split("/").at(-1));
        if (!id || !["PUT", "PATCH", "DELETE"].includes(method)) return false;
        return !keysOf(find(operation)?.input).some(
          (key) => key === "id" || plain(key).startsWith(plain(id)),
        );
      })
      .map(({ operation }) => operation),
  );
}

/** What the proposal says about a repeat of such an operation, in place of the claim about a repeated request. */
export const unnamedRepeat = "names no record: a repeat can change another one";

export const unnamedRisk = (operation, callers) =>
  `${operation} names a person and no record. Clockify changes whichever record is current when the request arrives, so a person who starts another timer in between loses that one. ${callers} must read the record directly before the write and compare the ID and the start in the answer.`;

export const unnamedNote =
  "This request names a person and no entry: Clockify stops whichever timer runs when it arrives.";
