import { beforeEach, describe, expect, it } from 'vitest';
import {
  SNAPSHOT_KEY,
  SNAPSHOT_VERSION,
  emptySnapshot,
  loadSnapshot,
  observeDeals,
  pruneSnapshot,
  recordDealObservations,
  saveSnapshot,
  type DealSnapshot,
} from '@/lib/deal-snapshots';
import {
  getSnapshotStore,
  resetSnapshotStore,
  type SnapshotStore,
} from '@/lib/snapshot-store';
import type { DealCandidate } from '@/search/deals/types';
import type { UnifiedProduct } from '@/types/unified';

const NOW = new Date('2026-12-02T18:00:00.000Z');
const LATER = new Date('2026-12-02T20:00:00.000Z');

function product(overrides: Partial<UnifiedProduct> = {}): UnifiedProduct {
  return {
    id: 'walmart-1',
    name: 'Sony WH-1000XM5',
    price: 299,
    image: 'https://example.com/p.jpg',
    productUrl: 'https://example.com/p',
    source: 'walmart',
    ...overrides,
  };
}

function deal(overrides: Partial<UnifiedProduct> = {}): Pick<DealCandidate, 'product'> {
  return { product: product(overrides) };
}

/** A store whose reads/writes can be made to fail on demand. */
function flakyStore(fail: boolean): SnapshotStore {
  const memory = new Map<string, unknown>();
  return {
    driver: 'memory',
    async get<T>(key: string) {
      if (fail) throw new Error('blobs unavailable');
      return (memory.get(key) as T | undefined) ?? null;
    },
    async set<T>(key: string, value: T) {
      if (fail) throw new Error('blobs unavailable');
      memory.set(key, value);
    },
  };
}

describe('observeDeals', () => {
  it('records a first sighting on an empty snapshot', () => {
    const { snapshot, history } = observeDeals(emptySnapshot(NOW), [deal()], NOW);

    expect(history.get('walmart-1')).toMatchObject({
      firstSeenAt: NOW.toISOString(),
      sightings: 1,
      lowPrice: 299,
      isNewLow: false,
    });
    expect(snapshot.records['walmart-1']).toMatchObject({
      id: 'walmart-1',
      source: 'walmart',
      firstSeenAt: NOW.toISOString(),
      lastSeenAt: NOW.toISOString(),
      sightings: 1,
      price: 299,
      lowPrice: 299,
    });
  });

  it('keeps the first sighting when the same product appears again', () => {
    const first = observeDeals(emptySnapshot(NOW), [deal()], NOW).snapshot;
    const { history } = observeDeals(first, [deal()], LATER);

    expect(history.get('walmart-1')).toMatchObject({
      firstSeenAt: NOW.toISOString(),
      sightings: 2,
      isNewLow: false,
    });
  });

  it('flags a new low only when we watched the price fall', () => {
    const first = observeDeals(emptySnapshot(NOW), [deal()], NOW).snapshot;
    const { history, snapshot } = observeDeals(first, [deal({ price: 249 })], LATER);

    expect(history.get('walmart-1')).toMatchObject({
      isNewLow: true,
      lowPrice: 249,
      lowPriceAt: LATER.toISOString(),
      sightings: 2,
    });
    expect(snapshot.records['walmart-1'].price).toBe(249);
  });

  it('does not flag a rise in price as a low', () => {
    const first = observeDeals(emptySnapshot(NOW), [deal({ price: 249 })], NOW).snapshot;
    const { history } = observeDeals(first, [deal({ price: 299 })], LATER);

    expect(history.get('walmart-1')).toMatchObject({
      isNewLow: false,
      lowPrice: 249,
      lowPriceAt: NOW.toISOString(),
    });
  });

  it('records a product with no price without inventing one', () => {
    const { snapshot, history } = observeDeals(
      emptySnapshot(NOW),
      [deal({ price: undefined })],
      NOW
    );

    expect(snapshot.records['walmart-1'].price).toBeUndefined();
    expect(snapshot.records['walmart-1'].lowPrice).toBeUndefined();
    expect(history.get('walmart-1')?.lowPrice).toBeUndefined();
  });

  it('ignores non-positive prices rather than recording $0 as a low', () => {
    const { snapshot } = observeDeals(emptySnapshot(NOW), [deal({ price: 0 })], NOW);
    expect(snapshot.records['walmart-1'].lowPrice).toBeUndefined();
  });
});

describe('pruneSnapshot', () => {
  it('drops records not seen inside the retention window', () => {
    const old = observeDeals(
      emptySnapshot(new Date('2026-10-01T00:00:00.000Z')),
      [deal({ id: 'walmart-old' })],
      new Date('2026-10-01T00:00:00.000Z')
    ).snapshot;
    const fresh = observeDeals(old, [deal()], NOW).snapshot;

    const pruned = pruneSnapshot(fresh, NOW, 30);
    expect(Object.keys(pruned.records)).toEqual(['walmart-1']);
  });

  it('keeps everything inside the window', () => {
    const snapshot = observeDeals(emptySnapshot(NOW), [deal()], NOW).snapshot;
    expect(pruneSnapshot(snapshot, LATER, 30).records['walmart-1']).toBeDefined();
  });
});

describe('loadSnapshot', () => {
  it('returns an empty snapshot when the store has nothing', async () => {
    const loaded = await loadSnapshot(flakyStore(false));
    expect(loaded.version).toBe(SNAPSHOT_VERSION);
    expect(loaded.records).toEqual({});
  });

  it('discards a document from an older schema version', async () => {
    const store = flakyStore(false);
    await store.set(SNAPSHOT_KEY, {
      version: SNAPSHOT_VERSION - 1,
      updatedAt: NOW.toISOString(),
      records: { stale: { id: 'stale' } },
    });

    const loaded: DealSnapshot = await loadSnapshot(store);
    expect(loaded.records).toEqual({});
  });
});

describe('recordDealObservations', () => {
  it('persists what it saw so the next build can compare against it', async () => {
    const store = flakyStore(false);

    await recordDealObservations([deal()], NOW, store);
    const { history } = await recordDealObservations([deal({ price: 199 })], LATER, store);

    expect(history.get('walmart-1')).toMatchObject({
      firstSeenAt: NOW.toISOString(),
      isNewLow: true,
      lowPrice: 199,
    });
  });

  it('degrades to no history instead of failing the feed', async () => {
    const { history, warning } = await recordDealObservations([deal()], NOW, flakyStore(true));

    expect(history.size).toBe(0);
    expect(warning).toContain('Deal history unavailable');
  });
});

describe('snapshot store', () => {
  beforeEach(() => {
    resetSnapshotStore();
  });

  it('uses the in-memory driver when Netlify provides no Blobs context', () => {
    const previous = process.env.NETLIFY_BLOBS_CONTEXT;
    delete process.env.NETLIFY_BLOBS_CONTEXT;

    expect(getSnapshotStore().driver).toBe('memory');

    if (previous !== undefined) process.env.NETLIFY_BLOBS_CONTEXT = previous;
  });

  it('round-trips JSON through the memory driver', async () => {
    const store = getSnapshotStore();
    await saveSnapshot(observeDeals(emptySnapshot(NOW), [deal()], NOW).snapshot, store);

    const loaded = await loadSnapshot(store);
    expect(loaded.records['walmart-1']?.name).toBe('Sony WH-1000XM5');
  });
});
