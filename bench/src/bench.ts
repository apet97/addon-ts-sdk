import assert from "node:assert/strict";
import { cpus } from "node:os";
import { createClockifySignatureParser } from "@apet97/clockify-addon-sdk/clockify";
import {
  compileManifestScopeGuard,
  createClockifyBridgeClient,
} from "@apet97/clockify-addon-sdk/clockify115";
import {
  createJobRunner,
  createJobStore,
  migrateJobs,
} from "@apet97/clockify-addon-sdk/jobs";
import { initializeClockifyStores } from "@apet97/clockify-addon-sdk/stores/sqlite";
import {
  generateTestKeys,
  signTestToken,
} from "@apet97/clockify-addon-sdk/testing";
import { iterPages, type PaginatedRequest } from "@apet97/clockify115-sdk/iter";
import { counted, open, STORES, type Store } from "./stores.js";

const WARMUP_RUNS = 20;
const CPU_RUNS = 1_000;
const STORE_RUNS = 200;
const WALK_RUNS = 50;
const GUARD_LOOKUPS_PER_RUN = 1_000;
const PAGES = 200;
const ROWS = 200;
/** The full walk may not hold more heap than this walk plus one page of rows. */
const SHORT_WALK_PAGES = 20;
/** Pages kept to measure the heap of one page. */
const KEPT_PAGES = 10;
/** END-STATE §5: a fence check does at most one store read. */
const MAX_FENCE_TRIPS = 1;

const KEY = "addon-sdk-bench";
const WORKSPACE = "a12345678901234567890123";
const ADDON = "b12345678901234567890123";
const USER = "c12345678901234567890123";
const SERVICES = {
  backendUrl: "https://api.clockify.me/api",
  reportsUrl: "https://reports.api.clockify.me",
  ptoUrl: "https://pto.api.clockify.me",
};

const results: {
  measure: string;
  store: Store | "-";
  p50: number;
  p99: number;
}[] = [];

async function elapsed(work: () => unknown): Promise<number> {
  const start = performance.now();
  await work();
  return performance.now() - start;
}

async function measure(
  name: string,
  store: Store | "-",
  runs: number,
  run: (index: number) => Promise<number>,
) {
  const times: number[] = [];
  for (let index = 0; index < WARMUP_RUNS + runs; index++) {
    const time = await run(index);
    if (index >= WARMUP_RUNS) times.push(time);
  }
  times.sort((a, b) => a - b);
  results.push({
    measure: name,
    store,
    p50: times[Math.floor(runs * 0.5)],
    p99: times[Math.floor(runs * 0.99)],
  });
}

const keys = await generateTestKeys();
const authToken = await signTestToken(keys.privateKey, KEY, {
  workspaceId: WORKSPACE,
  addonId: ADDON,
  user: USER,
  ...SERVICES,
});
const parser = createClockifySignatureParser(KEY, {
  publicKey: keys.publicKey,
});
const scopeGuard = await compileManifestScopeGuard({
  scopes: ["TIME_ENTRY_READ", "USER_READ", "WORKSPACE_READ"],
  allowedOperations: [
    "workspaces.get",
    "users.list",
    "timeEntries.listForUser",
  ],
});
const installation = {
  authToken,
  workspaceId: WORKSPACE,
  addonId: ADDON,
  addonUserId: USER,
  asUser: USER,
  installedAt: 1,
  apiUrl: SERVICES.backendUrl,
  backendUrl: SERVICES.backendUrl,
};

await measure("Bridge client construction", "-", CPU_RUNS, () =>
  elapsed(() =>
    createClockifyBridgeClient({
      parser,
      scopeGuard,
      parentOrigin: "https://app.clockify.me",
      tokenSource: { kind: "installation", record: installation },
    }),
  ),
);

const entries = `/workspaces/${WORKSPACE}/user/${USER}/time-entries`;
assert.equal(
  scopeGuard.match("regular", "GET", entries, WORKSPACE).operation,
  "timeEntries.listForUser",
);
await measure(
  "Guard lookup",
  "-",
  CPU_RUNS,
  async () =>
    (await elapsed(() => {
      for (let lookup = 0; lookup < GUARD_LOOKUPS_PER_RUN; lookup++)
        scopeGuard.match("regular", "GET", entries, WORKSPACE);
    })) / GUARD_LOOKUPS_PER_RUN,
);

function page(number: number) {
  return Array.from({ length: ROWS }, (_, index) => ({
    id: (number * ROWS + index).toString(16).padStart(24, "0"),
    description: `Entry ${index} of page ${number}`,
    userId: USER,
    workspaceId: WORKSPACE,
    projectId: "d12345678901234567890123",
    taskId: null,
    tagIds: ["e12345678901234567890123"],
    billable: true,
    isLocked: false,
    type: "REGULAR",
    kioskId: null,
    approvalRequestId: null,
    hourlyRate: { amount: 5_000, currency: "USD" },
    costRate: null,
    timeInterval: {
      start: "2026-12-01T09:00:00Z",
      end: "2026-12-01T10:00:00Z",
      duration: "PT1H",
    },
    customFieldValues: [],
  }));
}

type Row = ReturnType<typeof page>[number];

async function walk(
  pages: number,
  rows: (page: number) => readonly Row[],
  afterPage = () => {},
) {
  let count = 0;
  const fetcher = async ({ page = 1 }: PaginatedRequest) =>
    page <= pages ? rows(page) : [];
  for await (const { items } of iterPages(fetcher, {}, { pageSize: ROWS })) {
    count += items.length;
    afterPage();
  }
  assert.equal(count, pages * ROWS);
}

const collect =
  globalThis.gc ?? assert.fail("Run the bench with node --expose-gc.");
function liveHeap() {
  collect();
  collect();
  return process.memoryUsage().heapUsed;
}
async function peakHeap(pages: number) {
  const base = liveHeap();
  let peak = 0;
  await walk(pages, page, () => {
    peak = Math.max(peak, liveHeap() - base);
  });
  return peak;
}
const beforePages = liveHeap();
const keptPages = Array.from({ length: KEPT_PAGES }, (_, index) =>
  page(index + 1),
);
const pageBytes = Math.round((liveHeap() - beforePages) / keptPages.length);
assert.ok(pageBytes > 0, `One page is ${pageBytes} bytes.`);
await peakHeap(PAGES);
const shortPeak = await peakHeap(SHORT_WALK_PAGES);
const fullPeak = await peakHeap(PAGES);
assert.ok(
  fullPeak - shortPeak < pageBytes,
  `A walk of ${PAGES} pages holds ${fullPeak - shortPeak} bytes more than a walk of ${SHORT_WALK_PAGES} pages. One page is ${pageBytes} bytes.`,
);

{
  const built = Array.from({ length: PAGES }, (_, index) => page(index + 1));
  await measure("iterPages, 200 pages of 200 rows", "-", WALK_RUNS, () =>
    elapsed(() => walk(PAGES, (number) => built[number - 1])),
  );
}

const fenceTrips: Partial<Record<Store, number>> = {};
for (const store of STORES) {
  await using bench = await open(store);
  const { db, trips } = counted(bench.db);
  const stores = await initializeClockifyStores(db);
  await migrateJobs(db);
  await measure("Store write (installation save)", store, STORE_RUNS, (index) =>
    elapsed(() =>
      stores.installations.save({
        ...installation,
        workspaceId: index.toString(16).padStart(24, "0"),
      }),
    ),
  );
  await stores.installations.save(installation);

  const jobs = createJobStore(db);
  const owner = { workspaceId: WORKSPACE, addonId: ADDON };
  for (let index = 0; index < WARMUP_RUNS + STORE_RUNS; index++) {
    const created = await jobs.createSubject({
      ...owner,
      id: `lease-${index}`,
      kind: "run",
    });
    assert.ok(created.ok);
  }
  await measure("Lease acquire", store, STORE_RUNS, (index) =>
    elapsed(async () => {
      assert.ok(
        (await jobs.leaseAcquire(`lease-${index}`, `owner-${index}`)).ok,
      );
    }),
  );

  const runner = createJobRunner(db, { autoRenew: false });
  await measure(
    "Receipt update (run finish)",
    store,
    STORE_RUNS,
    async (index) => {
      let returned = 0;
      const started = await runner.start({
        subjectId: `run-${index}`,
        kind: "run",
        create: owner,
        run: () => {
          returned = performance.now();
          return index;
        },
      });
      if (started.status !== "started") assert.fail(started.reason);
      assert.equal((await started.completion).status, "succeeded");
      return performance.now() - returned;
    },
  );

  const started = await runner.start({
    subjectId: "fence",
    kind: "run",
    create: owner,
    run: async ({ fence }) => {
      let most = 0;
      await measure("Job fence check", store, STORE_RUNS, async () => {
        const before = trips();
        const time = await elapsed(fence);
        most = Math.max(most, trips() - before);
        return time;
      });
      fenceTrips[store] = most;
      return most;
    },
  });
  if (started.status !== "started") assert.fail(started.reason);
  assert.equal((await started.completion).status, "succeeded");
  await runner.shutdown();
  assert.ok(
    (fenceTrips[store] ?? Infinity) <= MAX_FENCE_TRIPS,
    `A ${store} fence check made ${fenceTrips[store]} store round trips.`,
  );
}

const micro = (ms: number) => (ms * 1_000).toFixed(1);
console.log(`Node ${process.version}, ${cpus()[0].model}\n`);
console.log(
  "| Measure | Store | p50 µs | p99 µs |\n| --- | --- | ---: | ---: |",
);
for (const { measure, store, p50, p99 } of results)
  console.log(`| ${measure} | ${store} | ${micro(p50)} | ${micro(p99)} |`);
console.log("\n| iterPages live heap | Bytes |\n| --- | ---: |");
console.log(
  `| One page of ${ROWS} rows that the caller keeps | ${pageBytes} |`,
);
console.log(`| Peak over ${SHORT_WALK_PAGES} pages | ${shortPeak} |`);
console.log(`| Peak over ${PAGES} pages | ${fullPeak} |`);
console.log(
  "\n| Store | Round trips per fence check, at most |\n| --- | ---: |",
);
for (const store of STORES) console.log(`| ${store} | ${fenceTrips[store]} |`);
