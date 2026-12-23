import {
  InMemoryClockifyInstallationStore,
  wrapClockifyInstallationStoreWithEncryption,
  type ClockifyTokenCodec,
} from "../clockify/clockify-installation-store";
import type { ClockifyLifecycleStatus } from "../clockify/clockify-lifecycle";
import {
  InMemoryClockifyIdempotencyLeaseStore,
  type ClockifyIdempotencyLeaseStore,
} from "../clockify/clockify-webhook-idempotency";
import {
  CLOCKIFY_SDK_MIGRATIONS,
  CLOCKIFY_SDK_NAMESPACE,
  createClockifyStores,
  type ClockifyStores,
} from "../stores/schema";
import { migrate, type SqlDatabase } from "../stores/sql";
import type { AddonErrorReporter } from "../shared/addon";
import { AddonStorageError } from "../shared/errors";
import { AddonDefinitionError } from "./common";
import { checkTarget, type Definition, type Store } from "./definition";
import { migrateProjections } from "./projections";

type Reconcile = ClockifyStores["reconcileLeases"];
export interface AddonStores extends Pick<ClockifyStores, "installations" | "settings"> {
  readonly db?: SqlDatabase;
  readonly reconcileLeases: Omit<Reconcile, "once"> & {
    once(workspaceId: string, addonId: string): ClockifyIdempotencyLeaseStore;
  };
}

interface LocalInstallation {
  readonly generation: string;
  installedAt: number;
  status: ClockifyLifecycleStatus;
  settings: { revision: number; values: Readonly<Record<string, unknown>> };
  once: InMemoryClockifyIdempotencyLeaseStore;
  running: Map<string, { owner: string; until: number; dirty: boolean }>;
}

function memoryStores(now: () => number): AddonStores {
  const records = new InMemoryClockifyInstallationStore();
  const state = new Map<string, LocalInstallation>();
  const id = (workspaceId: string, addonId: string) => JSON.stringify([workspaceId, addonId]);
  const get = (w: string, a: string) => state.get(id(w, a));
  function newLeaseStore(key: string) {
    const lease = new InMemoryClockifyIdempotencyLeaseStore(() => {
      if (state.get(key)?.once !== lease) throw new Error("Missing Clockify installation.");
      return now();
    });
    return lease;
  }
  return {
    installations: {
      load: (w, a) => records.load(w, a),
      async save(record) {
        await records.save(record);
        const key = id(record.workspaceId, record.addonId);
        const current = state.get(key);
        if (!current || current.installedAt < record.installedAt)
          state.set(key, {
            generation: current?.generation ?? crypto.randomUUID(),
            installedAt: record.installedAt,
            status: "ACTIVE",
            settings: current?.settings ?? { revision: 0, values: {} },
            once: current?.once ?? newLeaseStore(key),
            running: current?.running ?? new Map(),
          });
      },
      async delete(input) {
        const result = await records.delete(input);
        if (result === "deleted") state.delete(id(input.workspaceId, input.addonId));
        return result;
      },
      async getStatus(w, a, expectedGeneration) {
        const current = get(w, a);
        if (
          !current ||
          (expectedGeneration !== undefined && expectedGeneration !== current.generation)
        )
          return null;
        return current.status;
      },
      async setStatus(w, a, status) {
        const current = get(w, a);
        if (!current) return false;
        current.status = status;
        return true;
      },
    },
    settings: {
      async load(w, a) {
        const current = get(w, a);
        return current
          ? { generation: current.generation, ...structuredClone(current.settings) }
          : null;
      },
      async save({ workspaceId, addonId, values, expectedGeneration, expectedRevision }) {
        const current = get(workspaceId, addonId);
        if (!current) return { ok: false, reason: "missing-installation" };
        if (
          current.generation !== expectedGeneration ||
          current.settings.revision !== expectedRevision ||
          expectedRevision === Number.MAX_SAFE_INTEGER
        )
          return { ok: false, reason: "revision-conflict" };
        const revision = expectedRevision + 1;
        current.settings = { values: structuredClone(values), revision };
        return { ok: true, revision };
      },
    },
    reconcileLeases: {
      once(w, a) {
        const current = get(w, a);
        if (!current) throw new Error("Missing installation.");
        return current.once;
      },
      async startReconcile({ workspaceId, addonId, key, owner, leaseMs }) {
        const running = get(workspaceId, addonId)?.running;
        if (!running) return "missing-installation";
        const lease = running.get(key);
        const time = now();
        if (lease && lease.until > time) {
          lease.dirty = true;
          return "dirty";
        }
        running.set(key, { owner, until: time + leaseMs, dirty: false });
        return "acquired";
      },
      async reconcileOwner({ workspaceId, addonId, key }) {
        return get(workspaceId, addonId)?.running.get(key)?.owner;
      },
      async finishReconcile({ workspaceId, addonId, key, owner, leaseMs }, finalPass = false) {
        const running = get(workspaceId, addonId)?.running;
        const lease = running?.get(key);
        const time = now();
        if (!running || !lease || lease.owner !== owner || lease.until <= time) return "lost";
        if (lease.dirty && !finalPass) {
          running.set(key, { owner, until: time + leaseMs, dirty: false });
          return "again";
        }
        running.delete(key);
        return lease.dirty ? "lost" : "idle";
      },
      async clearForInstallation(w, a) {
        const current = get(w, a);
        if (current) {
          current.running.clear();
          current.once = newLeaseStore(id(w, a));
        }
      },
    },
  };
}

export interface StorageOptions {
  readonly store?: Store;
  readonly db?: SqlDatabase;
  readonly stores?: ClockifyStores;
  /** Encrypt installation and webhook credentials with an application-owned token codec. */
  readonly codec?: ClockifyTokenCodec;
  readonly now?: () => number;
}

export async function openStores(
  def: Definition,
  options: StorageOptions,
  report: AddonErrorReporter,
): Promise<AddonStores> {
  const { stores, now = Date.now, codec } = options;
  const db = stores?.db ?? options.db;
  const kind = options.store ?? def.store ?? db?.dialect ?? "memory";
  checkTarget(def.runtime, kind);
  if (
    (def.store && def.store !== kind) ||
    (db && db.dialect !== kind) ||
    (stores && options.db && stores.db !== options.db)
  ) {
    throw new AddonDefinitionError("The configured store does not match the database.");
  }
  if (kind !== "memory" && !db) throw new AddonDefinitionError(`Supply a ${kind} database.`);
  if (!db && def.migrations?.length)
    throw new AddonDefinitionError("Migrations require SQL storage.");
  if (db)
    await migrate(db, {
      namespace: CLOCKIFY_SDK_NAMESPACE,
      migrations: CLOCKIFY_SDK_MIGRATIONS,
      now,
    });
  const result = stores ?? (db ? createClockifyStores(db, { now }) : memoryStores(now));
  if (!codec) return result;
  const encrypted = wrapClockifyInstallationStoreWithEncryption(
    result.installations,
    codec,
    (error, workspaceId) =>
      report(
        new AddonStorageError(
          `Cannot read the stored credentials of workspace ${workspaceId} with the configured token codec. Put back the key that saved them. To change a key, start with both: the new one in ADDON_KEY_NEW, or createRotatingClockifyTokenCodec(newCodec, oldCodec).`,
          { cause: error },
        ),
        { source: "storage" },
      ),
  );
  return {
    ...result,
    installations: {
      ...encrypted,
      getStatus: (...args) => result.installations.getStatus(...args),
      setStatus: (w, a, status) => result.installations.setStatus(w, a, status),
    },
  };
}

export async function migrateApplication(
  def: Definition,
  db: SqlDatabase | undefined,
  now?: () => number,
) {
  await migrateProjections(db, def.key, def.projections, now);
  if (db && def.migrations?.length)
    await migrate(db, { namespace: "addon:" + def.key, migrations: def.migrations, now });
}
