import { deferred, schedules, source } from "./harness.mjs";
import { forEachStore, ids, installation } from "./databases.mjs";

const {
  JobRepairPendingError,
  createJobRunner,
  createJobStore,
  migrateJobs,
  STANDARD_JOB_STATES,
  defineJobStates,
} = source("jobs/index");
const { beginRun, readReceipt } = source("jobs/receipts");
const { sql } = source("stores/sql");
const { readSubject } = source("jobs/subjects");
const { createBridgeGuard, compileManifestScopeGuard } =
  source("clockify115/guard");
const { addon: policy } = source("generated/behavior-policy");

const LEASE_MS = 1;
/**
 * A worker that takes a row over from a sender that recorded no answer searches for it only from
 * this long after that sender's lease began: the lease, then the limit of one attempt. Until then
 * the first send may still land.
 */
const OLD_SEND_MS = LEASE_MS + policy.deadline;

const options = (clock) => ({
  now: clock.now,
  autoRenew: false,
  leaseMs: LEASE_MS,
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
          ? !owner || deadline <= clock.time
          : owner === worker && deadline > clock.time;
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

async function delayedRenewals(r, { dialect, first, second, clock }) {
  const peer = createJobStore(second.db, options(clock));
  const subject = await create(peer, "extend");
  const at = clock.time;
  const acquired = await peer.leaseAcquire(subject, "A", 2);
  clock.time++;
  const extended = await peer.leaseRenew(subject, "A", 2);
  clock.time++;
  const holder = await peer.leaseHolder(subject);
  const protectedSlot = await peer.leaseAcquire(subject, "B", 2);
  clock.time++;
  const expired = await peer.leaseRenew(subject, "A", 2);
  const takeover = await peer.leaseAcquire(subject, "B", 2);
  r.equal(
    "TTL two renewal extends once and expires at three",
    [dialect, "acquire 0", "renew 1", "compete 2", "renew and take over 3"],
    [
      acquired.ok,
      extended.ok,
      holder,
      protectedSlot.reason,
      clock.time - at,
      expired.reason,
      takeover.ok,
      await peer.leaseHolder(subject),
    ],
    [true, true, "A", "already-running", 3, "lost-lease", true, "B"],
  );
  for (const side of ["before", "after"]) {
    for (const delay of [1, 2]) {
      const id = "renew-" + side + delay;
      const ref = await create(peer, id);
      const dispatch = async (operation) => {
        if (side === "before") clock.time += delay;
        const result = await operation();
        if (side === "after") clock.time += delay;
        return result;
      };
      const renews = (s) => s.sql.startsWith("UPDATE clockify_job_leases");
      const slow = createJobStore(
        {
          ...first.db,
          run: (s) =>
            renews(s) ? dispatch(() => first.db.run(s)) : first.db.run(s),
        },
        options(clock),
      );
      const claim = await peer.leaseAcquire(ref, "A", 10);
      clock.time += 9;
      const renewal = await slow.leaseRenew(ref, "A", 10);
      const persisted = await second.db.run(
        sql(
          "SELECT owner, expires_at FROM clockify_job_leases WHERE subject_id = ?",
          [id],
        ),
      );
      r.equal(
        "late SQL cannot revive the incumbent job lease",
        [dialect, side + " SQL", "delay " + delay],
        [
          claim.ok,
          renewal,
          persisted,
          await peer.leaseHolder(ref),
          (await peer.leaseAcquire(ref, "B", 2)).ok,
        ],
        [true, { ok: false, reason: "lost-lease" }, [], undefined, true],
      );
      r.count("delayed renewals");
    }
  }
}

async function delayedReleases(r, { dialect, first, second, clock }) {
  const peer = createJobStore(second.db, options(clock));
  for (const stage of ["queue", "read", "delete"]) {
    const ref = await create(peer, "release-" + stage);
    await peer.leaseAcquire(ref, "A", 2);
    clock.time++;
    const owner = stage === "queue" ? "B" : "A";
    let replaced = false;
    const reacquire = async () => {
      clock.time++;
      replaced = (await peer.leaseAcquire(ref, owner, 2)).ok;
    };
    const slow = createJobStore(
      {
        ...first.db,
        async run(statement) {
          if (
            (stage === "queue" && statement.sql.startsWith("SELECT")) ||
            (stage === "delete" && statement.sql.startsWith("DELETE"))
          )
            await reacquire();
          const rows = await first.db.run(statement);
          if (stage === "read" && statement.sql.startsWith("SELECT"))
            await reacquire();
          return rows;
        },
      },
      options(clock),
    );
    const released = await slow.leaseRelease(
      stage === "read" ? ref : ref.id,
      "A",
    );
    r.equal(
      stage === "queue"
        ? "distinct owners protect a replacement before the first release read"
        : "a queued release cannot delete a new lease with the same owner",
      [dialect, "release at 1", "stall " + stage, "reacquire at 2"],
      [replaced, released.reason, await peer.leaseHolder(ref)],
      [true, "lost-lease", owner],
    );
    r.count("delayed releases");
  }
}

async function renewalInterleavings(r, { dialect, first, second, clock }) {
  const { jobFence } = source("jobs/fence");
  const peer = createJobStore(second.db, { ...options(clock), leaseMs: 10 });
  for (const phase of ["read", "promotion"]) {
    for (const owner of ["A", "B"]) {
      const id = "stalled-" + phase + owner;
      const run = await running(peer, id);
      const fence = jobFence(peer, run, () => undefined);
      const steps = [
        dialect,
        phase + " reply delayed",
        owner + " takes over",
        "cleanup",
      ];
      const deadline = clock.time + 10;
      const slow = createJobStore(
        {
          ...first.db,
          async run(statement) {
            const result = await first.db.run(statement);
            if (
              statement.sql.startsWith(phase === "read" ? "SELECT" : "UPDATE")
            ) {
              clock.time += 2;
              const [row] = await second.db.run(
                sql(
                  "SELECT expires_at, confirmed_until FROM clockify_job_leases WHERE subject_id = ?",
                  [id],
                ),
              );
              r.equal(
                "an unconfirmed job deadline cannot fence a write or prevent takeover",
                steps,
                [
                  Number(row.expires_at),
                  Number(row.confirmed_until),
                  await peer.leaseHolder(id),
                  await fence().catch((error) => error.reason),
                  (await peer.leaseAcquire(id, owner, 8)).ok,
                ],
                [deadline, deadline, undefined, "lost-lease", true],
              );
            }
            return result;
          },
        },
        options(clock),
      );
      clock.time += 9;
      const renewal = await slow.leaseRenew(id, "A", 10);
      r.equal(
        "late cleanup preserves a fresh token even at the same owner and expiry",
        steps,
        [renewal.reason, await peer.leaseHolder(id)],
        ["lost-lease", owner],
      );
      r.count("contested renewals");
    }
  }

  const granted = await create(peer, "confirmed");
  await peer.leaseAcquire(granted, "A", 10);
  clock.time += 9;
  let visible;
  const delayed = createJobStore(
    {
      ...first.db,
      async run(statement) {
        const result = await first.db.run(statement);
        if (
          statement.sql.startsWith("UPDATE clockify_job_leases SET expires_at")
        ) {
          clock.time += 2;
          visible = await peer.leaseHolder(granted);
        }
        return result;
      },
    },
    options(clock),
  );
  const grant = await delayed.leaseRenew(granted, "A", 10);
  r.equal(
    "a timely confirmation and a peer's observed grant agree after a delayed publication reply",
    [dialect, "confirm at 9", "publish", "peer reads at 11", "deliver reply"],
    [visible, grant.ok, await peer.leaseHolder(granted)],
    ["A", true, "A"],
  );

  const subject = await create(peer, "no-incumbent");
  const slow = createJobStore(
    {
      ...first.db,
      async run(statement) {
        const result = await first.db.run(statement);
        if (statement.sql.startsWith("SELECT"))
          await peer.leaseAcquire(subject, "A", 5);
        return result;
      },
    },
    options(clock),
  );
  const renewal = await slow.leaseRenew(subject, "A", 10);
  const holder = await peer.leaseHolder(subject);
  clock.time += 5;
  r.equal(
    "a renewal with no incumbent leaves a concurrent insert alone",
    [dialect, "read empty", "insert A for five ticks", "finish renewal"],
    [renewal.reason, holder, await peer.leaseHolder(subject)],
    ["lost-lease", "A", undefined],
  );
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
  for (const entry of [
    "startup",
    "subject",
    "receipt",
    "concurrent sweeps",
    "live replacement",
  ]) {
    const id = "repair-" + entry;
    const { receiptId } = await running(a, id);
    const steps = [dialect, entry];
    r.equal(
      "no early repair",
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
    } else if (entry === "live replacement") {
      const pending = (error) => error instanceof JobRepairPendingError;
      r.equal(
        "read repair defers to a live replacement without reporting the old owner",
        steps,
        [
          (await a.leaseAcquire(id, "B")).ok,
          await b.store.getSubject(id).catch(pending),
          await b.store.getReceipt(receiptId).catch(pending),
          (await b.start(makeJob(id, () => "unexpected"))).reason,
          await b.repairInterrupted(),
          await a.leaseHolder(id),
          (await readReceipt(first.db, receiptId)).status,
          (await a.leaseRelease(id, "B")).ok,
          await b.repairInterrupted(),
        ],
        [true, true, true, "already-running", 0, "B", "running", true, 1],
      );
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
        delayedRenewals,
        delayedReleases,
        renewalInterleavings,
        generations,
        moveSchedules,
        fences,
        repairs,
        orphans,
        openSlots,
        ledger,
        rowBounds,
        draining,
        stoppedRenewals,
        releaseDuringRenewal,
        blockedShutdown,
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
  const leased = clock.time;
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
    if (phase === "sent" || phase === "sending") {
      clock.time = leased + OLD_SEND_MS - 1;
      const early = (await restart()).result;
      r.equal(
        "a takeover does not search while the old send can land",
        steps,
        [early?.status, early?.marker, early?.reason, searches],
        ["possibly-committed", "original", "sent", []],
      );
      clock.time++;
    }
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
      safe || readback === "found" ? "created" : "possibly-committed";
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
  // A handler that asks the fence during the drain and catches the refusal has not done all its work.
  for (const [subjectId, graceful, asks] of [
    ["graceful", true, false],
    ["caught", true, true],
    ["deadline", false, true],
  ]) {
    const steps = [dialect, subjectId, "shutdown while running"];
    const pause = deferred(),
      resume = deferred();
    const runner = createJobRunner(first.db, {
      ...options(clock),
      shutdownWaitMs: graceful ? 5000 : 240,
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
      r.equal(
        "shutdown callers share one drain",
        steps,
        runner.shutdown() === stopping,
        true,
      );
      r.equal("shutdown enters draining", steps, runner.lifecycle, "draining");
      const next = await runner.start(makeJob(subjectId, () => "unexpected"));
      r.equal(
        "drain rejects admissions",
        steps,
        [next.status, next.reason],
        ["refused", "shutting-down"],
      );
      if (asks)
        r.equal(
          "drain rejects external writes",
          steps,
          await ctx.writeFence().then(
            () => "allowed",
            (error) => error.reason,
          ),
          "shutting-down",
        );
      if (graceful) resume.resolve("finished");
      await stopping;
      const completion = await start.completion;
      const receipt = await readReceipt(second.db, start.receiptId);
      const expected = graceful && !asks ? "succeeded" : "interrupted";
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

  for (const phase of ["lease", "before batch", "after batch", "timeout"]) {
    const pause = deferred(),
      resume = deferred();
    const stall = async () => {
      pause.resolve();
      await resume.promise;
    };
    let calls = 0,
      releases = 0;
    const id = "admitting-" + phase;
    const runner = createJobRunner(
      {
        ...first.db,
        async run(query) {
          if (query.sql.startsWith("DELETE FROM clockify_job_leases"))
            releases++;
          const rows = await first.db.run(query);
          if (
            phase === "lease" &&
            query.sql.startsWith("INSERT INTO clockify_job_leases")
          )
            await stall();
          return rows;
        },
        async atomic(queries) {
          if (
            !queries.some((query) =>
              query.sql.includes("INSERT INTO clockify_job_receipts"),
            )
          )
            return first.db.atomic(queries);
          if (phase === "before batch" || phase === "timeout") await stall();
          const results = await first.db.atomic(queries);
          if (phase === "after batch") await stall();
          return results;
        },
      },
      { ...options(clock), shutdownWaitMs: phase === "timeout" ? 10 : 1000 },
    );
    const createNew = phase !== "lease";
    if (!createNew) await create(runner.store, id);
    const starting = runner.start({
      ...makeJob(id, () => ++calls),
      create: createNew ? ids : undefined,
    });
    await Promise.race([pause.promise, starting]);
    const stopping = runner.shutdown();
    const steps = [dialect, phase, "request shutdown", "resume admission"];
    let expired;
    try {
      if (phase === "timeout") {
        expired = await stopping.catch((error) => error);
        r.equal(
          "admission deadline never signals safe closure",
          steps,
          [expired?.name, expired?.settled instanceof Promise, releases],
          ["JobAdmissionTimeoutError", true, 0],
        );
      } else {
        await new Promise((resolve) => setImmediate(resolve));
        r.equal(
          "shutdown cancels immediately without racing a pending admission",
          steps,
          [runner.lifecycle, releases, calls],
          ["draining", 0, 0],
        );
      }
    } finally {
      resume.resolve();
    }
    await (expired ? expired.settled : stopping);
    const subject = await readSubject(peer, id);
    const receipts = await second.db.run(
      sql("SELECT status FROM clockify_job_receipts WHERE subject_id = ?", [
        id,
      ]),
    );
    const result = await starting;
    r.equal(
      "shutdown during admission leaves no live work",
      steps,
      [
        result.status,
        result.reason,
        calls,
        releases,
        subject.state,
        subject.status,
        receipts.map((r) => r.status),
        await peer.leaseHolder(id),
      ],
      [
        "refused",
        "shutting-down",
        0,
        1,
        createNew ? "interrupted" : "idle",
        "unowned",
        createNew ? ["interrupted"] : [],
        undefined,
      ],
    );
    r.count("shutdown schedules");
  }
}

async function generations(r, { dialect, first, second, clock }) {
  const states = defineJobStates({
    ...STANDARD_JOB_STATES,
    moves: { ...STANDARD_JOB_STATES.moves, idle: ["idle", "running"] },
  });
  const peer = createJobStore(second.db, { ...options(clock), states });
  for (const step of ["move", "acquire", "begin", "finish"]) {
    const id = "aba-" + step;
    const steps = [dialect, step, "delete", "reinstall", "replace", "resume"];
    const old = await create(peer, id);
    const wait = deferred(),
      resume = deferred();
    const stop = async () => {
      wait.resolve();
      await resume.promise;
    };
    const actor = createJobRunner(
      {
        ...first.db,
        async run(statement) {
          if (
            (step === "move" &&
              statement.sql.startsWith("UPDATE clockify_job_subjects")) ||
            (step === "acquire" &&
              statement.sql.startsWith("INSERT INTO clockify_job_leases"))
          )
            await stop();
          return first.db.run(statement);
        },
        async atomic(items) {
          if (
            (step === "begin" &&
              items.some((x) =>
                x.sql.startsWith("INSERT INTO clockify_job_receipts"),
              )) ||
            (step === "finish" &&
              items.some((x) =>
                x.sql.startsWith("UPDATE clockify_job_receipts"),
              ))
          )
            await stop();
          return first.db.atomic(items);
        },
      },
      { ...options(clock), states },
    );
    let calls = 0;
    const result =
      step === "move"
        ? actor.store.moveSubject({
            subjectId: id,
            from: "idle",
            to: "idle",
            expectedRevision: 0,
            data: "stale",
          })
        : actor.executeOnce(makeJob(id, () => ++calls));
    try {
      await Promise.race([wait.promise, result]);
      await second.installations.delete(ids);
      await second.installations.save(installation("replacement"));
      const fresh = await create(peer, id);
      resume.resolve();
      const outcome = await result;
      r.equal(
        "reinstall rejects stale mutations at every job stage",
        steps,
        [
          fresh.generation !== old.generation,
          fresh.createdAt === old.createdAt,
          outcome.ok ?? outcome.status,
          calls,
          await peer.getSubject(id),
          await peer.leaseHolder(fresh),
        ],
        [
          true,
          true,
          step === "move"
            ? false
            : step === "finish"
              ? "interrupted"
              : "refused",
          step === "finish" ? 1 : 0,
          fresh,
          undefined,
        ],
      );
      const acquire = await peer.leaseAcquire(fresh, "A");
      r.equal(
        "even a reused owner cannot renew or release a replacement",
        steps,
        [
          acquire.ok,
          (await peer.leaseRenew(old, "A")).ok,
          (await peer.leaseRelease(old, "A")).ok,
          await peer.leaseHolder(old),
          await peer.leaseHolder(fresh),
        ],
        [true, false, false, undefined, "A"],
      );
      r.count("reinstall schedules");
    } finally {
      resume.resolve();
      await actor.shutdown();
    }
  }
}

async function orphans(r, { dialect, first, second, clock }) {
  const a = createJobStore(first.db, options(clock));
  const b = createJobStore(second.db, options(clock));
  for (const mode of ["read", "sweep", "new-lease"]) {
    const id = "orphan-" + mode;
    const { receiptId } = await running(a, id);
    await second.db.run(
      sql(
        "UPDATE clockify_job_subjects SET running_owner=NULL,state='succeeded',revision=2 WHERE id=?",
        [id],
      ),
    );
    const current = await readSubject(b, id);
    clock.time++;
    if (mode === "new-lease") {
      r.equal(
        "new owner takes a lease before orphan repair",
        [dialect],
        await b.leaseAcquire(current, "new"),
        { ok: true },
      );
    }
    if (mode === "read") await a.getReceipt(receiptId);
    else await b.repairInterrupted();
    r.equal(
      "orphan repair only closes the stale receipt",
      [dialect, mode],
      [
        (await readReceipt(first.db, receiptId)).status,
        await readSubject(a, id),
        await b.repairInterrupted(),
      ],
      ["interrupted", current, 0],
    );
    r.count("orphan schedules");
  }
  const id = "ownerless";
  await create(a, id);
  r.equal(
    "only runner admission can enter a running state",
    [dialect, "move"],
    await a.moveSubject({
      subjectId: id,
      from: "idle",
      to: "running",
      expectedRevision: 0,
    }),
    { ok: false, reason: "invalid-transition" },
  );
  for (const outcome of ["succeeded", "failed", "interrupted"]) {
    let accepted = true;
    try {
      defineJobStates({
        ...STANDARD_JOB_STATES,
        oneOpenPerWorkspace: true,
        open: ["idle", outcome],
      });
    } catch {
      accepted = false;
    }
    r.equal(
      "limited jobs cannot reclaim an open slot after running",
      [dialect, outcome],
      accepted,
      false,
    );
  }
}

async function openSlots(r, { dialect, first, second, clock }) {
  const states = defineJobStates({
    ...STANDARD_JOB_STATES,
    oneOpenPerWorkspace: true,
    moves: { ...STANDARD_JOB_STATES.moves, succeeded: ["running", "idle"] },
  });
  const settings = { ...options(clock), states, leaseMs: 2 };
  const crashed = createJobStore(first.db, settings);
  const peer = createJobRunner(second.db, settings);
  const finish = async (subjectId) => {
    const started = await peer.start({
      subjectId,
      kind: "run",
      create: ids,
      run: () => 1,
    });
    return started.status === "started"
      ? (await started.completion).status
      : started.reason;
  };
  const attempts = {
    start: () => finish("slot-next"),
    creation: async () => {
      const made = await peer.store.createSubject({
        ...ids,
        id: "slot-next",
        kind: "run",
      });
      return made.ok ? made.subject.state : made.reason;
    },
    move: async (done) => {
      const moved = await peer.store.moveSubject({
        subjectId: "slot-done",
        from: "succeeded",
        to: "idle",
        expectedRevision: done.revision,
      });
      return moved.ok ? moved.subject.state : moved.reason;
    },
  };
  for (const [entry, attempt] of Object.entries(attempts)) {
    for (let elapsed = 0; elapsed <= settings.leaseMs + 1; elapsed++) {
      if (entry === "move") await finish("slot-done");
      const done = await peer.store.getSubject("slot-done");
      const { receiptId } = await running(crashed, "slot-stuck");
      clock.time += elapsed;
      const expired = elapsed >= settings.leaseMs;
      r.equal(
        "a crashed run holds an open slot only while its lease is confirmed",
        [dialect, entry, elapsed],
        [await attempt(done), (await readReceipt(first.db, receiptId)).status],
        [
          expired
            ? entry === "start"
              ? "succeeded"
              : "idle"
            : "open-subject-exists",
          expired ? "interrupted" : "running",
        ],
      );
      r.count("open slot schedules");
      await second.db.atomic(
        ["clockify_job_leases", "clockify_job_receipts"]
          .map((table) =>
            sql(`DELETE FROM ${table} WHERE subject_id LIKE 'slot-%'`),
          )
          .concat(
            sql("DELETE FROM clockify_job_subjects WHERE id LIKE 'slot-%'"),
          ),
      );
    }
  }
  await peer.shutdown();
}

async function rowBounds(r, { dialect, first, second, clock }) {
  const limit = 2;
  const runner = createJobRunner(first.db, {
    ...options(clock),
    maxConcurrentRows: limit,
    maxQueuedRows: 2,
  });
  const id = "limited";
  await create(runner.store, id);
  const full = deferred(),
    resume = deferred();
  let active = 0,
    peak = 0,
    total = 0;
  const item = (key) => ({
    rowKey: key,
    marker: key,
    async send() {
      total++;
      peak = Math.max(peak, ++active);
      if (active === limit) full.resolve();
      await resume.promise;
      active--;
      return { status: "created", value: key };
    },
  });
  const admitted = await runner.start(
    makeJob(id, ({ processRow }) =>
      Promise.allSettled(
        ["a", "b", "c", "d", "d", "e"].map((k) => processRow(item(k))),
      ).then((values) => values.map((v) => v.status)),
    ),
  );
  try {
    await waitForPause(admitted, full);
  } finally {
    resume.resolve();
  }
  const completed = await admitted.completion;
  r.equal(
    "bounded active rows, queue and duplicate coalescing",
    [dialect, "6 submissions"],
    [total, peak, completed.result],
    [
      4,
      2,
      [
        "fulfilled",
        "fulfilled",
        "fulfilled",
        "fulfilled",
        "fulfilled",
        "rejected",
      ],
    ],
  );
  const started = deferred(),
    land = deferred();
  const at = clock.time;
  let sends = 0,
    landed = false;
  const late = {
    rowKey: "late",
    marker: "stored",
    async send() {
      sends++;
      started.resolve();
      await land.promise;
      landed = true;
      return { status: "created", value: "late-id" };
    },
  };
  const a = await runner.start(makeJob(id, (ctx) => ctx.processRow(late)));
  const worker = createJobRunner(second.db, options(clock));
  const reads = [];
  const recover = async () =>
    (
      await worker.executeOnce(
        makeJob(id, (ctx) =>
          ctx.processRow({
            ...late,
            marker: "new",
            settlementMs: 2,
            readBack(marker, row) {
              reads.push([marker, row.updatedAt, clock.time]);
              return landed
                ? { status: "found", value: "late-id" }
                : { status: "absent" };
            },
          }),
        ),
      )
    ).result;
  try {
    await waitForPause(a, started);
    clock.time++;
    const early = await recover();
    clock.time = at + OLD_SEND_MS - 1;
    const waiting = await recover();
    clock.time++;
    const absent = await recover();
    land.resolve();
    await a.completion;
    const found = await recover();
    const retained = await recover();
    r.equal(
      "late success survives an empty search after settlement",
      [
        dialect,
        "send",
        "repair",
        "unsettled",
        "old send",
        "absent",
        "land",
        "found",
      ],
      [
        sends,
        reads,
        [early.status, early.reason],
        [waiting.status, waiting.reason],
        [absent.status, absent.reason],
        found.targetId,
        retained.targetId,
      ],
      [
        1,
        [
          ["stored", at, at + OLD_SEND_MS],
          ["stored", at, at + OLD_SEND_MS],
        ],
        ["possibly-committed", "sent"],
        ["possibly-committed", "sent"],
        ["possibly-committed", "absent"],
        "late-id",
        "late-id",
      ],
    );
    r.count("late write schedules");
  } finally {
    land.resolve();
    await Promise.all([runner.shutdown(), worker.shutdown()]);
  }
}

async function boundedWait(task, label) {
  let timer;
  try {
    await Promise.race([
      task,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error("Timed out waiting for " + label)),
          2000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function stoppedRenewals(r, { dialect, first, second, clock }) {
  const { renewLease } = source("jobs/lifecycle");
  const peer = createJobStore(second.db, options(clock));
  for (const phase of ["read", "rotation"]) {
    for (const elapsed of [0, 1]) {
      const ref = await create(peer, "stop-" + phase + elapsed);
      await peer.leaseAcquire(ref, "A", 2);
      clock.time++;
      const stopped = deferred();
      const statements = [];
      const db = {
        ...first.db,
        async run(statement) {
          statements.push(statement.sql.split(" ")[0]);
          const result = await first.db.run(statement);
          if (statements.length === (phase === "read" ? 1 : 2)) {
            clock.time += elapsed;
            stop();
            stopped.resolve();
          }
          return result;
        },
      };
      const stop = renewLease({ db, now: clock.now }, ref, "A", 5, 2);
      try {
        await boundedWait(stopped.promise, "suspended renewal");
        await new Promise((resolve) => setImmediate(resolve));
        r.equal(
          "a stopped renewal dispatches no further SQL",
          [dialect, "stop after " + phase, "elapsed " + elapsed],
          statements,
          phase === "read" ? ["SELECT"] : ["SELECT", "UPDATE"],
        );
        const holder = await peer.leaseHolder(ref);
        const renewed = await peer.leaseRenew(ref, "A", 2);
        r.equal(
          "a stopped renewal leaves the incumbent renewable until its original deadline",
          [dialect, "stop after " + phase, "elapsed " + elapsed, "retry"],
          [holder, renewed.ok],
          elapsed === 0 ? ["A", true] : [undefined, false],
        );
        r.count("stopped renewals");
      } finally {
        stop();
      }
    }
  }
}

async function releaseDuringRenewal(r, { dialect, first, second, clock }) {
  const rotating = deferred(),
    read = deferred(),
    rotated = deferred();
  const id = "t1";
  const lease = sql(
    "SELECT acquisition, token FROM clockify_job_leases WHERE subject_id = ?",
    [id],
  );
  let rotation, released;
  const runner = createJobRunner(
    {
      ...first.db,
      async run(statement) {
        if (statement.sql.startsWith("UPDATE clockify_job_leases SET token")) {
          rotating.resolve();
          await read.promise;
          const rows = await first.db.run(statement);
          rotated.resolve();
          return rows;
        }
        const rows = await first.db.run(statement);
        if (
          !rotation &&
          statement.sql.startsWith(
            "SELECT subject_id, generation, acquisition, confirmed_until",
          )
        ) {
          const [before] = await second.db.run(lease);
          read.resolve();
          await boundedWait(rotated.promise, "token rotation");
          const [after] = await second.db.run(lease);
          rotation = [
            before.acquisition !== before.token,
            before.acquisition === after.acquisition,
            before.token !== after.token,
          ];
        }
        if (statement.sql.startsWith("DELETE FROM clockify_job_leases"))
          released = rows[0]?.owner;
        return rows;
      },
    },
    { ...options(clock), leaseMs: 10, autoRenew: true, renewIntervalMs: 5 },
  );
  const steps = [dialect, "finish", "read lease", "rotate token", "delete"];
  try {
    await create(runner.store, id);
    const start = await runner.start(
      makeJob(id, () => boundedWait(rotating.promise, "automatic renewal")),
    );
    if (start.status !== "started") throw Error(start.reason);
    await boundedWait(start.completion, "release during renewal");
    const completion = await start.completion;
    r.equal(
      "automatic renewal rotates only the token during release",
      steps,
      rotation,
      [true, true, true],
    );
    const holder = await runner.store.leaseHolder(id);
    const next = await runner.start(makeJob(id, () => "again"));
    r.equal(
      "completion releases the acquisition for immediate restart",
      [...steps, "restart without a tick"],
      [
        completion.status,
        released === start.owner,
        holder,
        next.status,
        next.reason,
      ],
      ["succeeded", true, undefined, "started", undefined],
    );
    if (next.status === "started") await next.completion;
    r.count("releases during renewal");
  } finally {
    read.resolve();
    await runner.shutdown();
  }
}

async function blockedShutdown(r, { dialect, first, second, clock }) {
  for (const stage of ["receipt", "release"]) {
    const renewed = deferred(),
      stalled = deferred(),
      resume = deferred(),
      released = deferred();
    const releaseStep =
      stage === "receipt"
        ? "SELECT subject_id, generation, acquisition, confirmed_until"
        : "DELETE FROM clockify_job_leases";
    let ticks = 0;
    const runner = createJobRunner(
      {
        ...first.db,
        async atomic(batch) {
          if (
            stage === "receipt" &&
            batch.some((query) =>
              query.sql.startsWith("UPDATE clockify_job_receipts"),
            )
          ) {
            stalled.resolve();
            await resume.promise;
          }
          return first.db.atomic(batch);
        },
        async run(statement) {
          if (
            statement.sql.startsWith("UPDATE clockify_job_leases SET token")
          ) {
            ticks++;
            const rows = await first.db.run(statement);
            if (rows.length) renewed.resolve();
            return rows;
          }
          if (statement.sql.startsWith(releaseStep)) {
            if (stage === "release") {
              stalled.resolve();
              await resume.promise;
            }
            try {
              return await first.db.run(statement);
            } finally {
              released.resolve();
            }
          }
          return first.db.run(statement);
        },
      },
      {
        ...options(clock),
        leaseMs: 10,
        autoRenew: true,
        renewIntervalMs: 5,
        shutdownWaitMs: 40,
      },
    );
    const id = "blocked-" + stage;
    await create(runner.store, id);
    const start = await runner.start(
      makeJob(id, async () => {
        await boundedWait(renewed.promise, "first renewal");
        return 1;
      }),
    );
    await waitForPause(start, stalled);
    const steps = [dialect, "stall " + stage, "shutdown twice"];
    let timer;
    try {
      const stop = runner.shutdown();
      const shared = stop === runner.shutdown();
      const result = await Promise.race([
        Promise.all([stop, start.completion]).then(() => "stopped"),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve("timeout"), 500);
        }),
      ]);
      const before = ticks;
      await new Promise((resolve) => setTimeout(resolve, 20));
      r.equal(
        "hard stop bounds persistence and timer lifetime",
        steps,
        [result, runner.lifecycle, shared, before > 0, before === ticks],
        ["stopped", "stopped", true, true, true],
      );
      clock.time += 10;
      const peer = createJobStore(second.db, options(clock));
      r.equal(
        "next worker repairs unacknowledged completion",
        steps,
        await peer.repairInterrupted(),
        stage === "receipt" ? 1 : 0,
      );
      r.count("stalled shutdown schedules");
    } finally {
      clearTimeout(timer);
      resume.resolve();
      await boundedWait(released.promise, "shutdown cleanup");
    }
  }
}
