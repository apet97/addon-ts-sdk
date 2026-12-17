import type { AddonSpec, DoctorOptions, GenerateFromSpecOptions } from "create-clockify-addon";

const b = { specVersion: 2, key: "xx", name: "AA", runtime: "node", store: "sqlite" } as const;
const tab = { id: "t", name: "T" } as const;
const pick = { id: "p", name: "P", type: "DROPDOWN_SINGLE", value: "a" } as const;
const users = { id: "u", name: "U", type: "USER_DROPDOWN_MULTIPLE" } as const;
const tabs = [{ ...tab, settings: [{ ...pick, allowedValues: ["a"] }] }] as const;
const custom = {
  initial: "a",
  open: ["b"],
  moves: { a: ["b"], b: ["a"] },
  kinds: { go: { from: ["a"], running: "b", succeeded: "a", failed: "a", interrupted: "a" } },
} as const;

export const valid: readonly AddonSpec[] = [
  b,
  { ...b, runtime: "worker", store: "memory", settings: { kind: "managed", tabs } },
  { ...b, settings: { kind: "hosted", actions: { go: {} } } },
  { ...b, webhooks: { w: { events: ["TIME_ENTRY_UPDATED", "NEW_TAG"], mode: "once" } } },
  { ...b, jobs: { go: { ...custom, states: ["a", "b"], oneOpenPerWorkspace: { job: "go" } } } },
  {
    ...b,
    runtime: "worker",
    store: "d1",
    jobs: { sync: { concurrency: "one-per-workspace", uses: ["workspaces.get"] }, custom },
    migrations: [{ version: 1, statements: ["SELECT 1", { d1: "A", postgres: "B", sqlite: "C" }] }],
  },
];

export const invalid: readonly AddonSpec[] = [
  // @ts-expect-error A custom state table needs initial, open, moves and kinds together.
  { ...b, jobs: { broken: { initial: "a" } } },
  // @ts-expect-error Webhooks subscribe to events from the editor schema.
  { ...b, webhooks: { w: { events: "NO_SUCH_EVENT" } } },
  // @ts-expect-error An event list is nonempty.
  { ...b, webhooks: { w: { events: [] } } },
  // @ts-expect-error Managed settings need a tab.
  { ...b, settings: { tabs: [] } },
  // @ts-expect-error A settings group needs a field.
  { ...b, settings: { tabs: [{ ...tab, groups: [{ id: "g", title: "G", settings: [] }] }] } },
  // @ts-expect-error A dropdown allows at least one value.
  { ...b, settings: { tabs: [{ ...tab, settings: [{ ...pick, allowedValues: [] }] }] } },
  // @ts-expect-error A multiple choice starts with a value.
  { ...b, settings: { tabs: [{ ...tab, settings: [{ ...users, value: [] }] }] } },
  // @ts-expect-error A migration needs a statement.
  { ...b, migrations: [{ version: 1, statements: [] }] },
  // @ts-expect-error Routes belong to hosted settings.
  { ...b, settings: { tabs, actions: { go: {} } } },
  // @ts-expect-error A worker opens memory or D1 only.
  { ...b, runtime: "worker", store: "postgres" },
  // @ts-expect-error Jobs need a SQL store.
  { ...b, store: "memory", jobs: { f: {} } },
  // @ts-expect-error Migrations need a SQL store.
  { ...b, store: "memory", migrations: [{ version: 1, statements: ["SELECT 1"] }] },
];

export const doctor: DoctorOptions = { spec: b, operations: [] };
// @ts-expect-error Generation and checks always read the installed operation catalog.
export const generate: GenerateFromSpecOptions = { spec: "addon.spec.json", operations: [] };
// @ts-expect-error A spec path goes in spec.
export const file: GenerateFromSpecOptions = { specFile: "addon.spec.json" };
