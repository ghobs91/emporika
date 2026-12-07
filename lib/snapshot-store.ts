/**
 * Small JSON key/value store used for the deals snapshot (price history and
 * first-seen timestamps).
 *
 * Three drivers, chosen at runtime:
 *
 *   - `netlify-blobs` — the durable, shared one. Netlify injects
 *     `NETLIFY_BLOBS_CONTEXT` into the function runtime, and `@netlify/blobs`
 *     picks it up itself, so no credentials or site ids are read or configured
 *     here.
 *   - `file` — durable on one machine, one JSON document per named store. This
 *     is what `next dev` and a self-hosted box use: recommendation and bandit
 *     state has to survive a server restart, or a personalising system looks
 *     like it never learns anything. It degrades to `memory` (with one warning)
 *     if the directory is not writable.
 *   - `memory` — a process-local fallback for tests. It is explicitly *not*
 *     durable: lost on restart and not shared between instances.
 *
 * Callers never branch on the driver; they read and write the same JSON. That
 * keeps the deals pipeline identical in every environment, and means a missing
 * Blobs context degrades durability instead of breaking the feed.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Store } from '@netlify/blobs';
import { settleWithin } from './deadline';

export type SnapshotDriver = 'netlify-blobs' | 'file' | 'memory';

export interface SnapshotStore {
  readonly driver: SnapshotDriver;
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T): Promise<void>;
}

const BLOBS_STORE = 'emporika-deals';

/** A store op slower than this is worth a line in the platform logs. */
const SLOW_BLOBS_OP_MS = 750;

/**
 * A store op that has not settled by now is abandoned.
 *
 * This is the difference between a degraded feature and a dead page: the
 * request keeps its budget and the callers' fail-open paths (a missing decision,
 * empty arm statistics) take over. Chosen well under the trending route's 5s
 * personalisation budget so a stalled read still leaves room to pick an arm.
 */
const BLOBS_OP_TIMEOUT_MS = 2_000;

/** Read-your-writes, and no edge-cache lookup that can stall on a miss. */
const STRONG = 'strong' as const;

/** Where the file driver keeps state, one JSON document per named store. */
function stateDir(): string {
  return process.env.EMPORIKA_STATE_DIR || path.join(process.cwd(), 'data', 'state');
}

/** Named stores, so recommendation/bandit state cannot overwrite deal history. */
export const STORE_NAMES = {
  deals: BLOBS_STORE,
  recommendations: 'emporika-recommendations',
} as const;

/**
 * Netlify sets this in the function runtime. Checking it (rather than a flag we
 * invent) keeps the driver selection tied to the platform that can actually
 * serve it.
 */
export function hasBlobsContext(): boolean {
  return Boolean(process.env.NETLIFY_BLOBS_CONTEXT);
}

/** name → (key → value). Partitioned per named store. */
const memory = new Map<string, Map<string, unknown>>();

function memoryStore(name: string): SnapshotStore {
  const bucket = (): Map<string, unknown> => {
    const existing = memory.get(name);
    if (existing) return existing;
    const created = new Map<string, unknown>();
    memory.set(name, created);
    return created;
  };
  return {
    driver: 'memory',
    async get<T>(key: string): Promise<T | null> {
      return (bucket().get(key) as T | undefined) ?? null;
    },
    async set<T>(key: string, value: T): Promise<void> {
      bucket().set(key, value);
    },
  };
}

/**
 * Durable-without-a-platform driver: one JSON object per named store.
 *
 * Netlify Blobs is durable and shared; this is durable and *local*. It exists
 * because the alternative for `next dev`, a self-hosted box, or any host without
 * a Blobs context is a memory map that silently drops every learned arm and
 * every co-visitation snapshot on restart — the failure that makes a personalising
 * system look like it never learns anything.
 *
 * Writes are read-modify-write on a single document, which is fine at this size
 * (a few hundred KB) and keeps the store inspectable with `cat`.
 */
function createFileStore(name: string): SnapshotStore {
  const file = () => path.join(stateDir(), `${name}.json`);
  let fallback: SnapshotStore | null = null;

  /**
   * A read-only or missing state directory must not break the feed, so the
   * first failure hands the rest of this process's traffic to the memory store.
   * Deals history degrades; the page keeps rendering.
   */
  const degrade = (error: unknown): SnapshotStore => {
    if (!fallback) {
      fallback = memoryStore(name);
      if (!loggedFallback) {
        loggedFallback = true;
        console.warn(
          `[snapshot-store] file driver unavailable for ${name} (${error instanceof Error ? error.message : String(error)}); keeping state in memory for this process`
        );
      }
    }
    return fallback;
  };

  const read = async (): Promise<Record<string, unknown>> => {
    const raw = await readFile(file(), 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  };

  return {
    driver: 'file',
    async get<T>(key: string): Promise<T | null> {
      if (fallback) return fallback.get<T>(key);
      try {
        const values = await read();
        return (values[key] as T | undefined) ?? null;
      } catch (error) {
        // A store that has never been written is the normal cold start.
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
        return degrade(error).get<T>(key);
      }
    },
    async set<T>(key: string, value: T): Promise<void> {
      if (fallback) return fallback.set(key, value);
      try {
        let values: Record<string, unknown> = {};
        try {
          values = await read();
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
        }
        values[key] = value;
        await mkdir(path.dirname(file()), { recursive: true });
        await writeFile(file(), JSON.stringify(values), 'utf8');
      } catch (error) {
        return degrade(error).set(key, value);
      }
    },
  };
}

function createBlobsStore(name: string): SnapshotStore {
  // Imported lazily so the memory path (and unit tests) never load the SDK.
  let pending: Promise<Store> | null = null;

  const store = (): Promise<Store> => {
    if (!pending) {
      const startedAt = Date.now();
      // Strong consistency because the only reason this state exists is that a
      // request a few seconds ago wrote it (a pinned lead, a decayed arm). An
      // eventually-consistent read can miss that write, and — measured on
      // Netlify 2026-12-07 — a read of a key absent from the edge cache can
      // simply never settle, which is what turned `/api/trending` into a 502.
      pending = import('@netlify/blobs').then(({ getStore }) => {
        const named = getStore({ name, consistency: STRONG });
        console.log(`[snapshot-store] blobs SDK loaded for ${name} in ${Date.now() - startedAt}ms`);
        return named;
      });
    }
    return pending;
  };

  /**
   * A Blobs round-trip is the one cost here that belongs to the host, not to
   * this repository, and it has already been observed to outlast a serverless
   * function ceiling: `/api/trending` on Netlify logged the co-visitation
   * snapshot read and then died 28s later inside bandit state access
   * (2026-12-07), with no error to show for it. Logging the op, the key and the
   * duration is what turns that into a diagnosis instead of a guess.
   *
   * The start line is the important half: an operation that never settles never
   * reaches its own completion log, so a lone `start` with no result names the
   * culprit, while timing alone could only ever report slow *successful* reads.
   */
  const timedOp = (op: 'get' | 'set', key: string) => {
    const startedAt = Date.now();
    console.log(`[snapshot-store] blobs ${op} ${name}/${key} start`);
    return () => {
      const took = Date.now() - startedAt;
      if (took > SLOW_BLOBS_OP_MS) {
        console.warn(`[snapshot-store] slow blobs ${op} ${name}/${key} took ${took}ms`);
      }
    };
  };

  return {
    driver: 'netlify-blobs',
    async get<T>(key: string): Promise<T | null> {
      const done = timedOp('get', key);
      try {
        const blobs = await store();
        const outcome = await settleWithin(
          blobs.get(key, { type: 'json', consistency: STRONG }),
          BLOBS_OP_TIMEOUT_MS
        );
        if (!outcome.settled) {
          console.warn(
            `[snapshot-store] blobs get ${name}/${key} did not settle in ${BLOBS_OP_TIMEOUT_MS}ms; treating it as missing`
          );
          return null;
        }
        return (outcome.value as T | null) ?? null;
      } finally {
        done();
      }
    },
    async set<T>(key: string, value: T): Promise<void> {
      const done = timedOp('set', key);
      try {
        const blobs = await store();
        const outcome = await settleWithin(blobs.setJSON(key, value), BLOBS_OP_TIMEOUT_MS);
        if (!outcome.settled) {
          console.warn(
            `[snapshot-store] blobs set ${name}/${key} did not settle in ${BLOBS_OP_TIMEOUT_MS}ms; giving up on this write`
          );
        }
      } finally {
        done();
      }
    },
  };
}

const selected = new Map<string, SnapshotStore>();
let loggedFallback = false;

/**
 * Driver for this process, decided synchronously because callers use the store
 * synchronously.
 *
 * `EMPORIKA_STATE_DRIVER` wins (useful for pinning a host to blobs or file);
 * otherwise Netlify's own context decides, tests get memory so they never touch
 * the filesystem, and everything else gets the durable local file.
 */
function chooseDriver(): SnapshotDriver {
  const explicit = process.env.EMPORIKA_STATE_DRIVER;
  if (explicit === 'blobs' || explicit === 'netlify-blobs') return 'netlify-blobs';
  if (explicit === 'file' || explicit === 'memory') return explicit;
  if (hasBlobsContext()) return 'netlify-blobs';
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) return 'memory';
  return 'file';
}

/**
 * The store for this process; chosen once per name so the choice is logged once.
 *
 * Defaults to the deals store so existing callers are unchanged.
 */
export function getSnapshotStore(name: string = BLOBS_STORE): SnapshotStore {
  const existing = selected.get(name);
  if (existing) return existing;

  const driver = chooseDriver();
  const store =
    driver === 'netlify-blobs'
      ? createBlobsStore(name)
      : driver === 'file'
        ? createFileStore(name)
        : memoryStore(name);

  selected.set(name, store);
  return store;
}

/** Test seam: forget the chosen stores and any memory contents. */
export function resetSnapshotStore(): void {
  selected.clear();
  memory.clear();
  loggedFallback = false;
}
