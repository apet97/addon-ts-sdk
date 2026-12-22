import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  createJobRunner,
  createJobStore,
  INTERRUPTED_JOB_MESSAGE,
  JobFenceError,
  jobFenceErrorOf,
  job,
  defineJobStates,
  type JobContext,
  type JobRunner,
  type JobStateTableSpec,
  type ProcessRow,
  migrateJobs,
  CLOCKIFY_JOB_MIGRATIONS,
  CLOCKIFY_JOBS_NAMESPACE,
  STANDARD_JOB_STATES,
} from "../src/jobs";
import { jobLeases } from "../src/jobs/leases";
import { migrate, sql, type SqlDatabase, type SqlStatement } from "../src/stores/sql";

export function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function holdJob<T extends JobStateTableSpec>(
  runner: JobRunner<T>,
  kind: keyof T["kinds"] & string,
) {
  const gate = barrier();
  let entered!: (ctx: JobContext<T>) => void;
  const ready = new Promise<JobContext<T>>((resolve) => {
    entered = resolve;
  });
  const started = await runner.start({
    subjectId: "task",
    kind,
    async run(ctx) {
      entered(ctx);
      await gate.promise;
      return "late";
    },
  });
  if (started.status !== "started") throw new Error(started.reason);
  const finish = () => {
    gate.resolve();
    return started.completion;
  };
  onTestFinished(async () => {
    await finish();
  });
  return { ...started, ctx: await ready, finish };
}

export interface Connections {
  first: SqlDatabase;
  second: SqlDatabase;
  close(): Promise<void> | void;
}

export function jobDatabaseTests(connect: () => Connections | Promise<Connections>): void {
  let databases: Connections | undefined;
  let db: SqlDatabase;
  let other: SqlDatabase;
  beforeAll(async () => {
    databases = await connect();
    db = databases.first;
    other = databases.second;
    await migrate(db, {
      namespace: CLOCKIFY_JOBS_NAMESPACE,
      migrations: CLOCKIFY_JOB_MIGRATIONS.slice(0, 1),
    });
    await db.atomic([
      sql(
        "INSERT INTO clockify_installations (workspace_id,addon_id,addon_user_id,as_user,api_url,auth_token,installed_at,updated_at) VALUES ('old','addon','u','u','test','test',1,1)",
      ),
      sql(
        "INSERT INTO clockify_job_subjects VALUES ('old','old','addon','run','running',1,'A',NULL,'{}',1,1), ('other','old','addon','run','idle',0,NULL,NULL,'{}',1,1)",
      ),
      sql("INSERT INTO clockify_job_leases VALUES ('old','old','addon','A',100)"),
      sql(
        "INSERT INTO clockify_job_receipts VALUES ('receipt','old','old','addon','run','A','running',1,NULL,NULL,NULL)",
      ),
      sql(
        "INSERT INTO clockify_job_rows VALUES ('old','row','old','addon','marker','possibly-committed',NULL,'A',NULL,'timeout',1)",
      ),
    ]);
    expect(
      await migrate(db, {
        namespace: CLOCKIFY_JOBS_NAMESPACE,
        migrations: CLOCKIFY_JOB_MIGRATIONS.slice(0, 3),
      }),
    ).toEqual([2, 3]);
    const [lease] = await other.run(sql("SELECT token, confirmed_until FROM clockify_job_leases"));
    expect(lease.token).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number(lease.confirmed_until)).toBe(100);
    const subjects = sql("SELECT * FROM clockify_job_subjects ORDER BY id");
    const before = await other.run(subjects);
    expect(await migrateJobs(db)).toEqual([4, 5, 6, 7]);
    expect(await other.run(subjects)).toEqual(before);
    const current = sql("SELECT acquisition, token, confirmed_until FROM clockify_job_leases");
    expect(await other.run(current)).toEqual([{ ...lease, acquisition: lease.token }]);
    expect(await createJobStore(other, { now: () => 99 }).leaseRenew("old", "A", 5)).toEqual({
      ok: true,
    });
    const [renewed] = await db.run(current);
    expect(renewed.acquisition).toBe(lease.token);
    expect(renewed.token).not.toBe(lease.token);
    expect(Number(renewed.confirmed_until)).toBe(104);
    const generations = await other.run(
      sql("SELECT generation FROM clockify_job_subjects ORDER BY id"),
    );
    expect(new Set(generations.map((row) => row.generation)).size).toBe(2);
    for (const row of generations)
      expect(row.generation).toMatch(
        /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/,
      );
    for (const table of ["leases", "receipts", "rows"]) {
      expect(await other.run(sql(`SELECT generation FROM clockify_job_${table}`))).toEqual([
        generations[0],
      ]);
    }
  });

  afterAll(async () => {
    await databases?.close();
  });

  it("installs the four tables once in the jobs namespace", async () => {
    expect(await migrateJobs(other)).toEqual([]);
    expect(
      await db.run(sql("SELECT namespace,version FROM clockify_migrations ORDER BY version")),
    ).toEqual([
      { namespace: "clockify-sdk-jobs", version: 1 },
      { namespace: "clockify-sdk-jobs", version: 2 },
      { namespace: "clockify-sdk-jobs", version: 3 },
      { namespace: "clockify-sdk-jobs", version: 4 },
      { namespace: "clockify-sdk-jobs", version: 5 },
      { namespace: "clockify-sdk-jobs", version: 6 },
      { namespace: "clockify-sdk-jobs", version: 7 },
    ]);
    for (const table of ["subjects", "leases", "receipts", "rows"]) {
      expect(await other.run(sql(`SELECT * FROM clockify_job_${table}`))).toEqual([]);
    }
  });

  const input = { id: "task", workspaceId: "ws", addonId: "addon", kind: "run" } as const;
  let time = 1000;
  const now = () => time;
  beforeEach(async () => {
    time = 1000;
    await db.run(sql("DELETE FROM clockify_installations"));
    await db.run(
      sql(`INSERT INTO clockify_installations
      (workspace_id, addon_id, addon_user_id, as_user, api_url, auth_token, installed_at, updated_at)
      VALUES ('ws', 'addon', 'user', 'user', 'test', 'test', 0, 0)`),
    );
  });

  async function reinstall() {
    await other.run(sql("DELETE FROM clockify_installations"));
    await other.run(
      sql(`INSERT INTO clockify_installations
      (workspace_id, addon_id, addon_user_id, as_user, api_url, auth_token, installed_at, updated_at)
      VALUES ('ws', 'addon', 'user', 'user', 'test', 'new', 1, 1)`),
    );
    const second = createJobStore(other, { now });
    const made = await second.createSubject({ ...input, data: "replacement" });
    if (!made.ok) throw new Error(made.reason);
    return { second, replacement: made.subject };
  }

  it.each(["move", "lease", "begin"] as const)(
    "rejects a stale %s after reinstall with the same ID, timestamp and revision",
    async (step) => {
      const states = defineJobStates({
        ...STANDARD_JOB_STATES,
        moves: { ...STANDARD_JOB_STATES.moves, idle: ["idle", "running"] },
      });
      const paused = barrier(),
        resume = barrier();
      const wait = async () => {
        paused.resolve();
        await resume.promise;
      };
      const first = createJobRunner(
        {
          ...db,
          async run(statement) {
            if (
              statement.sql.startsWith(
                step === "move"
                  ? "UPDATE clockify_job_subjects"
                  : "INSERT INTO clockify_job_leases",
              ) &&
              step !== "begin"
            )
              await wait();
            return db.run(statement);
          },
          async atomic(statements) {
            if (step === "begin") await wait();
            return db.atomic(statements);
          },
        },
        { states, now, autoRenew: false },
      );
      const created = await first.store.createSubject(input);
      if (!created.ok) throw new Error(created.reason);
      const old = created.subject;
      const run = vi.fn();
      const pending =
        step === "move"
          ? first.store.moveSubject({
              subjectId: "task",
              expectedRevision: 0,
              from: "idle",
              to: "idle",
              data: "stale",
            })
          : first.start({ subjectId: "task", kind: "run", run });
      await Promise.race([paused.promise, pending]);
      const { second, replacement } = await reinstall();
      resume.resolve();
      const result = await pending;
      expect(result).toMatchObject(
        step === "move"
          ? { ok: false, reason: "conflict" }
          : { status: "refused", reason: "installation-removed" },
      );
      expect(run).not.toHaveBeenCalled();
      expect(replacement.generation).not.toBe(old.generation);
      expect(await second.getSubject("task")).toEqual(replacement);
      expect(await second.leaseHolder("task")).toBeUndefined();
      expect((await second.leaseAcquire(old, "A")).ok).toBe(false);
      expect((await second.leaseAcquire(replacement, "A")).ok).toBe(true);
      expect((await second.leaseRenew(old, "A")).ok).toBe(false);
      expect((await second.leaseRelease(old, "A")).ok).toBe(false);
      expect(await second.leaseHolder(old)).toBeUndefined();
      expect(await second.leaseHolder(replacement)).toBe("A");
      expect(await db.run(sql("SELECT id FROM clockify_job_receipts"))).toEqual([]);
      expect(
        await first.store.moveSubject({
          subjectId: "task",
          from: "idle",
          to: "idle",
          expectedRevision: 0,
          expectedGeneration: old.generation,
        }),
      ).toEqual({ ok: false, reason: "conflict" });
    },
  );

  it("rejects old write and receipt owners after the replacement reuses the same owner", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    await runner.store.createSubject(input);
    const started = await holdJob(runner, "run");
    const { second, replacement } = await reinstall();
    expect((await second.leaseAcquire(replacement, started.owner)).ok).toBe(true);
    await other.run(
      sql(
        "UPDATE clockify_job_subjects SET running_owner=?,state='running',revision=1 WHERE id='task'",
        [started.owner],
      ),
    );
    await expect(started.ctx.writeFence()).rejects.toMatchObject({
      reason: "installation-removed",
    });
    const send = vi.fn();
    await expect(
      started.ctx.processRow({ rowKey: "key", marker: "old", send }),
    ).rejects.toMatchObject({ reason: "installation-removed" });
    expect(send).not.toHaveBeenCalled();
    expect(await started.finish()).toMatchObject({ status: "interrupted" });
    expect(await second.leaseHolder(replacement)).toBe(started.owner);
    expect(await second.getSubject("task")).toMatchObject({
      generation: replacement.generation,
      revision: 1,
      state: "running",
    });
    expect(await second.getReceipt(started.receiptId)).toBeUndefined();
    expect(await second.getRow("task", "key")).toBeUndefined();
  });

  it("retains the local slot until the refusal lookup finishes", async () => {
    const waiting = barrier(),
      resume = barrier();
    const runner = createJobRunner(
      {
        ...db,
        async run(statement) {
          if (statement.sql.startsWith("SELECT l.owner FROM clockify_job_subjects")) {
            waiting.resolve();
            await resume.promise;
          }
          return db.run(statement);
        },
      },
      { maxConcurrentJobs: 1, now },
    );
    await runner.store.createSubject(input);
    await runner.store.leaseAcquire("task", "peer");
    const request = { subjectId: "task", kind: "run", run: vi.fn() } as const;
    const blocked = runner.start(request);
    await Promise.race([waiting.promise, blocked]);
    try {
      expect(await runner.start({ ...request, subjectId: "different" })).toEqual({
        status: "refused",
        reason: "too-many-jobs",
      });
    } finally {
      resume.resolve();
    }
    expect(await blocked).toMatchObject({ reason: "already-running" });
    expect(await runner.start({ ...request, subjectId: "different" })).toMatchObject({
      reason: "installation-removed",
    });
  });

  it("releases a completed job when automatic renewal rotates the token before deletion", async () => {
    const rotating = barrier(),
      read = barrier(),
      rotated = barrier();
    let before: unknown, after: unknown, released: unknown;
    const runner = createJobRunner(
      {
        ...db,
        async run(query) {
          if (query.sql.startsWith("UPDATE clockify_job_leases SET token")) {
            rotating.resolve();
            await read.promise;
            const rows = await db.run(query);
            after = rows[0]?.token;
            rotated.resolve();
            return rows;
          }
          const rows = await db.run(query);
          if (query.sql.startsWith("SELECT subject_id, generation, acquisition, confirmed_until")) {
            const [lease] = await other.run(sql("SELECT token FROM clockify_job_leases"));
            before = lease.token;
            read.resolve();
            await rotated.promise;
          }
          if (query.sql.startsWith("DELETE FROM clockify_job_leases")) released = rows[0]?.owner;
          return rows;
        },
      },
      { now, autoRenew: true, renewIntervalMs: 5, leaseMs: 100 },
    );
    const job = { subjectId: "t1", kind: "run" } as const;
    try {
      const first = await runner.start({ ...job, create: input, run: () => rotating.promise });
      if (first.status !== "started") throw Error(first.reason);
      expect((await first.completion).status).toBe("succeeded");
      expect(before).toBeTypeOf("string");
      expect(after).toBeTypeOf("string");
      expect(after).not.toBe(before);
      expect.soft(released).toBe(first.owner);
      expect.soft(await runner.store.leaseHolder(job.subjectId)).toBeUndefined();
      const next = await runner.start({ ...job, run: () => "again" });
      if (next.status !== "started") throw Error(next.reason);
      expect((await next.completion).status).toBe("succeeded");
    } finally {
      read.resolve();
      await runner.shutdown();
    }
  });

  it.each(["read", "rotation"] as const)(
    "stops an automatic renewal suspended after its %s at shutdown",
    async (stage) => {
      const paused = barrier(),
        resume = barrier(),
        resumed = barrier(),
        released = barrier();
      const pauseAt =
        stage === "read"
          ? "SELECT subject_id, generation, expires_at, token"
          : "UPDATE clockify_job_leases SET token";
      let stopped = false;
      const late: string[] = [];
      const runner = createJobRunner(
        {
          ...db,
          async run(query) {
            if (stopped) late.push(query.sql);
            const rows = await db.run(query);
            if (query.sql.startsWith("DELETE FROM clockify_job_leases")) released.resolve();
            if (query.sql.startsWith(pauseAt)) {
              paused.resolve();
              await resume.promise;
              resumed.resolve();
            }
            return rows;
          },
        },
        {
          now: () => time++,
          autoRenew: true,
          renewIntervalMs: 5,
          shutdownWaitMs: 0,
          leaseMs: 100,
        },
      );
      await runner.store.createSubject(input);
      const job = await holdJob(runner, "run");
      try {
        await Promise.race([paused.promise, job.completion]);
        await Promise.all([runner.shutdown(), released.promise]);
        stopped = true;
        expect(await job.completion).toMatchObject({ status: "interrupted" });
      } finally {
        resume.resolve();
        await job.finish();
      }
      await resumed.promise;
      await new Promise((resolve) => setImmediate(resolve));
      expect(late).toEqual([]);
    },
  );

  it.each(["receipt", "release"] as const)(
    "stops renewal and settles both shutdown calls with stalled %s persistence",
    async (stage) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const pending = barrier(),
        resume = barrier(),
        finished = barrier();
      const stall = async () => {
        pending.resolve();
        await resume.promise;
      };
      const releaseStep =
        stage === "receipt"
          ? "SELECT subject_id, generation, acquisition, confirmed_until"
          : "DELETE FROM clockify_job_leases";
      let renewals = 0;
      const busy = new Set<Promise<unknown>>();
      const runner = createJobRunner(
        {
          ...db,
          async run(query) {
            if (query.sql.startsWith("SELECT subject_id, generation, expires_at, token"))
              renewals++;
            if (query.sql.startsWith(releaseStep)) {
              if (stage === "release") await stall();
              try {
                return await db.run(query);
              } finally {
                finished.resolve();
              }
            }
            const task = db.run(query);
            busy.add(task);
            return task.finally(() => busy.delete(task));
          },
          async atomic(queries) {
            if (
              stage === "receipt" &&
              queries.some((q) => q.sql.startsWith("UPDATE clockify_job_receipts"))
            )
              await stall();
            return db.atomic(queries);
          },
        },
        { now, autoRenew: true, renewIntervalMs: 5, shutdownWaitMs: 45, leaseMs: 100 },
      );
      await runner.store.createSubject(input);
      const start = await runner.start({ subjectId: "task", kind: "run", run: () => "result" });
      if (start.status !== "started") throw new Error(start.reason);
      await Promise.race([pending.promise, start.completion]);
      try {
        const stop = runner.shutdown();
        expect(runner.shutdown()).toBe(stop);
        await vi.advanceTimersByTimeAsync(44);
        expect(runner.lifecycle).toBe("draining");
        await vi.advanceTimersByTimeAsync(1);
        expect(runner.lifecycle).toBe("stopped");
        await stop;
        expect(runner.shutdown()).toBe(stop);
        expect(await start.completion).toMatchObject({
          status: stage === "receipt" ? "interrupted" : "succeeded",
        });
        while (busy.size) {
          await Promise.allSettled(busy);
          await new Promise((resolve) => setImmediate(resolve));
        }
        const count = renewals;
        await vi.advanceTimersByTimeAsync(25);
        expect(renewals).toBe(count);
        time += 100;
        const peer = createJobStore(other, { now });
        expect(await peer.repairInterrupted()).toBe(stage === "receipt" ? 1 : 0);
        expect(await peer.getReceipt(start.receiptId)).toMatchObject({
          status: stage === "receipt" ? "interrupted" : "succeeded",
        });
      } finally {
        resume.resolve();
        await finished.promise;
      }
    },
  );

  it("recovers a late write after an empty marker search and preserves the original settlement clock", async () => {
    const first = createJobRunner(db, { now, autoRenew: false, leaseMs: 10 });
    const next = createJobRunner(other, { now, autoRenew: false, leaseMs: 10 });
    await first.store.createSubject(input);
    const sent = barrier(),
      land = barrier();
    let landed = false;
    const send = vi.fn(async () => {
      sent.resolve();
      await land.promise;
      landed = true;
      return { status: "created", targetId: "late" } as const;
    });
    const item = { rowKey: "a", marker: "original", send };
    const start = await first.start({
      ...input,
      subjectId: "task",
      run: ({ processRow }) => processRow(item),
    });
    if (start.status !== "started") throw new Error(start.reason);
    const readBack = vi.fn(() =>
      landed
        ? ({ status: "found", value: { id: "late" } } as const)
        : ({ status: "absent" } as const),
    );
    const retry = () =>
      next.executeOnce({
        subjectId: "task",
        kind: "run",
        run: ({ processRow }) => processRow({ ...item, marker: "new", settlementMs: 20, readBack }),
      });
    try {
      await Promise.race([sent.promise, start.completion]);
      time += 10;
      expect(await retry()).toMatchObject({
        result: { status: "possibly-committed", updatedAt: 1000 },
      });
      expect(readBack).not.toHaveBeenCalled();
      time += 10;
      // Settled, but the first worker's send may land until its lease end plus the attempt deadline.
      expect(await retry()).toMatchObject({
        result: { status: "possibly-committed", reason: "sent", updatedAt: 1000 },
      });
      expect(readBack).not.toHaveBeenCalled();
      time += 15_000;
      expect(await retry()).toMatchObject({
        result: { status: "possibly-committed", reason: "absent", updatedAt: 1000 },
      });
      expect(readBack).toHaveBeenCalledWith(
        "original",
        expect.objectContaining({ updatedAt: 1000, rowKey: "a", status: "possibly-committed" }),
      );
    } finally {
      land.resolve();
      await start.completion;
    }
    expect(await start.completion).toMatchObject({ status: "interrupted", reason: "lost-lease" });
    for (let n = 0; n < 2; n++)
      expect(await retry()).toMatchObject({
        result: { status: "created", targetId: "late", marker: "original" },
      });
    expect(readBack).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledOnce();
  });

  it("bounds active and queued row operations and shares queued duplicate calls", async () => {
    const runner = createJobRunner(db, {
      now,
      maxConcurrentRows: 2,
      maxQueuedRows: 3,
      autoRenew: false,
    });
    await runner.store.createSubject(input);
    const reached = barrier(),
      resume = barrier();
    let active = 0,
      peak = 0;
    const send = vi.fn(async (marker: string) => {
      peak = Math.max(peak, ++active);
      if (active === 2) reached.resolve();
      await resume.promise;
      active--;
      return { status: "created" as const, targetId: marker };
    });
    const start = await runner.start({
      subjectId: "task",
      kind: "run",
      async run({ processRow }) {
        const submit = (rowKey: string) => processRow({ rowKey, marker: rowKey, send });
        const rows = ["1", "2", "3", "4", "5"].map(submit);
        const duplicate = submit("4");
        const overflow = submit("6").catch((error: Error) => error.message);
        return {
          shared: duplicate === rows[3],
          values: await Promise.all(rows),
          overflow: await overflow,
        };
      },
    });
    if (start.status !== "started") throw new Error(start.reason);
    try {
      await Promise.race([reached.promise, start.completion]);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      resume.resolve();
    }
    expect(await start.completion).toMatchObject({
      status: "succeeded",
      result: { shared: true, overflow: "The job row queue is full." },
    });
    expect(peak).toBe(2);
    expect(send).toHaveBeenCalledTimes(5);
    expect(await runner.store.getRow("task", "6")).toBeUndefined();
  });

  it.each(["start", "creation", "move"] as const)(
    "repairs a crashed run that holds the open slot before a %s",
    async (step) => {
      const states = defineJobStates({
        ...STANDARD_JOB_STATES,
        oneOpenPerWorkspace: true,
        moves: { ...STANDARD_JOB_STATES.moves, succeeded: ["running", "idle"] },
      });
      const options = { states, now, autoRenew: false, leaseMs: 10 };
      const crashed = createJobRunner(db, options);
      const peer = createJobRunner(other, options);
      const create = { workspaceId: "ws", addonId: "addon" };
      const finished = await peer.start({ subjectId: "done", kind: "run", create, run: () => 1 });
      if (finished.status !== "started") throw new Error(finished.reason);
      await finished.completion;
      const done = await peer.store.getSubject("done");
      if (!done) throw new Error("The first run did not finish.");
      const stuck = await crashed.start({
        subjectId: "stuck",
        kind: "run",
        create,
        run: () => new Promise<never>(() => undefined),
      });
      if (stuck.status !== "started") throw new Error(stuck.reason);
      const attempt = {
        start: async () => {
          const result = await peer.start({ subjectId: "next", kind: "run", create, run: () => 2 });
          return result.status === "started" ? (await result.completion).status : result.reason;
        },
        creation: async () => {
          const result = await peer.store.createSubject({ ...input, id: "next" });
          return result.ok ? result.subject.state : result.reason;
        },
        move: async () => {
          const result = await peer.store.moveSubject({
            subjectId: "done",
            from: "succeeded",
            to: "idle",
            expectedRevision: done.revision,
          });
          return result.ok ? result.subject.state : result.reason;
        },
      }[step];
      expect(await attempt()).toBe("open-subject-exists");
      time += 10;
      expect(await attempt()).toBe(step === "start" ? "succeeded" : "idle");
      expect(await peer.store.getReceipt(stuck.receiptId)).toMatchObject({
        status: "interrupted",
      });
    },
  );

  it("creates only one open subject and reads the same data from a second connection", async () => {
    const states = defineJobStates({ ...STANDARD_JOB_STATES, oneOpenPerWorkspace: true });
    const first = createJobStore(db, { states, now });
    const second = createJobStore(other, { states, now });
    const attempts = await Promise.all([
      first.createSubject({ ...input, data: { count: 1 } }),
      second.createSubject({ ...input, id: "competing", data: { count: 1 } }),
    ]);
    expect(attempts.filter((r) => r.ok)).toHaveLength(1);
    expect(attempts).toContainEqual({ ok: false, reason: "open-subject-exists" });
    const id = attempts[0].ok ? "task" : "competing";
    expect(await second.getSubject(id)).toMatchObject({
      id,
      state: "idle",
      revision: 0,
      data: { count: 1 },
      createdAt: time,
      updatedAt: time,
    });
    expect(await first.createSubject({ ...input, id })).toEqual({
      ok: false,
      reason: "subject-exists",
    });
    expect(await first.createSubject({ ...input, workspaceId: "gone" })).toEqual({
      ok: false,
      reason: "installation-removed",
    });
  });

  it("limits each selected kind independently and leaves other kinds unrestricted", async () => {
    const { run } = STANDARD_JOB_STATES.kinds;
    const states = defineJobStates({
      ...STANDARD_JOB_STATES,
      kinds: { run, other: run, free: run },
      oneOpenPerWorkspace: ["run", "other"],
    });
    const store = createJobStore(db, { states, now });
    for (const kind of ["run", "other", "free"] as const) {
      expect((await store.createSubject({ ...input, id: kind, kind })).ok).toBe(true);
      const second = await store.createSubject({ ...input, id: kind + "-2", kind });
      if (kind === "free") expect(second.ok).toBe(true);
      else expect(second).toEqual({ ok: false, reason: "open-subject-exists" });
    }
  });

  it("allows only a declared move with the exact revision and owner", async () => {
    const states = defineJobStates({
      ...STANDARD_JOB_STATES,
      oneOpenPerWorkspace: ["run"],
      states: [...STANDARD_JOB_STATES.states, "ready"],
      open: [...STANDARD_JOB_STATES.open, "ready"],
      moves: {
        ...STANDARD_JOB_STATES.moves,
        idle: ["running", "ready"],
        ready: ["succeeded"],
        succeeded: ["running", "ready"],
      },
    });
    const first = createJobStore(db, { states, now });
    const second = createJobStore(other, { states, now });
    await first.createSubject(input);
    const move = { subjectId: input.id, from: "idle", to: "ready", expectedRevision: 0 } as const;
    expect(
      await createJobStore<JobStateTableSpec>(db, { states, now }).moveSubject({
        ...move,
        to: "running",
      }),
    ).toEqual({
      ok: false,
      reason: "invalid-transition",
    });
    expect(await second.moveSubject({ ...move, expectedOwner: "wrong" })).toMatchObject({
      ok: false,
      reason: "conflict",
    });
    const dynamic = createJobStore<JobStateTableSpec>(db, { states, now });
    expect(await dynamic.moveSubject({ ...move, to: "failed" })).toEqual({
      ok: false,
      reason: "invalid-transition",
    });
    time++;
    const attempts = await Promise.all([
      first.moveSubject({ ...move, data: { writer: 1 } }),
      second.moveSubject({ ...move, data: { writer: 2 } }),
    ]);
    expect(attempts.filter((r) => r.ok)).toHaveLength(1);
    expect(attempts).toContainEqual({ ok: false, reason: "conflict" });
    const data = { writer: attempts[0].ok ? 1 : 2 };
    expect(await second.getSubject(input.id)).toMatchObject({
      revision: 1,
      state: "ready",
      data,
      updatedAt: time,
    });
    const finish = {
      subjectId: input.id,
      from: "ready",
      to: "succeeded",
      expectedRevision: 1,
    } as const;
    expect(await first.moveSubject({ ...finish, expectedRevision: 0 })).toEqual({
      ok: false,
      reason: "conflict",
    });
    expect(await first.moveSubject(finish)).toMatchObject({
      ok: true,
      subject: { state: "succeeded", revision: 2, data },
    });
    expect((await second.createSubject({ ...input, id: "new" })).ok).toBe(true);
    expect(await first.moveSubject({ ...move, from: "succeeded", expectedRevision: 2 })).toEqual({
      ok: false,
      reason: "open-subject-exists",
    });
    expect(await second.getSubject(input.id)).toMatchObject({ state: "succeeded", revision: 2 });
  });

  it.each(["before", "after"] as const)(
    "cannot renew past the incumbent deadline when stalled %s SQL",
    async (side) => {
      const peer = createJobStore(other, { now });
      const subject = await peer.createSubject(input);
      if (!subject.ok) throw Error(subject.reason);
      const update = (text: string) => text.startsWith("UPDATE clockify_job_leases");
      const stall = async <T>(write: () => Promise<T>) => {
        if (side === "before") time += 2;
        const result = await write();
        if (side === "after") time += 2;
        return result;
      };
      const owner = createJobStore(
        {
          ...db,
          run: (statement) =>
            update(statement.sql) ? stall(() => db.run(statement)) : db.run(statement),
        },
        { now },
      );
      for (const ref of [input.id, subject.subject]) {
        expect(await owner.leaseAcquire(ref, "A", 10)).toEqual({ ok: true });
        time += 9;
        expect(await owner.leaseRenew(ref, "A", 10)).toEqual({ ok: false, reason: "lost-lease" });
        expect(await peer.leaseHolder(ref)).toBeUndefined();
        expect(await other.run(sql("SELECT owner FROM clockify_job_leases"))).toEqual([]);
      }
    },
  );

  it("keeps the original deadline renewable when stopped after token rotation", async () => {
    const peer = createJobStore(other, { now });
    await peer.createSubject(input);
    await peer.leaseAcquire(input.id, "A", 10);
    const deadline = time + 10;
    time += 9;
    let accepting = true;
    const slow = jobLeases(
      {
        ...db,
        async run(query) {
          const rows = await db.run(query);
          if (query.sql.startsWith("UPDATE clockify_job_leases SET token")) accepting = false;
          return rows;
        },
      },
      now,
      10,
      () => accepting,
    );
    expect(await slow.leaseRenew(input.id, "A")).toEqual({ ok: false, reason: "lost-lease" });
    const [row] = await other.run(
      sql("SELECT expires_at, confirmed_until FROM clockify_job_leases"),
    );
    expect([Number(row.expires_at), Number(row.confirmed_until)]).toEqual([deadline, deadline]);
    expect(await peer.leaseRenew(input.id, "A", 10)).toEqual({ ok: true });
    time = deadline;
    expect(await peer.leaseHolder(input.id)).toBe("A");
  });

  it.each(["SELECT", "UPDATE"])(
    "refuses a shorter proposal that expires during the %s reply",
    async (stage) => {
      const peer = createJobStore(other, { now });
      await peer.createSubject(input);
      await peer.leaseAcquire(input.id, "A", 10);
      const slow = createJobStore(
        {
          ...db,
          async run(query) {
            const rows = await db.run(query);
            if (query.sql.startsWith(stage)) time++;
            return rows;
          },
        },
        { now },
      );
      expect(await slow.leaseRenew(input.id, "A", 1)).toEqual({ ok: false, reason: "lost-lease" });
      expect(await peer.leaseHolder(input.id)).toBe("A");
      expect(await peer.leaseRenew(input.id, "A", 10)).toEqual({ ok: true });
    },
  );

  it("confirms a shorter renewal without shortening the existing lease", async () => {
    const peer = createJobStore(other, { now });
    await peer.createSubject(input);
    await peer.leaseAcquire(input.id, "A", 10);
    time++;
    expect(await peer.leaseRenew(input.id, "A", 2)).toEqual({ ok: true });
    time += 8;
    expect(await peer.leaseHolder(input.id)).toBe("A");
    time++;
    expect(await peer.leaseHolder(input.id)).toBeUndefined();
  });

  it.each(["read", "delete"] as const)(
    "preserves a same-owner reacquisition when release stalls at the %s",
    async (stage) => {
      const peer = createJobStore(other, { now });
      const created = await peer.createSubject(input);
      if (!created.ok) throw Error(created.reason);
      const ref = stage === "read" ? created.subject : input.id;
      await peer.leaseAcquire(ref, "A", 10);
      time += 9;
      const replace = async () => {
        time++;
        expect(await peer.leaseAcquire(ref, "A", 10)).toEqual({ ok: true });
      };
      const slow = createJobStore(
        {
          ...db,
          async run(query) {
            if (stage === "delete" && query.sql.startsWith("DELETE")) await replace();
            const rows = await db.run(query);
            if (stage === "read" && query.sql.startsWith("SELECT")) await replace();
            return rows;
          },
        },
        { now },
      );
      expect(await slow.leaseRelease(ref, "A")).toEqual({ ok: false, reason: "lost-lease" });
      expect(await peer.leaseHolder(ref)).toBe("A");
    },
  );

  it("cannot publish an extension after its owner releases and reacquires during confirmation", async () => {
    const peer = createJobStore(other, { now });
    await peer.createSubject(input);
    await peer.leaseAcquire(input.id, "A", 10);
    const slow = createJobStore(
      {
        ...db,
        async run(query) {
          if (query.sql.startsWith("UPDATE clockify_job_leases SET expires_at")) {
            expect(await peer.leaseRelease(input.id, "A")).toEqual({ ok: true });
            expect(await peer.leaseAcquire(input.id, "A", 5)).toEqual({ ok: true });
          }
          return db.run(query);
        },
      },
      { now },
    );
    expect(await slow.leaseRenew(input.id, "A", 20)).toEqual({ ok: false, reason: "lost-lease" });
    expect(await peer.leaseHolder(input.id)).toBe("A");
    time += 5;
    expect(await peer.leaseHolder(input.id)).toBeUndefined();
  });

  it.each(["read", "promote"] as const)(
    "keeps an unconfirmed deadline out of peer fences and takeover during the %s reply",
    async (phase) => {
      const runner = createJobRunner(other, { now, autoRenew: false, leaseMs: 10 });
      await runner.store.createSubject(input);
      const started = await holdJob(runner, "run");
      const peer = runner.store;
      const pause = async () => {
        time += 2;
        expect(await peer.leaseHolder(input.id)).toBeUndefined();
        await expect(started.ctx.fence()).rejects.toMatchObject({ reason: "lost-lease" });
        expect(await peer.leaseAcquire(input.id, "B", 10)).toEqual({ ok: true });
        expect(await peer.leaseRenew(input.id, started.owner, 12)).toMatchObject({
          reason: "lost-lease",
        });
      };
      const slow = createJobStore(
        {
          ...db,
          async run(statement) {
            const rows = await db.run(statement);
            if (statement.sql.startsWith(phase === "read" ? "SELECT" : "UPDATE")) await pause();
            return rows;
          },
        },
        { now },
      );
      time += 9;
      expect(await slow.leaseRenew(input.id, started.owner, 10)).toEqual({
        ok: false,
        reason: "lost-lease",
      });
      expect(await peer.leaseHolder(input.id)).toBe("B");
      expect(await started.finish()).toMatchObject({ status: "interrupted", reason: "lost-lease" });
    },
  );

  it.each(["read", "promote"] as const)(
    "cannot delete a same-owner acquisition with the same proposed expiry after a late %s",
    async (phase) => {
      const peer = createJobStore(other, { now });
      await peer.createSubject(input);
      expect(await peer.leaseAcquire(input.id, "A", 10)).toEqual({ ok: true });
      time += 9;
      let replaced = false;
      const slow = createJobStore(
        {
          ...db,
          async run(query) {
            if (query.sql.startsWith("DELETE FROM clockify_job_leases")) {
              expect(await peer.leaseAcquire(input.id, "A", 8)).toEqual({ ok: true });
              replaced = true;
            }
            const rows = await db.run(query);
            if (query.sql.startsWith(phase === "read" ? "SELECT" : "UPDATE")) time += 2;
            return rows;
          },
        },
        { now },
      );
      expect(await slow.leaseRenew(input.id, "A", 10)).toEqual({ ok: false, reason: "lost-lease" });
      expect(replaced).toBe(true);
      expect(await peer.leaseHolder(input.id)).toBe("A");
      time += 8;
      expect(await peer.leaseHolder(input.id)).toBeUndefined();
    },
  );

  it.each(["reacquire", "renew"] as const)(
    "rejects a stale renewal after a same-owner %s with an unchanged deadline",
    async (operation) => {
      const peer = createJobStore(other, { now });
      await peer.createSubject(input);
      await peer.leaseAcquire(input.id, "A", 10);
      time += 1;
      const slow = createJobStore(
        {
          ...db,
          async run(query) {
            const rows = await db.run(query);
            if (query.sql.startsWith("SELECT")) {
              if (operation === "reacquire") {
                expect(await peer.leaseRelease(input.id, "A")).toEqual({ ok: true });
                expect(await peer.leaseAcquire(input.id, "A", 9)).toEqual({ ok: true });
              } else expect(await peer.leaseRenew(input.id, "A", 9)).toEqual({ ok: true });
            }
            return rows;
          },
        },
        { now },
      );
      expect(await slow.leaseRenew(input.id, "A", 20)).toMatchObject({ reason: "lost-lease" });
      expect(await peer.leaseHolder(input.id)).toBe("A");
      time += 9;
      expect(await peer.leaseHolder(input.id)).toBeUndefined();
    },
  );

  it.each(["observe", "renew", "reacquire", "expire"] as const)(
    "does not revoke a confirmed extension while its publication reply is delayed (%s)",
    async (operation) => {
      const peer = createJobStore(other, { now });
      await peer.createSubject(input);
      await peer.leaseAcquire(input.id, "A", 10);
      time += 9;
      const slow = createJobStore(
        {
          ...db,
          async run(query) {
            const rows = await db.run(query);
            if (query.sql.startsWith("UPDATE clockify_job_leases SET expires_at")) {
              time += operation === "expire" ? 10 : 2;
              if (operation === "expire") {
                expect(await peer.leaseAcquire(input.id, "B", 10)).toEqual({ ok: true });
              } else {
                expect(await peer.leaseHolder(input.id)).toBe("A");
                if (operation === "renew")
                  expect(await peer.leaseRenew(input.id, "A", 8)).toEqual({ ok: true });
                if (operation === "reacquire") {
                  expect(await peer.leaseRelease(input.id, "A")).toEqual({ ok: true });
                  expect(await peer.leaseAcquire(input.id, "A", 8)).toEqual({ ok: true });
                }
              }
            }
            return rows;
          },
        },
        { now },
      );
      expect(await slow.leaseRenew(input.id, "A", 10)).toEqual(
        operation === "expire" ? { ok: false, reason: "lost-lease" } : { ok: true },
      );
      expect(await peer.leaseHolder(input.id)).toBe(operation === "expire" ? "B" : "A");
    },
  );

  it("does not discard a successor's lease when a late renewal is rolled back", async () => {
    const peer = createJobStore(other, { now });
    await peer.createSubject(input);
    expect(await peer.leaseAcquire(input.id, "A", 10)).toEqual({ ok: true });
    time += 9;
    const slow = createJobStore(
      {
        ...db,
        async run(statement) {
          const result = await db.run(statement);
          if (statement.sql.startsWith("UPDATE clockify_job_leases")) {
            time += 10;
            expect(await peer.leaseAcquire(input.id, "B", 20)).toEqual({ ok: true });
          }
          return result;
        },
      },
      { now },
    );
    expect(await slow.leaseRenew(input.id, "A", 10)).toEqual({ ok: false, reason: "lost-lease" });
    expect(await peer.leaseHolder(input.id)).toBe("B");
  });

  it("acquires with one write and keeps the strict boundary for renewal and takeover", async () => {
    const run = vi.fn(db.run.bind(db));
    const first = createJobStore({ ...db, run }, { now });
    const second = createJobStore(other, { now });
    await first.createSubject(input);
    run.mockClear();
    expect(await first.leaseAcquire("task", "a", 10)).toEqual({ ok: true });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0].sql).toMatch(/^INSERT INTO clockify_job_leases/i);
    expect(await first.leaseAcquire("task", "a")).toEqual({ ok: false, reason: "already-running" });
    expect(await second.leaseHolder("task")).toBe("a");
    expect(await second.leaseRelease("task", "b")).toEqual({ ok: false, reason: "lost-lease" });
    expect(await second.leaseRenew("task", "b")).toEqual({ ok: false, reason: "lost-lease" });
    time += 10;
    expect(await first.leaseHolder("task")).toBeUndefined();
    expect(await first.leaseRenew("task", "a", 10)).toEqual({ ok: false, reason: "lost-lease" });
    expect(await first.leaseRelease("task", "a")).toEqual({ ok: false, reason: "lost-lease" });
    expect(await second.leaseAcquire("task", "b")).toEqual({ ok: true });
    expect((await first.leaseRenew("task", "a")).ok).toBe(false);
    expect((await first.leaseRelease("task", "a")).ok).toBe(false);
    time += 119_999;
    expect(await first.leaseHolder("task")).toBe("b");
    expect(await second.leaseRelease("task", "b")).toEqual({ ok: true });
    expect(await first.leaseHolder("task")).toBeUndefined();
  });

  it("runs one body across competing starts and finishes the same receipt", async () => {
    const a = createJobRunner(db, { now, autoRenew: false });
    const b = createJobRunner(other, { now, autoRenew: false });
    await a.store.createSubject(input);
    const gate = barrier();
    const run = vi.fn(async () => {
      await gate.promise;
      return { changed: 4 };
    });
    const start = { subjectId: "task", kind: "run", run } as const;
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).start(start)),
    );
    const started = results.find((r) => r.status === "started")!;
    expect(results.filter((r) => r.status === "started")).toHaveLength(1);
    expect(results.filter((r) => r.status === "refused")).toEqual(
      Array(7).fill({ status: "refused", reason: "already-running" }),
    );
    expect(await b.store.getSubject("task")).toMatchObject({
      state: "running",
      runningOwner: started.owner,
      revision: 1,
    });
    expect(await b.store.getReceipt(started.receiptId)).toMatchObject({
      status: "running",
      owner: started.owner,
      startedAt: time,
    });
    time++;
    gate.resolve();
    expect(await started.completion).toMatchObject({ status: "succeeded", result: { changed: 4 } });
    expect(run).toHaveBeenCalledTimes(1);
    expect(await b.store.getReceipt(started.receiptId)).toMatchObject({
      status: "succeeded",
      result: { changed: 4 },
      finishedAt: time,
    });
    expect(await b.store.getSubject("task")).toMatchObject({ state: "succeeded", revision: 2 });
    expect(await b.store.leaseHolder("task")).toBeUndefined();
  });

  it.each(["takeover", "uninstall", "expiry", "owner", "state"] as const)(
    "uses one query per fence and stops before the next write after %s",
    async (cause) => {
      const run = vi.fn(db.run);
      const runner = createJobRunner({ ...db, run }, { now, autoRenew: false });
      const peer = createJobStore(other, { now });
      await runner.store.createSubject(input);
      const writes: number[] = [];
      let failure: unknown;
      const outcome = await runner.executeOnce({
        subjectId: "task",
        kind: "run",
        async run(ctx) {
          run.mockClear();
          await ctx.fence();
          writes.push(run.mock.calls.length);
          if (cause === "takeover" || cause === "expiry") time += 120001;
          if (cause === "takeover") await peer.leaseAcquire("task", "other");
          if (cause === "uninstall") await other.run(sql("DELETE FROM clockify_installations"));
          if (cause === "owner")
            await other.run(sql("UPDATE clockify_job_subjects SET running_owner = 'other'"));
          if (cause === "state")
            await other.run(sql("UPDATE clockify_job_subjects SET state = 'idle'"));
          run.mockClear();
          try {
            await ctx.fence();
            writes.push(0);
          } catch (error) {
            failure = error;
            writes.push(run.mock.calls.length);
            throw error;
          }
        },
      });
      const reason = cause === "uninstall" ? "installation-removed" : "lost-lease";
      expect(writes).toEqual([1, 1]);
      expect(failure).toBeInstanceOf(JobFenceError);
      expect(failure).toMatchObject({ reason });
      expect(outcome).toMatchObject({ status: "interrupted", reason });
      if (cause === "takeover") expect(await peer.leaseHolder("task")).toBe("other");
    },
  );

  it.each(["startup", "read", "start"] as const)(
    "repairs only after lease expiry on %s and rejects a late finish",
    async (path) => {
      const first = createJobRunner(db, { now, autoRenew: false, leaseMs: 10 });
      const second = createJobRunner(other, { now, autoRenew: false, leaseMs: 10 });
      await first.store.createSubject(input);
      const run = await holdJob(first, "run");
      expect(await second.repairInterrupted()).toBe(0);
      expect(await second.store.getSubject(input.id)).toMatchObject({
        status: "running",
        runningOwner: run.owner,
      });
      time += 9;
      expect(await second.repairInterrupted()).toBe(0);
      time++;
      if (path === "startup") {
        expect(await second.repairInterrupted()).toBe(1);
        expect(await second.repairInterrupted()).toBe(0);
      }
      if (path !== "start") {
        expect(await second.store.getSubject(input.id)).toMatchObject({
          state: "interrupted",
          revision: 2,
        });
        expect(await second.store.leaseHolder(input.id)).toBeUndefined();
      }
      expect(
        await second.executeOnce({ subjectId: input.id, kind: "run", run: () => "new" }),
      ).toMatchObject({ status: "succeeded", result: "new" });
      expect(await second.store.getReceipt(run.receiptId)).toMatchObject({
        status: "interrupted",
        error: INTERRUPTED_JOB_MESSAGE,
        finishedAt: time,
      });
      expect(await run.finish()).toMatchObject({ status: "interrupted", reason: "lost-lease" });
      expect(await first.store.getSubject(input.id)).toMatchObject({
        state: "succeeded",
        revision: 4,
      });
    },
  );

  it("claims unsent, marks sent before dispatch, and only reads back a crashed send", async () => {
    const peer = createJobRunner(other, { now, autoRenew: false });
    const observations: unknown[] = [];
    const runner = createJobRunner(
      {
        ...db,
        async run(item) {
          const rows = await db.run(item);
          if (item.sql.includes("INSERT INTO clockify_job_rows")) {
            observations.push(await peer.store.getRow("task", "item"));
          }
          return rows;
        },
      },
      { now, autoRenew: false, leaseMs: 10 },
    );
    await runner.store.createSubject(input);
    const inFlight = barrier();
    const reply = barrier();
    const send = vi.fn(async () => {
      observations.push(await peer.store.getRow("task", "item"));
      inFlight.resolve();
      await reply.promise;
      return { status: "created" as const, value: { id: "late" } };
    });
    const item = { rowKey: "item", marker: "original", send };
    const first = await runner.start({
      subjectId: "task",
      kind: "run",
      run: (ctx) => ctx.processRow(item),
    });
    if (first.status !== "started") throw new Error(first.reason);
    try {
      await Promise.race([inFlight.promise, first.completion]);
      expect(observations).toMatchObject([
        { status: "pending", attempt: "unsent", owner: first.owner },
        { status: "pending", attempt: "sent", owner: first.owner },
      ]);
      time += 11;
      expect(await peer.repairInterrupted()).toBe(1);
      const readBack = vi.fn(async () => ({ status: "found", value: { id: "adopted" } }) as const);
      const resume = () =>
        peer.executeOnce({
          subjectId: "task",
          kind: "run",
          run: (ctx) => ctx.processRow({ ...item, marker: "changed", readBack }),
        });
      // The first worker's send may still be in flight until its lease end plus the attempt deadline.
      expect(await resume()).toMatchObject({
        status: "succeeded",
        result: { status: "possibly-committed", reason: "sent" },
      });
      expect(readBack).not.toHaveBeenCalled();
      time += 15_000;
      const expected = { status: "created", targetId: "adopted", marker: "original" };
      expect(await resume()).toMatchObject({ status: "succeeded", result: expected });
      expect(await resume()).toMatchObject({ status: "succeeded", result: expected });
      expect(readBack).toHaveBeenCalledTimes(1);
      expect(readBack).toHaveBeenCalledWith(
        "original",
        expect.objectContaining({ marker: "original", updatedAt: 1000 }),
      );
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      reply.resolve();
      await first.completion;
    }
    expect(await peer.store.getRow("task", "item")).toMatchObject({
      status: "created",
      targetId: "adopted",
    });
  });

  it("never sends after the lease that claimed the send ended, and never refuses a row a stale send may still land (TLA-TS-01 V5)", async () => {
    const peer = createJobRunner(other, { now, autoRenew: false });
    // The worker stalls right after the statement that claims the send, until its lease has ended.
    const runner = createJobRunner(
      {
        ...db,
        async run(item) {
          const rows = await db.run(item);
          if (item.sql.includes("SET attempt = 'sent'")) time += 11;
          return rows;
        },
      },
      { now, autoRenew: false, leaseMs: 10 },
    );
    await runner.store.createSubject(input);
    const send = vi.fn(async (_marker: string, { signal }: { signal: AbortSignal }) => {
      expect(signal.aborted).toBe(false);
      return { status: "created" as const, value: { id: "late" } };
    });
    const first = await runner.executeOnce({
      subjectId: "task",
      kind: "run",
      run: (ctx) => ctx.processRow({ rowKey: "item", marker: "m", send }),
    });
    expect(first).toMatchObject({ status: "interrupted" });
    expect(send).not.toHaveBeenCalled();
    expect(await peer.store.getRow("task", "item")).toMatchObject({
      status: "pending",
      attempt: "sent",
    });

    const readBack = vi.fn(async () => ({ status: "absent", confirmed: true }) as const);
    const resume = () =>
      peer.executeOnce({
        subjectId: "task",
        kind: "run",
        run: (ctx) => ctx.processRow({ rowKey: "item", marker: "m", send, readBack }),
      });
    // A takeover does not read the attempt back while a send claimed under the old lease could land.
    expect(await resume()).toMatchObject({
      status: "succeeded",
      result: { status: "possibly-committed", reason: "sent" },
    });
    expect(readBack).not.toHaveBeenCalled();
    time += 15_000;
    expect(await resume()).toMatchObject({ status: "succeeded", result: { status: "refused" } });
    expect(readBack).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a row in the next run when the fence stopped its write before it left", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    const peer = createJobRunner(other, { now, autoRenew: false });
    await runner.store.createSubject(input);
    const run = (worker: typeof runner, rowKey: string, send: ProcessRow["send"]) =>
      worker.executeOnce({
        subjectId: "task",
        kind: "run",
        run: (ctx) => ctx.processRow({ rowKey, marker: "m", send }),
      });
    const stopped = async (rowKey: string, notSent: boolean) => {
      const result = await run(runner, rowKey, async () => {
        const error = new JobFenceError("lost-lease", notSent);
        // The Clockify SDK's `runWrite` returns the error.
        if (rowKey === "returned")
          return { status: "refused", reason: { kind: "not-sent" }, error };
        if (rowKey === "taken")
          await other.run(
            sql("UPDATE clockify_job_rows SET owner = 'replacement' WHERE row_key = 'taken'"),
          );
        throw error;
      });
      expect(result).toMatchObject({ status: "interrupted", reason: "lost-lease" });
      return peer.store.getRow("task", rowKey);
    };
    for (const rowKey of ["waiting", "returned"])
      expect(await stopped(rowKey, true)).toMatchObject({ status: "pending", attempt: "unsent" });
    // `ctx.fence()` after the write throws the same error, and that write may have been applied.
    expect(await stopped("after", false)).toMatchObject({ status: "pending", attempt: "sent" });
    // Another worker took the row over meanwhile, so it decides.
    expect(await stopped("taken", true)).toMatchObject({ attempt: "sent", owner: "replacement" });

    const send = vi.fn(() => ({ status: "created" as const, targetId: "one" }));
    expect(await run(peer, "waiting", send)).toMatchObject({
      status: "succeeded",
      result: { status: "created", targetId: "one" },
    });
    for (const rowKey of ["after", "taken"])
      expect(await run(peer, rowKey, send)).toMatchObject({
        status: "succeeded",
        result: { status: "possibly-committed", reason: "sent" },
      });
    expect(send).toHaveBeenCalledOnce();
  });

  it("drains with renewal, fences new writes and interrupts blocked work at the deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const renewed = barrier();
    const run = vi.fn(async (query: SqlStatement) => {
      const rows = await db.run(query);
      if (query.sql.startsWith("UPDATE clockify_job_leases SET expires_at")) renewed.resolve();
      return rows;
    });
    const runner = createJobRunner(
      { ...db, run },
      {
        now,
        autoRenew: true,
        leaseMs: 100,
        renewIntervalMs: 20,
        shutdownWaitMs: 50,
        maxConcurrentJobs: 1,
      },
    );
    await runner.store.createSubject(input);
    const started = await holdJob(runner, "run");
    expect(runner.lifecycle).toBe("accepting");
    const next = { subjectId: "other", kind: "run", run: vi.fn() } as const;
    expect(await runner.start(next)).toEqual({ status: "refused", reason: "too-many-jobs" });
    time += 60;
    const draining = runner.shutdown();
    expect(runner.lifecycle).toBe("draining");
    expect(runner.shutdown()).toBe(draining);
    expect(runner.lifecycle).toBe("draining");
    expect(await runner.start(next)).toEqual({ status: "refused", reason: "shutting-down" });
    run.mockClear();
    await expect(started.ctx.fence()).rejects.toMatchObject({ reason: "shutting-down" });
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(run).toHaveBeenCalled();
    await renewed.promise;
    const [lease] = await db.run(sql("SELECT confirmed_until FROM clockify_job_leases"));
    expect(Number(lease.confirmed_until)).toBe(time + 100);
    await vi.advanceTimersByTimeAsync(12);
    expect(runner.lifecycle).toBe("draining");
    await vi.advanceTimersByTimeAsync(1);
    await draining;
    expect(runner.lifecycle).toBe("stopped");
    expect(await started.completion).toMatchObject({
      status: "interrupted",
      reason: "shutting-down",
    });
    expect(await runner.store.getReceipt(started.receiptId)).toMatchObject({
      status: "interrupted",
      error: INTERRUPTED_JOB_MESSAGE,
    });
    expect(await runner.store.getSubject("task")).toMatchObject({
      state: "interrupted",
      revision: 2,
    });
    expect(await runner.store.leaseHolder("task")).toBeUndefined();
  });

  it("uses the single-step preset and a timer-free invocation with a bridge write fence", async () => {
    const uses = ["projects.create"];
    const preset = job({
      id: "backfill",
      concurrency: "one-per-workspace",
      uses,
      run: async ({ writeFence }) => {
        await writeFence();
        return 5;
      },
    });
    uses.push("later");
    expect(preset.uses).toEqual(["projects.create"]);
    const runner = createJobRunner(db, { ...preset, now, autoRenew: false });
    await runner.store.createSubject(input);
    expect(await runner.store.createSubject({ ...input, id: "duplicate" })).toEqual({
      ok: false,
      reason: "open-subject-exists",
    });
    const timer = vi.spyOn(globalThis, "setInterval");
    try {
      expect(await runner.executeOnce({ ...preset, subjectId: "task" })).toMatchObject({
        status: "succeeded",
        result: 5,
      });
      expect(timer).not.toHaveBeenCalled();
    } finally {
      timer.mockRestore();
    }
    expect((await runner.store.createSubject({ ...input, id: "new" })).ok).toBe(true);
    expect(await runner.executeOnce({ ...preset, subjectId: "task" })).toEqual({
      status: "refused",
      reason: "open-subject-exists",
    });
    expect(await runner.store.leaseHolder("task")).toBeUndefined();
  });

  it("shares a concurrent claim for the same key without sending or reconciling twice", async () => {
    const runner = createJobRunner(db, { now });
    await runner.store.createSubject(input);
    const send = vi.fn(() => ({ status: "created" as const, targetId: "one" }));
    const readBack = vi.fn(() => ({ status: "absent" as const }));
    const row = { rowKey: "same", marker: "marker", send, readBack };
    const result = await runner.executeOnce({
      subjectId: "task",
      kind: "run",
      run: ({ processRow }) => Promise.all([processRow(row), processRow(row)]),
    });
    expect(result).toMatchObject({
      status: "succeeded",
      result: Array(2).fill({ status: "created", targetId: "one" }),
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(readBack).not.toHaveBeenCalled();
  });

  it("stores uncertain transport failures and retries only the marker search", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    await runner.store.createSubject(input);
    const send = vi.fn(() => {
      throw new Error("disconnected");
    });
    const search = vi
      .fn()
      .mockRejectedValueOnce(new Error("read failed"))
      .mockResolvedValueOnce({ status: "unreadable", reason: "blocked", error: new Error() })
      .mockResolvedValueOnce({ status: "absent" })
      .mockResolvedValueOnce({ status: "absent", confirmed: true });
    const start = () =>
      runner.executeOnce({
        subjectId: "task",
        kind: "run",
        run: ({ processRow }) => processRow({ rowKey: "r", marker: "m", send, readBack: search }),
      });
    for (const status of [
      "possibly-committed",
      "possibly-committed",
      "possibly-committed",
      "refused",
      "refused",
    ]) {
      expect(await start()).toMatchObject({ status: "succeeded", result: { status } });
      expect(await runner.store.getRow("task", "r")).toMatchObject({ status });
    }
    expect(send).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledTimes(4);
  });

  it("reopens only settled rows for one more send, and lists rows in key order", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    await runner.store.createSubject(input);
    const send = vi.fn(async (marker: string) =>
      marker === "lost"
        ? ({ status: "possibly-committed", cause: "timeout" } as const)
        : ({ status: "created", value: { id: `id-${marker}` } } as const),
    );
    const result = await runner.executeOnce({
      subjectId: "task",
      kind: "run",
      async run({ processRow, releaseRow }) {
        const created = await processRow({ rowKey: "b", marker: "first", send });
        const known = await processRow({ rowKey: "b", marker: "other", send });
        await processRow({ rowKey: "a", marker: "lost", send });
        const uncertain = await releaseRow("a");
        const missing = await releaseRow("none");
        const reopened = await releaseRow("b");
        const again = await processRow({ rowKey: "b", marker: "second", send });
        return { created, known, uncertain, missing, reopened, again };
      },
    });
    expect(result).toMatchObject({
      status: "succeeded",
      result: {
        created: { status: "created", targetId: "id-first" },
        known: { status: "created", targetId: "id-first", marker: "first" },
        uncertain: false,
        missing: false,
        reopened: true,
        again: { status: "created", targetId: "id-second", marker: "second" },
      },
    });
    expect(send).toHaveBeenCalledTimes(3);
    expect((await runner.store.listRows("task")).map((row) => [row.rowKey, row.status])).toEqual([
      ["a", "possibly-committed"],
      ["b", "created"],
    ]);
    expect(await runner.store.listRows("task", { after: "a", limit: 1 })).toMatchObject([
      { rowKey: "b" },
    ]);
    expect(await runner.store.listRows("no-subject")).toEqual([]);
    await expect(runner.store.listRows("task", { limit: 0 })).rejects.toThrow(RangeError);
  });

  it("leaves an expired lease for repair instead of letting the former owner interrupt", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false, leaseMs: 1, shutdownWaitMs: 0 });
    await runner.store.createSubject(input);
    const started = await holdJob(runner, "run");
    time += 2;
    await runner.shutdown();
    expect(await runner.repairInterrupted()).toBe(1);
    expect(await runner.store.getReceipt(started.receiptId)).toMatchObject({
      status: "interrupted",
    });
  });

  it.each(["revision", "lease", "uninstall"] as const)(
    "prevents a stray receipt when %s changes just before the start transaction",
    async (what) => {
      const peer = createJobStore(other, { now });
      const atomic = vi.fn<SqlDatabase["atomic"]>(async (statements) => {
        if (what === "revision")
          await other.run(sql("UPDATE clockify_job_subjects SET revision = 1 WHERE id = 'task'"));
        if (what === "lease") {
          time += 11;
          await peer.leaseAcquire("task", "new");
        }
        if (what === "uninstall") await other.run(sql("DELETE FROM clockify_installations"));
        return db.atomic(statements);
      });
      const runner = createJobRunner({ ...db, atomic }, { now, leaseMs: 10, autoRenew: false });
      await peer.createSubject(input);
      const run = vi.fn();
      const result = await runner.start({ subjectId: "task", kind: "run", run });
      const reason = {
        revision: "conflict",
        lease: "lost-lease",
        uninstall: "installation-removed",
      }[what];
      expect(result).toEqual({ status: "refused", reason });
      expect(run).not.toHaveBeenCalled();
      expect(atomic).toHaveBeenCalledTimes(1);
      expect(await other.run(sql("SELECT id FROM clockify_job_receipts"))).toEqual([]);
      expect(await peer.leaseHolder("task")).toBe(what === "lease" ? "new" : undefined);
    },
  );

  it.each(["claim", "sent", "takeover"] as const)(
    "checks the fence after %s before the next callback",
    async (step) => {
      const peer = createJobRunner(other, { now, autoRenew: false });
      await peer.store.createSubject(input);
      const row = { rowKey: "source", marker: "original" };
      if (step === "takeover")
        await peer.executeOnce({
          subjectId: "task",
          kind: "run",
          run: ({ processRow }) =>
            processRow({
              ...row,
              send: () => ({ status: "possibly-committed", cause: "timeout" }),
            }),
        });
      const match = step === "sent" ? "UPDATE clockify_job_rows" : "INSERT INTO clockify_job_rows";
      const runner = createJobRunner(
        {
          ...db,
          async run(item) {
            const rows = await db.run(item);
            if (item.sql.startsWith(match)) {
              time += 11;
              await peer.store.leaseAcquire("task", "peer");
            }
            return rows;
          },
        },
        { now, leaseMs: 10, autoRenew: false },
      );
      const send = vi.fn(() => ({ status: "created" as const, targetId: "only-once" }));
      const readBack = vi.fn(() => ({ status: "absent" as const }));
      const work = {
        subjectId: "task",
        kind: "run",
        run: ({ processRow }: JobContext) => processRow({ ...row, send, readBack }),
      } as const;
      expect(await runner.executeOnce(work)).toMatchObject({
        status: "interrupted",
        reason: "lost-lease",
      });
      expect(send).not.toHaveBeenCalled();
      expect(readBack).not.toHaveBeenCalled();
      await peer.store.leaseRelease("task", "peer");
      // An attempt claimed but never answered is read back after its lease end plus the attempt deadline.
      if (step === "sent") time += 15_000;
      expect(await peer.executeOnce(work)).toMatchObject({ status: "succeeded" });
      expect(send).toHaveBeenCalledTimes(step === "claim" ? 1 : 0);
      expect(readBack).toHaveBeenCalledTimes(step === "claim" ? 0 : 1);
    },
  );

  it("does not report or repair an expired predecessor under a live replacement lease", async () => {
    const first = createJobRunner(db, { now, autoRenew: false, leaseMs: 10 });
    await first.store.createSubject(input);
    const old = await holdJob(first, "run");
    time += 10;
    expect(await first.store.leaseAcquire(input.id, "replacement")).toEqual({ ok: true });
    const acquisitions = vi.fn();
    const peer = createJobRunner(
      {
        ...other,
        run(query) {
          if (query.sql.startsWith("INSERT INTO clockify_job_leases")) acquisitions();
          return other.run(query);
        },
      },
      { now, autoRenew: false },
    );
    await expect(peer.store.getSubject(input.id)).rejects.toMatchObject({
      name: "JobRepairPendingError",
    });
    await expect(peer.store.getReceipt(old.receiptId)).rejects.toMatchObject({
      name: "JobRepairPendingError",
    });
    expect(await peer.repairInterrupted()).toBe(0);
    expect(await peer.start({ subjectId: input.id, kind: "run", run: vi.fn() })).toEqual({
      status: "refused",
      reason: "already-running",
    });
    expect(acquisitions).not.toHaveBeenCalled();
    expect(await peer.store.leaseHolder(input.id)).toBe("replacement");
    expect(await old.finish()).toMatchObject({ status: "interrupted", reason: "lost-lease" });
    expect(await first.store.leaseRelease(input.id, "replacement")).toEqual({ ok: true });
    expect(await peer.store.getSubject(input.id)).toMatchObject({ state: "interrupted" });
    expect(await peer.store.getReceipt(old.receiptId)).toMatchObject({ status: "interrupted" });
    expect(acquisitions).toHaveBeenCalledOnce();
  });

  it("can repair a stale receipt when it is read directly", async () => {
    const runner = createJobRunner(db, { now, leaseMs: 5, autoRenew: false });
    const peer = createJobStore(other, { now });
    await runner.store.createSubject(input);
    const run = await holdJob(runner, "run");
    time += 6;
    expect(await peer.getReceipt(run.receiptId)).toMatchObject({
      status: "interrupted",
      error: INTERRUPTED_JOB_MESSAGE,
    });
    expect(await peer.repairInterrupted()).toBe(0);
  });

  it("always repairs a multi-step workflow by the running receipt kind on read", async () => {
    const states = defineJobStates({
      states: ["ready", "fetching", "review", "saving", "done", "retry"],
      initial: "ready",
      open: ["ready", "fetching", "review", "saving", "retry"],
      oneOpenPerWorkspace: ["fetch"],
      moves: {
        ready: ["fetching"],
        fetching: ["ready", "review"],
        review: ["saving"],
        saving: ["retry", "done"],
        done: [],
        retry: ["saving"],
      },
      kinds: {
        fetch: {
          from: ["ready"],
          running: "fetching",
          succeeded: "review",
          failed: "ready",
          interrupted: "ready",
        },
        save: {
          from: ["review", "retry"],
          running: "saving",
          succeeded: "done",
          failed: "retry",
          interrupted: "retry",
        },
      },
    });
    const runner = createJobRunner(db, { states, now, autoRenew: false, leaseMs: 10 });
    const peer = createJobRunner(other, { states, now, autoRenew: false, leaseMs: 10 });
    await runner.store.createSubject({ ...input, kind: "fetch" });
    const save = { subjectId: "task", kind: "save", run: () => 22 } as const;
    expect(await peer.start(save)).toEqual({ status: "refused", reason: "invalid-state" });
    expect(await runner.executeOnce({ ...save, kind: "fetch" })).toMatchObject({
      status: "succeeded",
      result: 22,
    });
    expect(await peer.start({ ...save, expectedRevision: 1 })).toEqual({
      status: "refused",
      reason: "conflict",
    });
    const started = await holdJob(runner, "save");
    time += 11;
    expect(await peer.store.getSubject("task")).toMatchObject({
      kind: "save",
      state: "retry",
      revision: 4,
    });
    expect(await peer.store.getReceipt(started.receiptId)).toMatchObject({
      kind: "save",
      status: "interrupted",
    });
    expect(await peer.repairInterrupted()).toBe(0);
    expect(await peer.store.getSubject("task")).toMatchObject({
      kind: "save",
      state: "retry",
      revision: 4,
    });
    expect(await peer.executeOnce(save)).toMatchObject({ status: "succeeded" });
    await started.finish();
    expect(await runner.store.getSubject("task")).toMatchObject({ state: "done", revision: 6 });
  });

  const progressStates = defineJobStates({
    ...STANDARD_JOB_STATES,
    moves: {
      ...STANDARD_JOB_STATES.moves,
      running: ["running", ...STANDARD_JOB_STATES.moves.running],
    },
  });

  it("preserves an owner's guarded progress when it finishes the job", async () => {
    const runner = createJobRunner(db, { states: progressStates, now, autoRenew: false });
    await runner.store.createSubject(input);
    const result = await runner.executeOnce({
      kind: "run",
      subjectId: "task",
      async run({ store, owner }) {
        const change = {
          subjectId: "task",
          from: "running",
          to: "running",
          expectedRevision: 1,
          data: { rows: 2 },
        } as const;
        const wrong = await store.moveSubject({ ...change, expectedOwner: "different" });
        const right = await store.moveSubject({ ...change, expectedOwner: owner });
        return [wrong.ok, right.ok];
      },
    });
    expect(result).toMatchObject({ status: "succeeded", result: [false, true] });
    expect(await runner.store.getSubject("task")).toMatchObject({
      state: "succeeded",
      revision: 3,
      data: { rows: 2 },
    });
  });

  it.each([false, true])(
    "closes a superseded receipt after an owned move (progress allowed: %s)",
    async (progress) => {
      const states = progress ? progressStates : STANDARD_JOB_STATES;
      const runner = createJobRunner(db, { states, now, autoRenew: false });
      await runner.store.createSubject(input);
      const result = await runner.executeOnce({
        subjectId: "task",
        kind: "run",
        async run({ owner, store, fence }) {
          const move = await store.moveSubject({
            subjectId: "task",
            from: "running",
            to: "failed",
            expectedRevision: 1,
            expectedOwner: owner,
          });
          if (!move.ok) throw new Error(move.reason);
          await fence();
        },
      });
      if (result.status === "refused") throw new Error(result.reason);
      expect(result).toMatchObject({ status: "interrupted", reason: "lost-lease" });
      expect(await runner.store.getSubject("task")).toMatchObject({ state: "failed", revision: 2 });
      expect(await runner.store.getReceipt(result.receiptId)).toMatchObject({
        status: "interrupted",
      });
      expect(await runner.store.leaseHolder("task")).toBeUndefined();
    },
  );

  it("keeps the recorded result and frees the slot if releasing the lease fails", async () => {
    const runner = createJobRunner(
      {
        ...db,
        async run(item) {
          if (item.sql.startsWith("DELETE FROM clockify_job_leases")) throw new Error("offline");
          return db.run(item);
        },
      },
      { now, autoRenew: false, leaseMs: 5, maxConcurrentJobs: 1 },
    );
    const store = runner.store;
    await store.createSubject(input);
    const result = await runner.executeOnce({ subjectId: "task", kind: "run", run: () => 42 });
    if (result.status === "refused") throw new Error(result.reason);
    expect(await store.getReceipt(result.receiptId)).toMatchObject({
      status: "succeeded",
      result: 42,
    });
    time += 6;
    const next = await runner.executeOnce({
      subjectId: "task",
      kind: "run",
      run: () => {
        throw new Error("private provider text");
      },
    });
    if (next.status === "refused") throw new Error(next.reason);
    expect(await store.getReceipt(next.receiptId)).toMatchObject({
      status: "failed",
      error: "The job failed.",
    });
    expect(await store.getSubject("task")).toMatchObject({ state: "failed", revision: 4 });
  });

  it("keeps renewing after a failed tick without extending a replacement lease", async () => {
    let attempts = 0;
    const renewed = barrier();
    const takeover = barrier();
    const refused = barrier();
    const runner = createJobRunner(
      {
        ...db,
        async run(query) {
          if (!query.sql.startsWith("UPDATE clockify_job_leases SET token") || time === 1000)
            return db.run(query);
          if (++attempts === 1) throw new Error("try again");
          if (attempts > 2) {
            renewed.resolve();
            await takeover.promise;
          }
          const rows = await db.run(query);
          if (!rows.length) refused.resolve();
          return rows;
        },
      },
      { now, leaseMs: 100, renewIntervalMs: 10, autoRenew: true },
    );
    const peer = createJobStore(other, { now });
    await peer.createSubject(input);
    const started = await holdJob(runner, "run");
    time += 70;
    try {
      await renewed.promise;
      expect(attempts).toBeGreaterThanOrEqual(2);
      time += 40;
      expect(await peer.leaseHolder("task")).toBe(started.owner);
      time += 61;
      expect(await peer.leaseAcquire("task", "other")).toEqual({ ok: true });
    } finally {
      takeover.resolve();
    }
    await refused.promise;
    expect(await started.finish()).toMatchObject({ status: "interrupted", reason: "lost-lease" });
    expect(await peer.leaseHolder("task")).toBe("other");
  });

  it.each(["before lease", "before begin", "during begin", "after begin"] as const)(
    "drains admission paused %s before closing its database",
    async (phase) => {
      const paused = barrier(),
        resume = barrier();
      const pause = async () => {
        paused.resolve();
        await resume.promise;
      };
      let releases = 0;
      const creating = phase === "during begin" || phase === "after begin";
      const runner = createJobRunner(
        {
          ...db,
          async run(query) {
            if (query.sql.startsWith("DELETE FROM clockify_job_leases")) releases++;
            if (!query.sql.startsWith("INSERT INTO clockify_job_leases")) return db.run(query);
            if (phase === "before lease") await pause();
            const result = await db.run(query);
            if (phase === "before begin") await pause();
            return result;
          },
          async atomic(queries) {
            if (!queries.some((q) => q.sql.includes("INSERT INTO clockify_job_receipts")))
              return db.atomic(queries);
            if (phase === "during begin") await pause();
            const result = await db.atomic(queries);
            if (phase === "after begin") await pause();
            return result;
          },
        },
        { now, autoRenew: false, shutdownWaitMs: 1000 },
      );
      if (!creating) await runner.store.createSubject(input);
      const run = vi.fn();
      const admission = runner.start({
        subjectId: "task",
        kind: "run",
        run,
        create: creating ? input : undefined,
      });
      await Promise.race([paused.promise, admission]);
      const draining = runner.shutdown();
      let closed = false;
      const closing = draining.then(() => {
        closed = true;
      });
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(runner.lifecycle).toBe("draining");
        expect(closed).toBe(false);
        expect(releases).toBe(0);
      } finally {
        resume.resolve();
        await closing;
      }
      expect(await admission).toEqual({ status: "refused", reason: "shutting-down" });
      expect(releases).toBe(1);
      expect(run).not.toHaveBeenCalled();
      expect(await other.run(sql("SELECT owner FROM clockify_job_leases"))).toEqual([]);
      expect(await other.run(sql("SELECT status FROM clockify_job_receipts"))).toEqual(
        creating ? [{ status: "interrupted" }] : [],
      );
      expect(
        await other.run(sql("SELECT state, running_owner FROM clockify_job_subjects")),
      ).toEqual([{ state: creating ? "interrupted" : "idle", running_owner: null }]);
    },
  );

  describe("fencedAtomic", () => {
    const effects = sql("SELECT id FROM fenced_effects ORDER BY id");
    beforeEach(async () => {
      await db.run(sql("CREATE TABLE IF NOT EXISTS fenced_effects (id TEXT PRIMARY KEY)"));
      await db.run(sql("DELETE FROM fenced_effects"));
    });

    /** A store whose next transaction first runs `inject` on the second connection. */
    function interrupting() {
      let inject: (() => Promise<unknown>) | undefined;
      const wrapped: SqlDatabase = {
        dialect: db.dialect,
        run: (statement) => db.run(statement),
        async atomic(statements) {
          const step = inject;
          inject = undefined;
          await step?.();
          return db.atomic(statements);
        },
      };
      return { wrapped, before: (step: () => Promise<unknown>) => (inject = step) };
    }

    const endings = {
      "lost-lease": () => other.run(sql("DELETE FROM clockify_job_leases")),
      "installation-removed": () =>
        other.run(sql("UPDATE clockify_installations SET status = 'INACTIVE'")),
    } as const;

    it.each(Object.keys(endings) as (keyof typeof endings)[])(
      "commits nothing when ownership ends between the last check and the commit: %s",
      async (reason) => {
        for (const mode of ["unfenced control", "fenced"] as const) {
          await db.run(sql("DELETE FROM clockify_job_subjects"));
          await db.run(sql("UPDATE clockify_installations SET status = 'ACTIVE'"));
          const { wrapped, before } = interrupting();
          const runner = createJobRunner(wrapped, { now, autoRenew: false });
          await runner.store.createSubject(input);
          const write = [sql("INSERT INTO fenced_effects (id) VALUES (?)", [mode])];
          const result = await runner.executeOnce({
            subjectId: "task",
            kind: "run",
            async run(ctx) {
              await ctx.fence();
              before(endings[reason]);
              if (mode === "fenced") await ctx.fencedAtomic(write);
              else await ctx.db.atomic(write);
              return "done";
            },
          });
          const rows = await other.run(effects);
          if (mode === "fenced") {
            expect(result).toMatchObject({ status: "interrupted", reason });
            expect(rows).toEqual([]);
          } else {
            // The planted fault opens the window: a plain transaction after the check commits.
            expect(rows).toEqual([{ id: mode }]);
          }
          await db.run(sql("DELETE FROM fenced_effects"));
        }
      },
    );

    it("commits every statement and returns their rows while the run owns the job", async () => {
      const runner = createJobRunner(db, { now, autoRenew: false });
      await runner.store.createSubject(input);
      const result = await runner.executeOnce({
        subjectId: "task",
        kind: "run",
        run: (ctx) =>
          ctx.fencedAtomic([
            sql("INSERT INTO fenced_effects (id) VALUES (?) RETURNING id", ["a"]),
            sql("INSERT INTO fenced_effects (id) VALUES (?) RETURNING id", ["b"]),
          ]),
      });
      expect(result).toMatchObject({ status: "succeeded", result: [[{ id: "a" }], [{ id: "b" }]] });
      expect(await other.run(effects)).toEqual([{ id: "a" }, { id: "b" }]);
    });

    it("passes on an application statement error and rolls back its transaction", async () => {
      const runner = createJobRunner(db, { now, autoRenew: false });
      await runner.store.createSubject(input);
      const result = await runner.executeOnce({
        subjectId: "task",
        kind: "run",
        async run(ctx) {
          const duplicate = sql("INSERT INTO fenced_effects (id) VALUES ('same')");
          await expect(ctx.fencedAtomic([duplicate, duplicate])).rejects.not.toBeInstanceOf(
            JobFenceError,
          );
          return (await ctx.db.run(effects)).length;
        },
      });
      expect(result).toMatchObject({ status: "succeeded", result: 0 });
    });

    it("refuses before the transaction when the lease has already expired", async () => {
      const runner = createJobRunner(db, { now, autoRenew: false });
      await runner.store.createSubject(input);
      const result = await runner.executeOnce({
        subjectId: "task",
        kind: "run",
        async run(ctx) {
          time += 10 * 60_000;
          await ctx.fencedAtomic([sql("INSERT INTO fenced_effects (id) VALUES ('late')")]);
        },
      });
      expect(result).toMatchObject({ status: "interrupted", reason: "lost-lease" });
      expect(await other.run(effects)).toEqual([]);
    });
  });

  it("labels a run interrupted when a client wraps the fence error", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    await runner.store.createSubject(input);
    const result = await runner.executeOnce({
      subjectId: "task",
      kind: "run",
      run() {
        throw new Error("request failed", {
          cause: new JobFenceError("installation-removed"),
        });
      },
    });
    expect(result).toMatchObject({ status: "interrupted", reason: "installation-removed" });
    expect(jobFenceErrorOf(new Error("plain"))).toBeUndefined();
  });

  it("deletes all job records with the installation and fences the next row before claim", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    await runner.store.createSubject(input);
    const send = vi.fn(() => ({ status: "created" as const, value: { id: "ok" } }));
    const result = await runner.executeOnce({
      subjectId: "task",
      kind: "run",
      async run({ processRow }) {
        await processRow({ rowKey: "1", marker: "m1", send });
        await other.run(
          sql("DELETE FROM clockify_installations WHERE workspace_id = ? AND addon_id = ?", [
            "ws",
            "addon",
          ]),
        );
        return processRow({ rowKey: "2", marker: "m2", send });
      },
    });
    expect(result).toMatchObject({ status: "interrupted", reason: "installation-removed" });
    expect(send).toHaveBeenCalledTimes(1);
    for (const table of ["subjects", "leases", "receipts", "rows"])
      expect(await db.run(sql(`SELECT * FROM clockify_job_${table}`))).toEqual([]);
  });

  describe("the receipts of a subject that starts again and again", () => {
    const DAY = 86_400_000;
    const start = { subjectId: "task", kind: "run", run: () => "new" } as const;
    beforeEach(async () => {
      time = Date.UTC(2026, 11, 16);
      await createJobStore(db, { now }).createSubject(input);
    });
    const ids = async () =>
      (
        await other.run(
          sql("SELECT id FROM clockify_job_receipts WHERE subject_id = 'task' ORDER BY started_at"),
        )
      ).map(({ id }) => id);

    /** The receipts of earlier runs, one each `every` ms up to now: `earlier-1` is the latest one. */
    const earlier = (count: number, every: number, status = "succeeded") =>
      other.run(
        sql(
          `WITH RECURSIVE runs(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM runs WHERE n < ?)
          INSERT INTO clockify_job_receipts
            (id, subject_id, generation, workspace_id, addon_id, kind, owner, status, started_at)
          SELECT 'earlier-' || n, s.id, s.generation, s.workspace_id, s.addon_id, s.kind, 'earlier', ?,
            CAST(? AS BIGINT) - n * CAST(? AS BIGINT)
          FROM runs, clockify_job_subjects s WHERE s.id = 'task'`,
          [count, status, time, every],
        ),
      );

    it("stay for seven days, and the next start deletes the older ones", async () => {
      await earlier(10, DAY);
      const runner = createJobRunner(db, { now, autoRenew: false });
      const started = await runner.executeOnce(start);
      if (started.status !== "succeeded") throw new Error(started.status);
      expect(await ids()).toEqual([
        ...[7, 6, 5, 4, 3, 2, 1].map((day) => `earlier-${day}`),
        started.receiptId,
      ]);
      // Another subject keeps its receipts until it starts itself.
      time += 30 * DAY;
      await runner.store.createSubject({ ...input, id: "other" });
      expect((await runner.executeOnce({ ...start, subjectId: "other" })).status).toBe("succeeded");
      expect(await ids()).toHaveLength(8);
    });

    it("stay when another process takes the start", async () => {
      await earlier(1, 30 * DAY);
      const runner = createJobRunner(
        {
          ...db,
          async atomic(statements) {
            await other.run(sql("UPDATE clockify_job_subjects SET revision = revision + 1"));
            return db.atomic(statements);
          },
        },
        { now, autoRenew: false },
      );
      expect(await runner.executeOnce(start)).toEqual({ status: "refused", reason: "conflict" });
      expect(await ids()).toEqual(["earlier-1"]);
    });

    it("stay while they say that a run is open, so the repair still finds them", async () => {
      await earlier(1, 30 * DAY, "running");
      const runner = createJobRunner(db, { now, autoRenew: false });
      expect((await runner.executeOnce(start)).status).toBe("succeeded");
      expect(await ids()).toContain("earlier-1");
      expect(await runner.repairInterrupted()).toBe(1);
      time += DAY;
      expect((await runner.executeOnce(start)).status).toBe("succeeded");
      expect(await ids()).not.toContain("earlier-1");
    });

    it("stay below a fixed number after a year of starts each hour", async () => {
      const hour = DAY / 24;
      const year = 365 * 24;
      await earlier(year, hour);
      const runner = createJobRunner(db, { now, autoRenew: false });
      expect((await runner.executeOnce(start)).status).toBe("succeeded");
      // One start deletes a bounded part, the oldest receipts first, so that it stays short.
      const left = await ids();
      expect(left).toHaveLength(year + 1 - 500);
      expect(left[0]).toBe(`earlier-${year - 500}`);
      for (let run = 0; run < 20; run++) {
        time += hour;
        expect((await runner.executeOnce(start)).status).toBe("succeeded");
      }
      expect(await ids()).toHaveLength(7 * 24 + 1);
    }, 60_000);
  });

  it("does not repair a newer revision between the stale read and lease acquisition", async () => {
    const first = createJobRunner(db, { now, autoRenew: false, leaseMs: 5 });
    await first.store.createSubject(input);
    await holdJob(first, "run");
    time += 6;
    const second = createJobStore(
      {
        ...other,
        async run(statement) {
          if (statement.sql.startsWith("INSERT INTO clockify_job_leases")) {
            await db.run(
              sql("UPDATE clockify_job_subjects SET revision = revision + 1 WHERE id = 'task'"),
            );
          }
          return other.run(statement);
        },
      },
      { now },
    );
    expect(await second.repairInterrupted()).toBe(0);
    expect(await db.run(sql("SELECT status FROM clockify_job_receipts"))).toEqual([
      { status: "running" },
    ]);
    expect(await second.leaseHolder("task")).toBeUndefined();
    expect(await first.store.repairInterrupted()).toBe(1);
  });

  it("rolls back both start writes if the receipt batch fails, and returns the slot", async () => {
    const atomic = vi
      .fn(db.atomic)
      .mockImplementationOnce((statements) =>
        db.atomic([...statements, sql("UPDATE clockify_job_receipts SET status = 'invalid'")]),
      );
    const runner = createJobRunner(
      { ...db, atomic },
      { now, autoRenew: false, maxConcurrentJobs: 1 },
    );
    await runner.store.createSubject(input);
    const run = vi.fn(() => 42);
    const start = { subjectId: "task", kind: "run", run } as const;
    await expect(runner.start(start)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    expect(await runner.store.getSubject("task")).toMatchObject({ state: "idle", revision: 0 });
    expect(await runner.store.leaseHolder("task")).toBeUndefined();
    expect(await db.run(sql("SELECT id FROM clockify_job_receipts"))).toEqual([]);
    expect(await runner.executeOnce(start)).toMatchObject({ status: "succeeded", result: 42 });
  });

  it("persists structural write outcomes, including a safe refusal and a missing target ID", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    await runner.store.createSubject(input);
    const refused = vi.fn(() => ({
      status: "refused" as const,
      reason: { kind: "validation", code: "bad_request" },
      error: new Error("private"),
      statusCode: 400,
    }));
    const uncertain = vi.fn(() => ({
      status: "possibly-committed" as const,
      cause: "io",
      error: new Error("private"),
    }));
    const missing = vi.fn(() => ({ status: "created" as const, value: {} }));
    const readBack = vi.fn(() => ({ status: "found" as const, value: { key: "stored-id" } }));
    const start = () =>
      runner.executeOnce({
        subjectId: "task",
        kind: "run",
        async run({ processRow }) {
          return [
            await processRow({ rowKey: "1", marker: "m1", send: refused }),
            await processRow({
              rowKey: "2",
              marker: "m2",
              send: uncertain,
              readBack,
              extractId: (row) => row.key,
            }),
            await processRow({ rowKey: "3", marker: "m3", send: missing }),
          ];
        },
      });
    const result = [
      { status: "refused", reason: "validation" },
      { status: "created", targetId: "stored-id" },
      { status: "possibly-committed", reason: "missing-id" },
    ];
    expect(await start()).toMatchObject({ status: "succeeded", result });
    expect(await start()).toMatchObject({ status: "succeeded", result });
    for (const callback of [refused, uncertain, missing, readBack])
      expect(callback).toHaveBeenCalledTimes(1);
  });

  it("returns tagged refusals for missing subjects, foreign kinds and a lease held without a receipt", async () => {
    const preset = job({ id: "backfill", run: () => 1 });
    expect(preset.uses).toEqual([]);
    const runner = createJobRunner<JobStateTableSpec>(db, { now, states: preset.states });
    const start = { subjectId: input.id, kind: "run", run: vi.fn() };
    expect(await runner.executeOnce(start)).toEqual({
      status: "refused",
      reason: "installation-removed",
    });
    expect(await runner.store.getSubject(input.id)).toBeUndefined();
    expect(await runner.store.getReceipt("missing")).toBeUndefined();
    expect(await runner.store.getRow(input.id, "missing")).toBeUndefined();
    const invalid = "toString";
    expect(await runner.store.createSubject({ ...input, kind: invalid })).toEqual({
      ok: false,
      reason: "invalid-kind",
    });
    expect(await runner.start({ ...start, kind: invalid })).toEqual({
      status: "refused",
      reason: "invalid-kind",
    });
    const subject = await runner.store.createSubject({
      workspaceId: "ws",
      addonId: "addon",
      kind: "run",
    });
    if (!subject.ok) throw new Error(subject.reason);
    expect(subject.subject.id).toBeTruthy();
    await runner.store.leaseAcquire(subject.subject.id, "external");
    expect(await runner.start({ ...start, subjectId: subject.subject.id })).toEqual({
      status: "refused",
      reason: "already-running",
    });
    expect(start.run).not.toHaveBeenCalled();
    await other.run(sql("UPDATE clockify_job_subjects SET state = 'removed-from-table'"));
    await expect(runner.store.getSubject(subject.subject.id)).rejects.toThrow(/removed-from-table/);
  });

  it("treats a sent row with the same owner as uncertain and refuses a changed row owner", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    await runner.store.createSubject(input);
    const send = vi.fn(() => ({ status: "created" as const, targetId: "duplicate" }));
    const search = vi.fn(async () => {
      await other.run(
        sql("UPDATE clockify_job_rows SET owner = 'replacement' WHERE row_key = 'one'"),
      );
      return { status: "found" as const, value: "found" };
    });
    const result = await runner.executeOnce({
      subjectId: "task",
      kind: "run",
      async run({ owner, processRow }) {
        await db.run(
          sql(
            `INSERT INTO clockify_job_rows
        (subject_id, row_key, workspace_id, addon_id, marker, status, attempt, owner, updated_at,generation)
        SELECT id,'one','ws','addon','source','pending','sent',?,?,generation FROM clockify_job_subjects WHERE id='task'`,
            [owner, time],
          ),
        );
        await processRow({ rowKey: "one", marker: "changed", send, readBack: search });
      },
    });
    expect(result).toMatchObject({ status: "interrupted", reason: "lost-lease" });
    expect(await runner.store.getRow("task", "one")).toMatchObject({
      status: "possibly-committed",
      owner: "replacement",
    });
    expect(send).not.toHaveBeenCalled();
    expect(search).toHaveBeenCalledWith("source", expect.objectContaining({ marker: "source" }));
  });

  it.each(["missing", "pending"])(
    "blocks dispatch when an unconfirmed claim leaves a %s row",
    async (state) => {
      const runner = createJobRunner(
        {
          ...db,
          async run(query) {
            if (!query.sql.includes("INSERT INTO clockify_job_rows")) return db.run(query);
            if (state === "pending") await db.run(query);
            return [];
          },
        },
        { now, autoRenew: false },
      );
      await runner.store.createSubject(input);
      const send = vi.fn(() => ({ status: "created" as const, targetId: "unexpected" }));
      const result = await runner.executeOnce({
        subjectId: input.id,
        kind: "run",
        run: ({ processRow }) => processRow({ rowKey: "one", marker: "original", send }),
      });
      expect(result).toMatchObject({ status: "interrupted", reason: "lost-lease" });
      expect(send).not.toHaveBeenCalled();
      const saved = await runner.store.getRow(input.id, "one");
      if (state === "pending")
        expect(saved).toMatchObject({ status: "pending", attempt: "unsent" });
      else expect(saved).toBeUndefined();
    },
  );

  it("keeps an unknown write outcome uncertain and rejects unrecognized stored statuses", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    await runner.store.createSubject(input);
    const send = vi.fn(() => ({ status: "unknown" }) as never);
    const work = {
      subjectId: input.id,
      kind: input.kind,
      run: ({ processRow }: JobContext) => processRow({ rowKey: "one", marker: "original", send }),
    };
    const attempt = await runner.executeOnce(work);
    if (attempt.status === "refused") throw new Error(attempt.reason);
    for (const result of [attempt, await runner.executeOnce(work)])
      expect(result).toMatchObject({
        status: "succeeded",
        result: { status: "possibly-committed", reason: "unreadable" },
      });
    expect(send).toHaveBeenCalledOnce();
    const reader = createJobStore({
      ...other,
      async run(query) {
        return (await other.run(query)).map((row) => ({ ...row, status: "unknown" }));
      },
    });
    await expect(reader.getRow(input.id, "one")).rejects.toThrow(/Unexpected variant/);
    await expect(reader.getReceipt(attempt.receiptId)).rejects.toThrow(/Unexpected variant/);
  });

  it("never assumes that a pending row with missing attempt information is safe to send", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    await runner.store.createSubject(input);
    await db.run(
      sql(
        `INSERT INTO clockify_job_rows
      (subject_id,row_key,workspace_id,addon_id,marker,status,updated_at,generation)
      SELECT id,'one','ws','addon','original','pending',?,generation FROM clockify_job_subjects WHERE id='task'`,
        [time],
      ),
    );
    await expect(runner.store.getRow("task", "one")).rejects.toThrow(/attempt/);
    const send = vi.fn(() => ({ status: "created" as const, value: "wrong" }));
    const work = {
      subjectId: "task",
      kind: "run",
      run: ({ processRow }: JobContext) =>
        processRow({
          rowKey: "one",
          marker: "new",
          send,
          readBack: () => ({ status: "refused", reason: "duplicate" }),
        }),
    } as const;
    expect(await runner.executeOnce(work)).toMatchObject({
      status: "succeeded",
      result: { status: "refused", reason: "duplicate" },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["load", "lease"] as const)(
    "stops admission during the subject %s without leaving a receipt",
    async (phase) => {
      const paused = barrier();
      const resume = barrier();
      const runner = createJobRunner(
        {
          ...db,
          async run(statement) {
            const data = await db.run(statement);
            if (
              statement.sql.startsWith(
                phase === "load" ? "SELECT s.*" : "INSERT INTO clockify_job_leases",
              )
            ) {
              paused.resolve();
              await resume.promise;
            }
            return data;
          },
        },
        { now, autoRenew: false, shutdownWaitMs: 1000 },
      );
      await runner.store.createSubject(input);
      const run = vi.fn();
      const admission = runner.start({ subjectId: "task", kind: "run", run });
      await paused.promise;
      const draining = runner.shutdown();
      resume.resolve();
      expect(await admission).toEqual({ status: "refused", reason: "shutting-down" });
      await draining;
      expect(await runner.store.leaseHolder("task")).toBeUndefined();
      expect(await other.run(sql("SELECT id FROM clockify_job_receipts"))).toEqual([]);
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("refuses renewal by an expired owner during a repair race", async () => {
    const first = createJobRunner(db, { now, autoRenew: false, leaseMs: 10 });
    await first.store.createSubject(input);
    const started = await holdJob(first, "run");
    time += 11;
    const second = createJobStore(
      {
        ...other,
        async run(statement) {
          if (statement.sql.startsWith("INSERT INTO clockify_job_leases"))
            expect(await first.store.leaseRenew("task", started.owner)).toMatchObject({
              ok: false,
              reason: "lost-lease",
            });
          return other.run(statement);
        },
      },
      { now },
    );
    expect(await second.repairInterrupted()).toBe(1);
    expect(await second.getReceipt(started.receiptId)).toMatchObject({ status: "interrupted" });
    expect(await second.leaseHolder("task")).toBeUndefined();
    await started.finish();
    expect(await second.getReceipt(started.receiptId)).toMatchObject({ status: "interrupted" });
  });

  it("propagates an unrelated SQL error while leaving the revision unchanged", async () => {
    const store = createJobStore(
      {
        ...db,
        async run(statement) {
          if (statement.sql.startsWith("UPDATE clockify_job_subjects"))
            throw new Error("transaction failed");
          return db.run(statement);
        },
      },
      {
        now,
        states: {
          ...STANDARD_JOB_STATES,
          moves: { ...STANDARD_JOB_STATES.moves, idle: ["idle", "running"] },
        },
      },
    );
    await store.createSubject(input);
    await expect(
      store.moveSubject({ subjectId: "task", expectedRevision: 0, from: "idle", to: "idle" }),
    ).rejects.toThrow("transaction failed");
    expect(await store.getSubject("task")).toMatchObject({ revision: 0, state: "idle" });
  });

  it("keeps the last safe revision available for finishing a running job", async () => {
    const states = defineJobStates({
      ...STANDARD_JOB_STATES,
      moves: {
        ...STANDARD_JOB_STATES.moves,
        running: ["running", ...STANDARD_JOB_STATES.moves.running],
      },
    });
    const runner = createJobRunner(db, { states, now, autoRenew: false });
    await runner.store.createSubject(input);
    const max = Number.MAX_SAFE_INTEGER;
    await db.run(
      sql("UPDATE clockify_job_subjects SET revision = ? WHERE id = ?", [max - 2, input.id]),
    );
    const result = await runner.executeOnce({
      subjectId: input.id,
      kind: "run",
      run: ({ store, owner }) =>
        store.moveSubject({
          subjectId: input.id,
          expectedRevision: max - 1,
          expectedOwner: owner,
          from: "running",
          to: "running",
        }),
    });
    expect(result).toMatchObject({
      status: "succeeded",
      result: { ok: false, reason: "conflict" },
    });
    expect(await runner.store.getSubject(input.id)).toMatchObject({
      state: "succeeded",
      revision: max,
    });
    expect(await runner.start({ subjectId: input.id, kind: "run", run: vi.fn() })).toEqual({
      status: "refused",
      reason: "conflict",
    });
    expect(await db.run(sql("SELECT status FROM clockify_job_receipts"))).toEqual([
      { status: "succeeded" },
    ]);
  });

  it("cannot finish the receipt after losing the lease even if a writer reached the same state", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false, leaseMs: 10 });
    const peer = createJobStore(other, { now });
    await runner.store.createSubject(input);
    const started = await holdJob(runner, "run");
    time += 11;
    expect(await peer.leaseAcquire(input.id, "other")).toEqual({ ok: true });
    await other.run(
      sql(
        "UPDATE clockify_job_subjects SET revision = 2, state = 'succeeded', running_owner = NULL WHERE id = ?",
        [input.id],
      ),
    );
    expect(await started.finish()).toMatchObject({ status: "interrupted", reason: "lost-lease" });
    const newer = await peer.getSubject(input.id);
    expect(await peer.repairInterrupted()).toBe(1);
    expect(await peer.leaseHolder(input.id)).toBe("other");
    expect(await peer.getReceipt(started.receiptId)).toMatchObject({
      status: "interrupted",
      finishedAt: time,
    });
    expect(await peer.getSubject(input.id)).toEqual(newer);
    expect(await peer.repairInterrupted()).toBe(0);
  });

  it("uses the configured interruption message on shutdown and on read repair", async () => {
    const options = {
      now,
      autoRenew: false,
      shutdownWaitMs: 250,
      leaseMs: 10,
      interruptedJobMessage: "Stopped during the import.",
    };
    const first = createJobRunner(db, options);
    const second = createJobRunner(other, options);
    await first.store.createSubject(input);
    const killed = await holdJob(first, "run");
    time += 11;
    const expected = { status: "interrupted", error: options.interruptedJobMessage };
    expect(await second.store.getReceipt(killed.receiptId)).toMatchObject(expected);
    const live = await holdJob(second, "run");
    await second.shutdown();
    expect(await live.completion).toMatchObject(expected);
    time += 11;
    expect(await first.store.getReceipt(live.receiptId)).toMatchObject(expected);
    expect(await killed.finish()).toMatchObject(expected);
  });

  it("marks a job with a non-JSON result failed and leaves it ready to retry", async () => {
    const runner = createJobRunner(db, { now, autoRenew: false });
    await runner.store.createSubject(input);
    const result = await runner.executeOnce({
      subjectId: "task",
      kind: "run",
      run: () => ({ count: 42n }),
    });
    if (result.status === "refused") throw new Error(result.reason);
    expect(result.status).toBe("failed");
    expect(await runner.store.getReceipt(result.receiptId)).toMatchObject({ status: "failed" });
    expect(await runner.store.getSubject(input.id)).toMatchObject({ state: "failed", revision: 2 });
    expect(
      await runner.executeOnce({ subjectId: "task", kind: "run", run: () => ({ count: 42 }) }),
    ).toMatchObject({ status: "succeeded" });
  });

  it("can repair a failed completion transaction without sending again", async () => {
    const released = barrier();
    const runner = createJobRunner(
      {
        ...db,
        async atomic(statements) {
          if (
            statements.some((statement) => statement.sql.startsWith("UPDATE clockify_job_receipts"))
          )
            throw new Error("commit failed");
          return db.atomic(statements);
        },
        async run(statement) {
          const result = await db.run(statement);
          if (statement.sql.startsWith("DELETE FROM clockify_job_leases")) released.resolve();
          return result;
        },
      },
      { now, autoRenew: false },
    );
    await runner.store.createSubject(input);
    const send = vi.fn(() => ({ status: "created" as const, targetId: "stored" }));
    const work = {
      subjectId: "task",
      kind: "run",
      run: ({ processRow }: JobContext) => processRow({ rowKey: "row", marker: "source", send }),
    } as const;
    const started = await runner.start(work);
    if (started.status !== "started") throw new Error(started.reason);
    await released.promise;
    const peer = createJobRunner(other, { now, autoRenew: false });
    expect(await peer.store.getReceipt(started.receiptId)).toMatchObject({ status: "interrupted" });
    await expect(started.completion).rejects.toThrow("commit failed");
    expect(await peer.executeOnce(work)).toMatchObject({
      status: "succeeded",
      result: { status: "created", targetId: "stored" },
    });
    expect(send).toHaveBeenCalledTimes(1);
  });
}
