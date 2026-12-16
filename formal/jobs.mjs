import { deferred, schedules, source } from "./harness.mjs";
import { forEachStore, ids, installation } from "./databases.mjs";

const { createJobRunner, createJobStore, migrateJobs } = source("jobs/index");
const { beginRun, readReceipt } = source("jobs/receipts");
const { readSubject } = source("jobs/subjects");
const { createBridgeGuard, compileManifestScopeGuard } =
  source("clockify115/guard");

const options = (clock) => ({
  now: clock.now,
  autoRenew: false,
  leaseMs: 1,
  shutdownWaitMs: 0,
});
const makeJob = (subjectId, run) => ({ subjectId, kind: "run", run });

async function create(store, id) {
  const result = await store.createSubject({ ...ids, id, kind: "run" });
  if (!result.ok) throw Error("Subject setup failed: " + result.reason);
  return result.subject;
}

async function running(store, id) {
  const subject = await create(store, id);
  if (!(await store.leaseAcquire(id, "A")).ok)
    throw Error("Initial lease refused");
  const run = await beginRun(store, subject, "run", "A");
  if (!run) throw Error("Initial receipt refused");
  return run;
}

async function leaseSchedules(r, { dialect, first, second, clock }) {
  const stores = {
    A: createJobStore(first.db, options(clock)),
    B: createJobStore(second.db, options(clock)),
  };
  const lane = (worker) =>
    ["Acquire", "Renew", "Release"].map((op) => op + " " + worker);
  let index = 0;
  for (const order of schedules(lane("A"), lane("B"), ["tick", "tick"])) {
    const steps = [dialect];
    const id = "lease-" + index++;
    await create(stores.A, id);
    let owner,
      deadline = 0;
    for (const action of order) {
      steps.push(action);
      if (action === "tick") clock.time++;
      else {
        const [operation, worker] = action.split(" ");
        const acquiring = operation === "Acquire";
        const allowed = acquiring
          ? !owner || deadline < clock.time
          : owner === worker;
        const result = await stores[worker]["lease" + operation](id, worker);
        const reason = acquiring ? "already-running" : "lost-lease";
        r.equal(
          "lease " + operation,
          steps,
          result,
          allowed ? { ok: true } : { ok: false, reason },
        );
        if (allowed) {
          owner = operation === "Release" ? undefined : worker;
          deadline = clock.time + 1;
        }
      }
      r.equal(
        "holder excludes exact deadline",
        steps,
        await stores.B.leaseHolder(id),
        deadline > clock.time ? owner : undefined,
      );
    }
    r.count("job lease schedules");
  }
}

function pausedRead(db, clock, move) {
  const ready = deferred(),
    resume = deferred();
  const store = createJobStore(
    {
      ...db,
      async run(statement) {
        const rows = await db.run(statement);
        ready.resolve();
        await resume.promise;
        return rows;
      },
    },
    options(clock),
  );
  const result = store.moveSubject(move);
  return {
    ready: Promise.race([ready.promise, result]),
    resume: resume.resolve,
    result,
  };
}

async function moveSchedules(r, { dialect, first, second, clock }) {
  const store = createJobStore(first.db, options(clock));
  const peer = createJobStore(second.db, options(clock));
  const conflict = { ok: false, reason: "conflict" };
  let index = 0;
  for (const order of schedules(
    ["read A", "CAS A"],
    ["read B", "CAS B"],
    ["tick", "tick"],
  )) {
    const id = "move-" + index++;
    const { receiptId } = await running(store, id);
    const steps = [dialect];
    const move = {
      subjectId: id,
      from: "running",
      expectedOwner: "A",
      expectedRevision: 1,
    };
    const deadline = clock.time + 1;
    const pending = {};
    let winner;
    for (const action of order) {
      steps.push(action);
      if (action === "tick") {
        clock.time++;
        continue;
      }
      const [stage, worker] = action.split(" ");
      if (stage === "read") {
        pending[worker] = pausedRead(
          worker === "A" ? first.db : second.db,
          clock,
          { ...move, to: "interrupted", data: { worker } },
        );
        await pending[worker].ready;
      } else {
        pending[worker].resume();
        const result = await pending[worker].result;
        const allowed = !winner && clock.time < deadline;
        r.equal(
          "move CAS requires current revision, owner and deadline",
          steps,
          result.ok
            ? [result.subject.revision, result.subject.data.worker]
            : result,
          allowed ? [2, worker] : conflict,
        );
        if (allowed) winner = worker;
      }
    }
    const subject = await readSubject(peer, id);
    const receipt = await readReceipt(second.db, receiptId);
    r.equal(
      "move and receipt agree across workers",
      steps,
      [subject.state, subject.revision, subject.data.worker, receipt.status],
      winner
        ? ["interrupted", 2, winner, "interrupted"]
        : ["running", 1, undefined, "running"],
    );
    r.count("guarded move schedules");
  }
  const subjectId = "mismatch";
  await running(store, subjectId);
  const valid = {
    subjectId,
    from: "running",
    to: "failed",
    expectedRevision: 1,
    expectedOwner: "A",
  };
  for (const mismatch of [
    { expectedRevision: 0 },
    { expectedOwner: "B" },
    { expectedOwner: undefined },
  ]) {
    r.equal(
      "stale move cannot supersede owner",
      [dialect, JSON.stringify(mismatch)],
      await peer.moveSubject({ ...valid, ...mismatch }),
      conflict,
    );
  }
  const pending = pausedRead(first.db, clock, valid);
  await pending.ready;
  clock.time += 2;
  const takeover = await peer.leaseAcquire(subjectId, "B");
  pending.resume();
  r.equal(
    "takeover between read and CAS",
    [dialect, "read A", "B takes over", "CAS A"],
    [takeover.ok, await pending.result, await store.leaseHolder(subjectId)],
    [true, conflict, "B"],
  );
}

async function fences(r, { dialect, first, second, clock }) {
  const scopeGuard = await compileManifestScopeGuard({
    scopes: ["TAG_WRITE"],
    allowedOperations: ["tags.create"],
  });
  const origins = {
    api: "https://api.example",
    reports: "https://reports.example",
  };
  for (const [cause, reason] of [
    ["live", undefined],
    ["inactive", "installation-removed"],
    ["uninstalled", "installation-removed"],
    ["deadline", "lost-lease"],
    ["expired", "lost-lease"],
    ["takeover", "lost-lease"],
    ["expiry during read", "lost-lease"],
  ]) {
    const subjectId = "fence-" + cause;
    const statements = [];
    let watching = false,
      sends = 0;
    const db = first.db;
    const runner = createJobRunner(
      {
        ...db,
        async run(query) {
          const result = await db.run(query);
          if (watching) {
            statements.push(query.sql);
            if (cause === "expiry during read") clock.time++;
          }
          return result;
        },
        atomic(queries) {
          if (watching) statements.push(...queries.map((query) => query.sql));
          return db.atomic(queries);
        },
      },
      options(clock),
    );
    await first.installations.save(installation("fixture", clock.time++));
    await create(runner.store, subjectId);
    const outcome = await runner.executeOnce(
      makeJob(subjectId, async ({ writeFence }) => {
        if (cause === "inactive")
          await second.installations.setStatus("W", "X", "INACTIVE");
        if (cause === "uninstalled") await second.installations.delete(ids);
        if (cause === "deadline") clock.time++;
        if (cause === "expired" || cause === "takeover") clock.time += 2;
        if (cause === "takeover") {
          const successor = createJobStore(second.db, options(clock));
          const taken = await successor.leaseAcquire(subjectId, "B");
          r.equal("successor acquired", [dialect, cause], taken.ok, true);
        }
        const send = createBridgeGuard({
          workspaceId: ids.workspaceId,
          origins,
          scopeGuard,
          writeFence,
          fetch: async () => {
            sends++;
            return new Response(null, { status: 204 });
          },
        });
        watching = true;
        try {
          await send(origins.api + "/workspaces/W/tags", { method: "POST" });
        } finally {
          watching = false;
        }
      }),
    );
    r.equal(
      "one read before external write",
      [dialect, cause],
      statements.map((query) => query.trim().split(/\s+/)[0]),
      ["SELECT"],
    );
    r.equal(
      "inactive, absent or lapsed worker cannot write",
      [dialect, cause],
      [outcome.status, outcome.reason, sends],
      reason ? ["interrupted", reason, 0] : ["succeeded", undefined, 1],
    );
    await runner.shutdown();
    r.count("write fence cases");
  }
}

async function repairs(r, { dialect, first, second, clock }) {
  const a = createJobStore(first.db, options(clock));
  const b = createJobRunner(second.db, options(clock));
  for (const entry of ["startup", "subject", "receipt", "concurrent sweeps"]) {
    const id = "repair-" + entry;
    const { receiptId } = await running(a, id);
    const steps = [dialect, entry];
    clock.time++;
    r.equal(
      "no repair at equality",
      steps,
      [await b.repairInterrupted(), (await b.store.getSubject(id)).status],
      [0, "running"],
    );
    clock.time++;
    if (entry === "startup") {
      r.equal(
        "startup sweep repairs once",
        steps,
        [await b.repairInterrupted(), await b.repairInterrupted()],
        [1, 0],
      );
    } else if (entry === "concurrent sweeps") {
      const counts = await Promise.all([
        a.repairInterrupted(),
        b.repairInterrupted(),
      ]);
      r.equal("one repair winner", steps, counts.sort(), [0, 1]);
    } else if (entry === "subject") await b.store.getSubject(id);
    else await b.store.getReceipt(receiptId);
    const subject = await readSubject(a, id);
    const receipt = await readReceipt(first.db, receiptId);
    r.equal(
      "repair persists interruption on both records",
      steps,
      [
        subject.state,
        subject.revision,
        receipt.status,
        receipt.finishedAt,
        await a.leaseHolder(id),
      ],
      ["interrupted", 2, "interrupted", clock.time, undefined],
    );
    const result = await b.executeOnce(makeJob(id, () => "next"));
    r.equal(
      "repaired subject resumes",
      steps,
      [result.status, (await a.getSubject(id)).revision],
      ["succeeded", 4],
    );
    r.count("repair cases");
  }
  await b.shutdown();
}

export async function run(r) {
  await forEachStore(
    r,
    async (pair) => {
      await migrateJobs(pair.first.db, { now: pair.clock.now });
      for (const check of [
        leaseSchedules,
        moveSchedules,
        fences,
        repairs,
        ledger,
        draining,
      ]) {
        await pair.first.installations.save(installation());
        await check(r, pair);
        await pair.second.installations.delete(ids);
      }
    },
    { memory: false },
  );
}

async function waitForPause(start, pause) {
  if (start.status !== "started") throw Error("Job refused: " + start.reason);
  return Promise.race([
    pause.promise,
    start.completion.then((result) => {
      throw Error("Job ended before pause: " + result.status);
    }),
  ]);
}

async function ledgerHistory(r, pair, phase, readback, resumeFirst) {
  const { first, second, clock, dialect } = pair;
  const subjectId = [phase, readback, resumeFirst].join("-");
  const steps = [
    dialect,
    phase,
    "repair B",
    readback,
    resumeFirst ? "A then B" : "B then A",
  ];
  const pause = deferred(),
    resume = deferred();
  const sends = [],
    searches = [];
  const b = createJobRunner(second.db, options(clock));
  const a = createJobRunner(
    {
      ...first.db,
      async run(query) {
        const rows = await first.db.run(query);
        const row = rows[0];
        if (
          row?.row_key === "item" &&
          (row.attempt === phase ||
            (phase === "uncertain" && row.status === "possibly-committed"))
        ) {
          pause.resolve();
          await resume.promise;
        }
        return rows;
      },
    },
    options(clock),
  );
  await create(a.store, subjectId);
  const rowKey = "item";
  const observeSend = async (marker) => {
    const row = await b.store.getRow(subjectId, rowKey);
    sends.push(marker);
    r.equal(
      "pending sent persisted before callback",
      steps,
      [row?.marker, row?.status, row?.attempt],
      [marker, "pending", "sent"],
    );
  };
  const start = await a.start(
    makeJob(subjectId, ({ processRow }) =>
      processRow({
        rowKey,
        marker: "original",
        async send(marker) {
          await observeSend(marker);
          if (phase === "sending") {
            pause.resolve();
            await resume.promise;
            return { status: "created", targetId: "late" };
          }
          return { status: "possibly-committed", cause: "timeout" };
        },
      }),
    ),
  );
  try {
    await waitForPause(start, pause);
    const saved = await b.store.getRow(subjectId, rowKey);
    r.equal(
      "crash marker and attempt",
      steps,
      [saved.status, saved.attempt, saved.marker],
      phase === "uncertain"
        ? ["possibly-committed", undefined, "original"]
        : ["pending", phase === "unsent" ? "unsent" : "sent", "original"],
    );
    clock.time += 2;
    r.equal(
      "successor repairs crashed run",
      steps,
      await b.repairInterrupted(),
      1,
    );
    if (resumeFirst) {
      resume.resolve();
      await start.completion;
    }
    const item = {
      rowKey,
      marker: "replacement",
      async send(marker) {
        await observeSend(marker);
        return { status: "created", targetId: "new" };
      },
      readBack:
        readback === "none"
          ? undefined
          : (marker) => {
              searches.push(marker);
              if (readback === "throws") throw Error("read unavailable");
              return {
                status: readback,
                value: { id: "found" },
                reason: "unavailable",
              };
            },
    };
    const restart = () =>
      b.executeOnce(
        makeJob(subjectId, async ({ processRow }) => {
          const [one, two] = await Promise.all([
            processRow(item),
            processRow(item),
          ]);
          r.equal("duplicates share one outcome", steps, one, two);
          return one;
        }),
      );
    const attempt = await restart();
    resume.resolve();
    const old = await start.completion;
    r.equal(
      "late worker cannot settle successor",
      steps,
      [old.status, old.reason],
      ["interrupted", "lost-lease"],
    );
    const retry = await restart();
    const final = await a.store.getRow(subjectId, rowKey);
    const safe = phase === "unsent";
    const state =
      safe || readback === "found"
        ? "created"
        : readback === "absent"
          ? "refused"
          : "possibly-committed";
    const marker = safe ? "replacement" : "original";
    const targetId = safe ? "new" : readback === "found" ? "found" : undefined;
    for (const row of [attempt.result, retry.result, final]) {
      r.equal(
        "durable row resolution",
        steps,
        [row?.status, row?.marker, row?.targetId],
        [state, marker, targetId],
      );
    }
    r.equal(
      "only unsent rows dispatch on restart",
      steps,
      sends,
      safe ? ["replacement"] : phase === "sent" ? [] : ["original"],
    );
    const reads =
      safe || readback === "none" ? 0 : state === "possibly-committed" ? 2 : 1;
    r.equal(
      "uncertain rows search only by the stored marker",
      steps,
      searches,
      Array(reads).fill("original"),
    );
    r.count("row recovery schedules");
  } finally {
    resume.resolve();
    await start.completion;
    await Promise.all([a.shutdown(), b.shutdown()]);
  }
}

async function ledger(r, pair) {
  for (const phase of ["unsent", "sent", "sending", "uncertain"])
    for (const readback of ["none", "found", "absent", "unreadable", "throws"])
      for (const resumeFirst of [false, true])
        await ledgerHistory(r, pair, phase, readback, resumeFirst);
}

async function draining(r, { dialect, first, second, clock }) {
  const peer = createJobStore(second.db, options(clock));
  for (const graceful of [true, false]) {
    const subjectId = graceful ? "graceful" : "deadline";
    const steps = [dialect, subjectId, "shutdown while running"];
    const pause = deferred(),
      resume = deferred();
    const runner = createJobRunner(first.db, {
      ...options(clock),
      shutdownWaitMs: graceful ? 5000 : 0,
    });
    await create(runner.store, subjectId);
    const start = await runner.start(
      makeJob(subjectId, (ctx) => {
        pause.resolve(ctx);
        return resume.promise;
      }),
    );
    try {
      const ctx = await waitForPause(start, pause);
      const stopping = runner.shutdown();
      r.equal("shutdown enters draining", steps, runner.lifecycle, "draining");
      const next = await runner.start(makeJob(subjectId, () => "unexpected"));
      const fence = await ctx.writeFence().then(
        () => "allowed",
        (error) => error.reason,
      );
      r.equal(
        "drain rejects admissions and external writes",
        steps,
        [next.status, next.reason, fence],
        ["refused", "shutting-down", "shutting-down"],
      );
      if (graceful) resume.resolve("finished");
      await stopping;
      const completion = await start.completion;
      const receipt = await readReceipt(second.db, start.receiptId);
      const expected = graceful ? "succeeded" : "interrupted";
      r.equal(
        "shutdown drains or interrupts and releases",
        steps,
        [
          runner.lifecycle,
          completion.status,
          receipt.status,
          await peer.leaseHolder(subjectId),
        ],
        ["stopped", expected, expected, undefined],
      );
      r.count("shutdown schedules");
    } finally {
      resume.resolve();
      await runner.shutdown();
      await start.completion;
    }
  }

  const pause = deferred(),
    resume = deferred();
  let calls = 0;
  const runner = createJobRunner(
    {
      ...first.db,
      async atomic(queries) {
        const results = await first.db.atomic(queries);
        if (
          queries.some((query) =>
            query.sql.includes("INSERT INTO clockify_job_receipts"),
          )
        ) {
          pause.resolve();
          await resume.promise;
        }
        return results;
      },
    },
    options(clock),
  );
  const id = "admitting";
  await create(runner.store, id);
  const starting = runner.start(makeJob(id, () => ++calls));
  await Promise.race([pause.promise, starting]);
  try {
    await runner.shutdown();
  } finally {
    resume.resolve();
  }
  const result = await starting;
  r.equal(
    "shutdown during admission leaves no live work",
    [dialect, "persist start", "shutdown", "resume admission"],
    [
      result.status,
      result.reason,
      calls,
      (await readSubject(peer, id)).state,
      await peer.leaseHolder(id),
    ],
    ["refused", "shutting-down", 0, "interrupted", undefined],
  );
  r.count("shutdown schedules");
}
