import { source, deferred, schedules } from "./harness.mjs";
import { forEachStore, ids, installation } from "./databases.mjs";
const {
  InMemoryClockifyIdempotencyLeaseStore: Store,
  runClockifyIdempotentWebhook: execute,
} = source("clockify/clockify-webhook-idempotency");
const actions = [
  "claim A",
  "claim B",
  "complete A",
  "complete B",
  "release A",
  "release B",
  "tick",
  "size",
];
const profiles = [
  {},
  { completedTtlMs: 2, maxCompletedEntries: 1 },
  { maxCompletedEntries: 0 },
];

async function storeHistory(r, word, profile) {
  let now = 0,
    owner = null,
    until = 0,
    completed = false;
  const store = new Store(() => now, profile);
  const detailed = new Store(() => now, profile);
  for (let i = 0; i < word.length; i++) {
    const [op, worker] = word[i].split(" ");
    if (op === "tick") {
      now++;
      continue;
    }
    const live = until > now;
    let expected, actual;
    if (op === "size") {
      actual = store.size();
      detailed.size();
      expected = Number(live);
    } else if (op === "claim") {
      actual = await store.claim("item", worker, 1);
      expected = !live;
      const state = detailed.claimState("item", worker, 1);
      r.equal(
        "claimState classification",
        word.slice(0, i + 1),
        state,
        live ? (completed ? "completed" : "in_progress") : "acquired",
      );
      if (expected) {
        owner = worker;
        until = now + 1;
        completed = false;
      }
    } else {
      expected = live && !completed && owner === worker;
      actual = await store[op]("item", worker);
      await detailed[op]("item", worker);
      if (expected) {
        completed = op === "complete";
        until =
          completed && profile.maxCompletedEntries !== 0
            ? now + (profile.completedTtlMs ?? Infinity)
            : now;
      }
    }
    r.equal(
      "lease " + op,
      word
        .slice(0, i + 1)
        .map((step, idx) =>
          idx ? step : step + " with retention " + JSON.stringify(profile),
        ),
      actual,
      expected,
    );
  }
  r.count("length-five lease histories");
}

const turn = () => new Promise((resolve) => setImmediate(resolve));
async function wrapperHistory(r, order, outcomes, distinguishInProgress) {
  let now = 0,
    owner = null,
    retained = false;
  const store = new Store(() => now);
  const gates = {},
    entered = {},
    results = {},
    expected = {};
  const steps = [];
  for (const event of order) {
    if (event === "tick") {
      steps.push("tick to lease deadline");
      now++;
      if (!retained) owner = null;
      continue;
    }
    const [op, worker] = event.split(" ");
    if (op === "claim") {
      steps.push(event);
      const admitted = owner === null;
      if (admitted) owner = worker;
      else
        expected[worker] = distinguishInProgress
          ? {
              status: "duplicate",
              duplicateReason: retained ? "completed" : "in_progress",
            }
          : { status: "duplicate" };
      gates[worker] = deferred();
      void execute(
        store,
        { key: "item", owner: worker, leaseMs: 1, distinguishInProgress },
        () => {
          entered[worker] = true;
          return gates[worker].promise;
        },
      ).then(
        (value) => {
          results[worker] = value;
        },
        (error) => {
          results[worker] = error.message;
        },
      );
      await turn();
      r.equal(
        "wrapper admits live lease holder",
        steps,
        Boolean(entered[worker]),
        admitted,
      );
    } else {
      const outcome = outcomes[worker];
      steps.push(worker + " work " + outcome);
      if (outcome !== "suspended" && entered[worker]) {
        if (outcome === "throw") gates[worker].reject(Error("work threw"));
        else
          gates[worker].resolve({
            status: outcome === "ok" ? 200 : Number(outcome),
          });
        const owns = owner === worker && !retained;
        if (outcome === "ok") {
          expected[worker] = owns
            ? { status: "completed", value: { status: 200 } }
            : "Clockify webhook lease ownership was lost before completion.";
          if (owns) retained = true;
        } else {
          expected[worker] =
            outcome === "throw"
              ? "work threw"
              : {
                  status: "completed",
                  value: { status: Number(outcome) },
                  released: owns,
                };
          if (owns) owner = null;
        }
      }
      await turn();
    }
    r.equal(
      "wrapper outcome",
      steps,
      results[worker] ?? "pending",
      expected[worker] ?? "pending",
    );
    r.equal("wrapper retention", steps, store.size(), Number(owner !== null));
  }
  r.count("wrapper schedules");
}

export async function run(r) {
  await forEachStore(r, (pair) => checkDialectLeases(r, pair));
  for (const profile of profiles) {
    for (let n = 0; n < actions.length ** 5; n++) {
      let index = n;
      const word = Array.from({ length: 5 }, () => {
        const action = actions[index % actions.length];
        index = Math.floor(index / actions.length);
        return action;
      });
      await storeHistory(r, word, profile);
    }
  }
  for (const order of schedules(["one"], ["two"], ["three"])) {
    for (const cap of [0, 1, 2]) {
      const store = new Store(() => 0, { maxCompletedEntries: cap });
      const steps = [];
      for (const key of order) {
        await store.claim(key, "A", 1);
        await store.complete(key, "A");
        steps.push("claim and complete " + key);
      }
      for (const [i, key] of order.entries()) {
        r.equal(
          "completed FIFO eviction",
          [...steps, "claim " + key + " at cap " + cap],
          await store.claim(key, "B", 1),
          i < order.length - cap,
        );
      }
      r.count("FIFO cases");
    }
  }
  const outcomes = ["ok", "429", "503", "throw", "suspended"];
  for (const order of schedules(
    ["claim A", "finish A"],
    ["claim B", "finish B"],
    ["tick"],
  )) {
    for (const A of outcomes)
      for (const B of outcomes)
        for (const detailed of [false, true])
          await wrapperHistory(r, order, { A, B }, detailed);
  }

  for (const outcome of ["ok", "429", "503", "throw"]) {
    const store = new Store(() => 0);
    const finalizations = [];
    const observed = { claim: store.claim.bind(store) };
    for (const op of ["complete", "release"]) {
      observed[op] = (key, owner) => {
        finalizations.push([op, key, owner]);
        return store[op](key, owner);
      };
    }
    const options = { key: "first", owner: "A", leaseMs: 1 };
    const a = deferred(),
      b = deferred();
    const finishA = execute(observed, options, () => a.promise).catch(
      (error) => error,
    );
    await turn();
    Object.assign(options, { key: "second", owner: "B" });
    const finishB = execute(observed, options, () => b.promise).catch(
      (error) => error,
    );
    await turn();
    if (outcome === "throw") a.reject(Error("work threw"));
    else a.resolve({ status: outcome === "ok" ? 200 : Number(outcome) });
    await finishA;
    const steps = [
      "A claims first",
      "reuse options for B to claim second",
      "A finishes " + outcome,
    ];
    r.equal(
      "shared options preserve " + outcome + " finalization",
      steps,
      [...finalizations],
      [[outcome === "ok" ? "complete" : "release", "first", "A"]],
    );
    b.resolve({ status: 200 });
    const result = await finishB;
    const firstClaimable = await store.claim("first", "observer", 1);
    r.equal(
      "shared options preserve " + outcome + " finalization",
      [...steps, "B completes and inspect first lease"],
      [result.status ?? "lost", firstClaimable],
      ["completed", outcome !== "ok"],
    );
  }

  for (const order of schedules(["one"], ["two"], ["three"])) {
    let time = 0;
    const store = new Store(() => time);
    const durations = { one: 1, two: 2, three: 3 };
    for (const key of order) store.claimState(key, "A", durations[key]);
    await store.release("two", "A");
    store.claimState("two", "B", 1);
    await store.complete("two", "B", 4);
    for (time = 1; time <= 4; time++)
      r.equal(
        "mixed-key ordered expiry",
        [...order, "replace two with completion", "tick to " + time],
        store.size(),
        [1, 3, 4].filter((end) => end > time).length,
      );
  }
  const epoch = 1700000000000;
  for (const duration of [
    0.00001,
    0,
    -1,
    1.5,
    Infinity,
    NaN,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    const store = new Store(() => epoch);
    for (const [op, field, invoke] of [
      [
        "constructor",
        "completedTtlMs",
        () => new Store(() => epoch, { completedTtlMs: duration }),
      ],
      ["claim", "leaseMs", () => store.claim("item", "A", duration)],
      ["claimState", "leaseMs", () => store.claimState("item", "A", duration)],
      [
        "wrapper lease",
        "leaseMs",
        () => execute(store, { key: "unused", leaseMs: duration }, () => 1),
      ],
      [
        "wrapper TTL",
        "completedTtlMs",
        () =>
          execute(
            store,
            { key: "unused", leaseMs: 1, completedTtlMs: duration },
            () => 1,
          ),
      ],
    ]) {
      const error = await Promise.resolve()
        .then(invoke)
        .then(
          () => null,
          (e) => e.message,
        );
      r.equal(
        op + " rejects invalid duration",
        [field + " = " + duration],
        [error, store.size()],
        [field + " must be a positive safe integer.", 0],
      );
    }
    await store.claim("item", "A", 1);
    const rejected = await store.complete("item", "A", duration).then(
      () => false,
      (e) => e.message === "completedTtlMs must be a positive safe integer.",
    );
    r.equal(
      "invalid completion preserves owner",
      ["complete with TTL " + duration],
      [rejected, await store.release("item", "A")],
      [true, true],
    );
  }
  for (const state of ["in_progress", "completed"]) {
    let now = epoch;
    const store = new Store(() => now, { completedTtlMs: 1 });
    const acquired = store.claimState("item", "A", 1);
    if (state === "completed") await store.complete("item", "A");
    r.equal(
      "one millisecond " + state + " deadline",
      ["claim at " + now, "observe before deadline"],
      [acquired, store.claimState("item", "B", 1)],
      ["acquired", state],
    );
    now++;
    r.equal(
      "one millisecond " + state + " deadline",
      ["reach deadline " + now],
      store.size(),
      0,
    );
  }
  let now = epoch;
  const store = new Store(() => now);
  let callbacks = 0;
  const legacy = { claim: async () => false };
  const duplicate = await execute(
    legacy,
    { key: "item", leaseMs: 1, distinguishInProgress: true },
    () => ++callbacks,
  );
  r.equal(
    "legacy store returns unclassified duplicate",
    ["request detailed result from claim-only store"],
    [duplicate, callbacks],
    [{ status: "duplicate" }, 0],
  );
  const owners = [];
  const observed = {
    claimState(key, owner, ttl) {
      owners.push(owner);
      return store.claimState(key, owner, ttl);
    },
    complete: store.complete.bind(store),
    release: store.release.bind(store),
  };
  const options = { key: "item", leaseMs: 1, distinguishInProgress: true };
  const gate = deferred();
  const first = execute(observed, options, () => gate.promise).catch(
    (e) => e.message,
  );
  now++;
  const successor = deferred();
  const second = execute(observed, options, () => successor.promise).catch(
    (e) => e.message,
  );
  gate.resolve("first");
  const stale = await first;
  successor.resolve("second");
  r.equal(
    "generated owners fence expired attempts",
    ["start A", "expire A", "start B with same options", "finish A then B"],
    [
      owners.length,
      new Set(owners).size,
      owners.every((owner) => typeof owner === "string" && !!owner.trim()),
      stale,
      await second,
    ],
    [
      2,
      2,
      true,
      "Clockify webhook lease ownership was lost before completion.",
      { status: "completed", value: "second" },
    ],
  );
}

async function deliveryHistory(r, pair, order, outcomes, scoped, key) {
  const { dialect, first, second, clock } = pair;
  const leases = (stores) =>
    scoped ? stores.reconcileLeases.once("W", "X") : stores.webhookLeases;
  const workers = { A: leases(first), B: leases(second) };
  const name = scoped ? "once" : "webhookLeases";
  const steps = [dialect, name, outcomes.A + "/" + outcomes.B];
  let owner,
    completed = false,
    until = 0;
  for (const action of [...order, "claim B"]) {
    steps.push(action);
    if (action === "tick") {
      clock.time++;
      continue;
    }
    const [op, worker] = action.split(" ");
    const store = workers[worker];
    const live = clock.time < until;
    if (op === "claim") {
      const expected = !live
        ? "acquired"
        : completed
          ? "completed"
          : "in_progress";
      r.equal(
        name + " classification",
        steps,
        await store.claimState(key, worker, 1),
        expected,
      );
      if (!live) {
        owner = worker;
        completed = false;
        until = clock.time + 1;
      }
    } else {
      const owns = live && !completed && owner === worker;
      const finish = outcomes[worker];
      const actual =
        finish === "complete"
          ? await store.complete(key, worker, 2)
          : await store.release(key, worker);
      r.equal(name + " " + finish, steps, actual, owns);
      if (owns) {
        completed = finish === "complete";
        until = clock.time + (completed ? 2 : 0);
      }
    }
  }
  clock.time += 2;
  r.equal(
    name + " permits reuse at expiry",
    [...steps, "expire"],
    await workers.A.claim(key, "A", 1),
    true,
  );
  r.count(name + " schedules");
}

async function reconcileHistory(
  r,
  { dialect, first, second, clock },
  order,
  key,
) {
  const workers = { A: first.reconcileLeases, B: second.reconcileLeases };
  const steps = [dialect, "reconcile"];
  let owner,
    dirty = false,
    until = 0;
  for (const action of [...order, "finish A", "finish B", "claim B"]) {
    steps.push(action);
    if (action === "tick") {
      clock.time++;
      continue;
    }
    const [op, worker] = action.split(" ");
    const input = { ...ids, key, owner: worker, leaseMs: 2 };
    const store = workers[worker];
    const live = clock.time < until;
    if (op === "claim") {
      r.equal(
        "reconcile coalesces live deliveries",
        steps,
        await store.startReconcile(input),
        live ? "dirty" : "acquired",
      );
      dirty = live;
      if (!live) {
        owner = worker;
        until = clock.time + 2;
      }
    } else {
      const owns = live && worker === owner;
      const expected = !owns ? "lost" : dirty ? "again" : "idle";
      r.equal(
        "only live owner drains dirty work",
        steps,
        await store.finishReconcile(input),
        expected,
      );
      if (owns) {
        until = clock.time + (dirty ? 2 : 0);
        dirty = false;
      }
    }
  }
  r.count("reconcile schedules");
}

async function checkDialectLeases(r, pair) {
  const { dialect, first, second } = pair;
  await first.installations.save(installation());
  let next = 0;
  for (const order of schedules(
    ["claim A", "finish A"],
    ["claim B", "finish B"],
    ["tick", "tick"],
  )) {
    for (const A of ["complete", "release"])
      for (const B of ["complete", "release"])
        for (const scoped of [false, true])
          await deliveryHistory(
            r,
            pair,
            order,
            { A, B },
            scoped,
            "item-" + next++,
          );
    await reconcileHistory(r, pair, order, "sync-" + next++);
  }

  const lease = { ...ids, key: "sync", owner: "A", leaseMs: 2 };
  const once = first.reconcileLeases.once("W", "X");
  await once.claim("event", "A", 2);
  await once.complete("event", "A");
  const same = { ...lease, key: "event" };
  r.equal(
    "completed once and reconcile use independent namespaces",
    [dialect, "complete", "reconcile", "complete", "redeliver"],
    [
      await second.reconcileLeases.startReconcile(same),
      await once.release("event", "A"),
      await second.reconcileLeases.finishReconcile(same),
      await once.claimState("event", "B", 2),
    ],
    ["acquired", false, "idle", "completed"],
  );
  await retryPasses(r, pair);
  if (first.db) {
    await delayedAcquisition(r, pair);
    await delayedDirty(r, pair);
    await confirmedDeadlines(r, pair);
    await publicationRaces(r, pair);
    await lateFinish(r, pair);
  }
  await first.reconcileLeases.startReconcile(lease);
  await second.installations.delete(ids);
  r.equal(
    "deleted installation disallows cached claims",
    [dialect, "retain handle", "delete"],
    await once.claim("after", "A", 2).catch(() => false),
    false,
  );
  r.equal(
    "deletion invalidates scoped leases",
    [dialect, "delete", "finish", "claim"],
    [
      await first.reconcileLeases.finishReconcile(lease),
      await second.reconcileLeases.startReconcile(lease),
    ],
    ["lost", "missing-installation"],
  );
  await second.installations.save(installation("next", 2));
  if (dialect === "memory") {
    const live = first.reconcileLeases.once("W", "X");
    await first.reconcileLeases.clearForInstallation("W", "X");
    for (const cached of [once, live]) {
      r.equal(
        "invalidated memory handles stay invalid",
        [dialect, "delete or clear", "reclaim"],
        await cached.claim("after", "A", 2).catch(() => false),
        false,
      );
    }
  }
  r.equal(
    "fresh installation can reuse both keys",
    [dialect, "reinstall", "claim"],
    [
      await first.reconcileLeases.once("W", "X").claimState("event", "B", 2),
      await second.reconcileLeases.startReconcile(lease),
    ],
    ["acquired", "acquired"],
  );
}

async function delayedDirty(r, { first, second, clock, dialect }) {
  const { createClockifyStores, sql } = source("stores/schema");
  const { reconcile } = source("define/webhooks");
  for (const side of ["before", "after"]) {
    for (const delay of [1, 2]) {
      const lease = {
        ...ids,
        key: "dirty-" + side + delay,
        owner: "A",
        leaseMs: 10,
      };
      const expires = clock.time + lease.leaseMs;
      const initial = await first.reconcileLeases.startReconcile(lease);
      if (delay === 2)
        await second.reconcileLeases.startReconcile({ ...lease, owner: "B" });
      clock.time += 9;
      const slow = createClockifyStores(
        {
          ...first.db,
          async run(statement) {
            if (side === "before") clock.time += delay;
            const rows = await first.db.run(statement);
            if (side === "after") clock.time += delay;
            return rows;
          },
        },
        clock,
      );
      let calls = 0;
      const work = async () => {
        calls++;
        return { status: 204 };
      };
      const next = { ...lease, owner: "B" };
      const dispatch = (store) =>
        reconcile(store.reconcileLeases, next, work, (error) => {
          throw error;
        });
      const response = await dispatch(slow);
      const [row] = await second.db.run(
        sql(
          "SELECT owner, expires_at, dirty FROM clockify_installation_webhook_leases WHERE lease_key = ? AND mode = 'reconcile'",
          [lease.key],
        ),
      );
      r.equal(
        "expired dirty classification asks the sender to retry",
        [dialect, side + " SQL", "delay " + delay, "redelivery"],
        [
          initial,
          response.status,
          calls,
          row.owner,
          Number(row.expires_at),
          Number(row.dirty),
          (await dispatch(second)).status,
          calls,
        ],
        ["acquired", 503, 0, "A", expires, 1, 204, 1],
      );
      r.count("delayed dirty deliveries");
    }
  }
}

async function confirmedDeadlines(r, { dialect, first, second, clock }) {
  const { sql } = source("stores/schema");
  const leases = first.reconcileLeases;
  const once = leases.once("W", "X");
  const lease = { ...ids, key: "unconfirmed", owner: "A", leaseMs: 10 };
  await leases.startReconcile(lease);
  await once.claim(lease.key, "A", 10);
  await first.db.run(
    sql(
      "UPDATE clockify_installation_webhook_leases SET expires_at = expires_at + 9 WHERE lease_key = ?",
      [lease.key],
    ),
  );
  clock.time += 10;
  const peer = second.reconcileLeases;
  r.equal(
    "only a confirmed deadline authorizes a scoped claim or finish",
    [dialect, "unpublished expiry", "confirmed deadline", "take over"],
    [
      await leases.finishReconcile(lease),
      await leases.finishReconcile(lease, true),
      await once.complete(lease.key, "A"),
      await once.release(lease.key, "A"),
      await peer.startReconcile({ ...lease, owner: "C" }),
      await peer.once("W", "X").claimState(lease.key, "C", 10),
    ],
    ["lost", "lost", false, false, "acquired", "acquired"],
  );
}

async function publicationRaces(r, { dialect, first, second, clock }) {
  const { createClockifyStores, sql } = source("stores/schema");
  const { reconcile } = source("define/webhooks");
  const peer = second.reconcileLeases;
  for (const phase of ["check", "publish", "expire"]) {
    for (const arrival of [10, 11]) {
      const lease = { ...ids, key: phase + arrival, owner: "A", leaseMs: 10 };
      const base = clock.time;
      const steps = [
        dialect,
        "A acquires",
        "B overlaps",
        "A pauses after " + phase,
        "C at " + arrival,
      ];
      const snapshot = async () => {
        const [row] = await second.db.run(
          sql(
            `SELECT owner, expires_at, confirmed_until, dirty FROM clockify_installation_webhook_leases
               WHERE lease_key = ? AND mode = 'reconcile'`,
            [lease.key],
          ),
        );
        return (
          row && [
            row.owner,
            Number(row.expires_at) - base,
            Number(row.confirmed_until) - base,
            Number(row.dirty),
          ]
        );
      };
      await first.reconcileLeases.startReconcile(lease);
      await peer.startReconcile({ ...lease, owner: "B" });
      clock.time += 9;
      const checking = phase === "check";
      let updates = 0;
      let observed;
      let delivery;
      const slow = createClockifyStores(
        {
          ...first.db,
          async run(statement) {
            const result = await first.db.run(statement);
            if (
              statement.sql.startsWith("UPDATE") &&
              ++updates === (checking ? 1 : 2)
            ) {
              clock.time = base + arrival;
              observed = await snapshot();
              const next = { ...lease, owner: "C" };
              delivery = checking
                ? await peer.startReconcile(next)
                : (
                    await reconcile(
                      peer,
                      next,
                      async () => ({ status: 204 }),
                      (error) => {
                        throw error;
                      },
                    )
                  ).status;
              if (phase === "expire") clock.time = base + 19;
            }
            return result;
          },
        },
        clock,
      );
      const finish = await slow.reconcileLeases.finishReconcile(lease);
      if (checking) {
        r.equal(
          "an unconfirmed reconciliation cannot acknowledge a peer past the incumbent deadline",
          steps,
          [observed, delivery, finish, await snapshot()],
          [
            ["A", 10, 10, 1],
            "acquired",
            "lost",
            ["C", arrival + 10, arrival + 10, 0],
          ],
        );
      } else {
        r.equal(
          "a delayed publication reply preserves dirty work acknowledged with 202",
          steps,
          [observed, delivery, finish, await snapshot()],
          [
            ["A", 19, 19, 0],
            202,
            phase === "expire" ? "lost" : "again",
            ["A", 19, 19, 1],
          ],
        );
      }
      r.count("reconciliation publication races");
    }
  }
}

async function lateFinish(r, { dialect, first, second, clock }) {
  const { createClockifyStores, WebhookLeaseExpiredError } =
    source("stores/schema");
  const { db } = first;
  const slow = createClockifyStores(
    {
      ...db,
      async run(statement) {
        const rows = await db.run(statement);
        clock.time++;
        return rows;
      },
      async atomic(batch) {
        const rows = await db.atomic(batch);
        clock.time++;
        return rows;
      },
    },
    clock,
  );
  const other = second.reconcileLeases;
  for (const finalPass of [true, false]) {
    for (const dirty of [true, false]) {
      const key = "finish-" + finalPass + dirty;
      const lease = { ...ids, key, owner: "A", leaseMs: 10 };
      const next = { ...lease, owner: "B" };
      await other.startReconcile(lease);
      if (dirty) await other.startReconcile(next);
      clock.time += 9;
      r.equal(
        "a delayed finish never acknowledges an expired pass",
        [dialect, "final " + finalPass, "dirty " + dirty, "finish at expiry"],
        [
          await slow.reconcileLeases.finishReconcile(lease, finalPass),
          await other.startReconcile(next),
        ],
        ["lost", "acquired"],
      );
      r.count("delayed finishes");
    }
  }
  for (const [scope, current, delayed] of [
    ["standalone", second.webhookLeases, slow.webhookLeases],
    ["once", other.once("W", "X"), slow.reconcileLeases.once("W", "X")],
  ]) {
    const key = "conflict-" + scope;
    await current.claimState(key, "A", 10);
    clock.time += 9;
    const result = await delayed
      .claimState(key, "B", 10)
      .catch((error) => error instanceof WebhookLeaseExpiredError);
    r.equal(
      "an expired conflict cannot count as in progress",
      [dialect, scope, "read at expiry"],
      [result, await current.claimState(key, "B", 10)],
      [true, "acquired"],
    );
  }
}

async function delayedAcquisition(r, { first, clock, dialect }) {
  const { createClockifyStores } = source("stores/schema");
  const { db } = first;
  for (const delay of [2, 3]) {
    const after = async (p) => {
      const value = await p;
      clock.time += delay;
      return value;
    };
    const slow = createClockifyStores(
      {
        ...db,
        run: (s) => after(db.run(s)),
        atomic: (ss) => after(db.atomic(ss)),
      },
      clock,
    );
    const key = "waiting" + delay;
    const lease = { ...ids, owner: "A", leaseMs: 2, key };
    for (const store of [
      slow.webhookLeases,
      slow.reconcileLeases.once("W", "X"),
    ]) {
      let calls = 0;
      const result = await execute(store, lease, async () => {
        calls++;
      }).then(
        () => "accepted",
        (error) => error.message,
      );
      r.equal(
        "expired database claims never enter work",
        [dialect, "stall claim " + delay],
        [calls, result],
        [0, "The Clockify webhook lease expired during acquisition."],
      );
      r.count("delayed claims");
    }
    const result = await slow.reconcileLeases
      .startReconcile(lease)
      .catch((error) => [error.name, error.message]);
    r.equal(
      "reconciliation checks the post-commit clock",
      [dialect, "stall reconciliation " + delay],
      result,
      [
        "WebhookLeaseExpiredError",
        "The Clockify webhook lease expired during acquisition.",
      ],
    );
    const next = { ...lease, owner: "B" };
    await first.reconcileLeases.startReconcile(next);
    await first.reconcileLeases.startReconcile(lease);
    r.equal(
      "expired renewal cannot start a trailing pass",
      [dialect, "delay dirty finish"],
      await slow.reconcileLeases.finishReconcile(next),
      "lost",
    );
    r.count("delayed claims");
  }
}

async function retryPasses(r, { dialect, first, second, clock }) {
  const { reconcile, MAX_RECONCILE_PASSES } = source("define/webhooks");
  const lease = { ...ids, owner: "A", leaseMs: 5, key: "trailing" };
  r.equal(
    "three reconciliation passes per delivery",
    [dialect],
    MAX_RECONCILE_PASSES,
    3,
  );
  for (const [dirtyCount, failAt] of [
    [1, 1],
    [3, 1],
    [3, 3],
  ]) {
    let passes = 0;
    const reported = [];
    const result = await reconcile(
      first.reconcileLeases,
      lease,
      async () => {
        if (++passes <= dirtyCount)
          await second.reconcileLeases.startReconcile({ ...lease, owner: "B" });
        if (passes === failAt) throw Error("pass " + failAt);
        return { status: 201 };
      },
      (error) => reported.push(error.message),
    );
    r.equal(
      "bounded reconciliation forgets earlier errors and releases the lease",
      [dialect, dirtyCount + " overlaps", "failure on pass " + failAt],
      [
        passes,
        result.status,
        reported,
        await first.reconcileLeases.startReconcile(lease),
      ],
      [
        Math.min(dirtyCount + 1, 3),
        dirtyCount === 1 ? 201 : 503,
        ["pass " + failAt],
        "acquired",
      ],
    );
    await first.reconcileLeases.finishReconcile(lease);
    r.count("retry schedules");
  }
  for (const outcome of ["again", "lost"]) {
    for (const status of [429, 499, 500]) {
      let passes = 0;
      const reported = [];
      const result = await reconcile(
        first.reconcileLeases,
        lease,
        async () => {
          if (++passes > 1) return { status: 204 };
          if (outcome === "lost") clock.time += lease.leaseMs;
          else
            await second.reconcileLeases.startReconcile({
              ...lease,
              owner: "B",
            });
          return { status };
        },
        (error) => reported.push(error.message),
      );
      r.equal(
        "a superseded or lost pass reports each retryable HTTP failure once",
        [dialect, outcome, "HTTP " + status],
        [result.status, passes, reported],
        [
          outcome === "lost" ? 503 : 204,
          outcome === "lost" ? 1 : 2,
          status === 499
            ? []
            : [`Reconciliation pass returned HTTP ${status}.`],
        ],
      );
      r.count("HTTP reporting cases");
    }
  }
  for (const store of [
    first.webhookLeases,
    first.reconcileLeases.once("W", "X"),
  ]) {
    const attempt = await execute(store, lease, async () => ({ status: 429 }));
    r.equal(
      "429 permits immediate retry",
      [dialect, "429", "retry"],
      [attempt.released, await store.claim(lease.key, "B", 5)],
      [true, true],
    );
  }
}
