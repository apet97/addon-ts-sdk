/** The writes to Clockify that the handlers of an add-on declare, and which of them Clockify took in a test. */
import { redefineAddon, type CompiledAddon } from "../define";
import { loadOperations } from "./operations";

type Part = Readonly<Record<string, unknown>>;

/** The functions of a handler that get its Clockify client. */
const HANDLES = ["handler", "run", "submit"];

/** The client of a handler. Each call of these operations goes through `make`. */
const through = (
  client: object,
  operations: ReadonlySet<string>,
  make: (operation: string, call: () => unknown) => unknown,
): object =>
  new Proxy(client, {
    get(_, resource) {
      const methods: unknown = Reflect.get(client, resource);
      if (typeof methods !== "object" || methods === null) return methods;
      return new Proxy(methods, {
        get(_, method) {
          const call: unknown = Reflect.get(methods, method);
          const operation = `${String(resource)}.${String(method)}`;
          if (typeof call !== "function" || !operations.has(operation)) return call;
          return (...given: unknown[]) => make(operation, () => call(...given) as unknown);
        },
      });
    },
  });

/** What `watchWrites` tells about the writes of an add-on. */
export interface WriteWatch {
  /** Clockify took this write, such as `jobs.close timeEntries.update`. */
  took(write: string): void;
  /** Make this write of a handler. A webhook handler has the event and the payload of its delivery. */
  during(context: Part, call: () => unknown, write: string): unknown;
}

/** Each write that a handler declares in `uses`, and the same add-on, which tells `watch` about them. */
export async function watchWrites(
  addon: CompiledAddon,
  watch: WriteWatch,
): Promise<{ readonly addon: CompiledAddon; readonly declared: readonly string[] }> {
  const { operations } = await loadOperations();
  const catalog = operations();
  const declared: string[] = [];
  const watched = (value: unknown, place: string): unknown => {
    if (Array.isArray(value)) return value.map((item, index) => watched(item, `${place}.${index}`));
    if (value === null || typeof value !== "object") return value;
    if (Object.getPrototypeOf(value) !== Object.prototype) return value;
    const part = Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, watched(item, `${place}.${key}`)]),
    );
    const uses = Array.isArray(part.uses) ? (part.uses as string[]) : [];
    const writes = new Set(uses.filter((name) => catalog.get(name)?.effect !== "read"));
    if (!writes.size) return part;
    declared.push(...[...writes].map((operation) => `${place} ${operation}`));
    for (const key of HANDLES) {
      const handle = part[key];
      if (typeof handle !== "function") continue;
      part[key] = (context: Part, ...more: unknown[]): unknown => {
        const clockify = through(context.clockify as object, writes, (operation, call) => {
          const write = `${place} ${operation}`;
          const answer = watch.during(context, call, write);
          void Promise.resolve(answer).then(
            () => watch.took(write),
            () => undefined,
          );
          return answer;
        });
        return handle.call(part, { ...context, clockify }, ...more);
      };
    }
    return part;
  };
  const { projections: _, ...definition } = addon.definition;
  const parts = Object.entries(definition).map(([group, part]) => [group, watched(part, group)]);
  return {
    addon: declared.length ? redefineAddon(addon, Object.fromEntries(parts) as object) : addon,
    declared,
  };
}
