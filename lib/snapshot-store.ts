/**
 * Small JSON key/value store used for the deals snapshot (price history and
 * first-seen timestamps).
 *
 * Two drivers, chosen at runtime:
 *
 *   - `netlify-blobs` — the durable one. Netlify injects `NETLIFY_BLOBS_CONTEXT`
 *     into the function runtime, and `@netlify/blobs` picks it up itself, so no
 *     credentials or site ids are read or configured here.
 *   - `memory` — a process-local fallback so `next dev` and tests behave the
 *     same way without a Netlify runtime. It is explicitly *not* durable: it is
 *     lost on restart and not shared between instances.
 *
 * Callers never branch on the driver; they read and write the same JSON. That
 * keeps the deals pipeline identical in both environments, and means a missing
 * Blobs context degrades history instead of breaking the feed.
 */

import type { Store } from '@netlify/blobs';

export type SnapshotDriver = 'netlify-blobs' | 'memory';

export interface SnapshotStore {
  readonly driver: SnapshotDriver;
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T): Promise<void>;
}

const BLOBS_STORE = 'emporika-deals';

/**
 * Netlify sets this in the function runtime. Checking it (rather than a flag we
 * invent) keeps the driver selection tied to the platform that can actually
 * serve it.
 */
export function hasBlobsContext(): boolean {
  return Boolean(process.env.NETLIFY_BLOBS_CONTEXT);
}

const memory = new Map<string, unknown>();

const memoryStore: SnapshotStore = {
  driver: 'memory',
  async get<T>(key: string): Promise<T | null> {
    return (memory.get(key) as T | undefined) ?? null;
  },
  async set<T>(key: string, value: T): Promise<void> {
    memory.set(key, value);
  },
};

function createBlobsStore(): SnapshotStore {
  // Imported lazily so the memory path (and unit tests) never load the SDK.
  let pending: Promise<Store> | null = null;

  const store = (): Promise<Store> => {
    if (!pending) {
      pending = import('@netlify/blobs').then(({ getStore }) => getStore(BLOBS_STORE));
    }
    return pending;
  };

  return {
    driver: 'netlify-blobs',
    async get<T>(key: string): Promise<T | null> {
      const blobs = await store();
      const value = await blobs.get(key, { type: 'json' });
      return (value as T | null) ?? null;
    },
    async set<T>(key: string, value: T): Promise<void> {
      const blobs = await store();
      await blobs.setJSON(key, value);
    },
  };
}

let selected: SnapshotStore | null = null;

/** The store for this process; chosen once so the choice is logged once. */
export function getSnapshotStore(): SnapshotStore {
  if (selected) return selected;

  if (hasBlobsContext()) {
    selected = createBlobsStore();
  } else {
    selected = memoryStore;
    console.info(
      'Snapshot store: in-memory (no NETLIFY_BLOBS_CONTEXT). Deal history resets on restart; set it by running on Netlify.'
    );
  }

  return selected;
}

/** Test seam: forget the chosen store and any memory contents. */
export function resetSnapshotStore(): void {
  selected = null;
  memory.clear();
}
