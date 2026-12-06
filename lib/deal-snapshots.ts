/**
 * Deal history: what we have actually seen, and when.
 *
 * The feed itself is stateless — every source is asked for today's markdowns and
 * answers with whatever it has right now. That is enough to rank a snapshot, but
 * not enough for the questions a deals page has to answer:
 *
 *   - "is this new, or has it been here all week?"
 *   - "is this the lowest price this product has been?"
 *   - "is this deal still live?"
 *
 * None of those can be answered from a single response, so each feed build
 * records what it observed into a small JSON document. What the record is *not*
 * is a merchant claim: `firstSeenAt` means "we first saw this product at this
 * price", never "the merchant published it then". The card wording keeps that
 * distinction, and `sale.postedAt` (the source's own timestamp) still wins
 * whenever a source publishes one.
 *
 * Only products that were actually selected for the page are recorded — the
 * feed already fetched and rejected the rest, and a snapshot of every candidate
 * would grow without adding a single fact the page can show.
 */

import type { DealCandidate } from '@/search/deals/types';
import type { UnifiedProduct } from '@/types/unified';
import { getSnapshotStore, type SnapshotStore } from './snapshot-store';

/** Bumped when the record shape changes; old documents are discarded. */
export const SNAPSHOT_VERSION = 2;
/** One document: the whole history is small (hundreds of records). */
export const SNAPSHOT_KEY = 'deals/snapshot.json';
/** Records not seen for this long are dropped. */
export const RETENTION_DAYS = 30;

export interface SnapshotRecord {
  id: string;
  source: string;
  name: string;
  /** ISO timestamp of the first observation we recorded. */
  firstSeenAt: string;
  /** ISO timestamp of the most recent observation. */
  lastSeenAt: string;
  /** How many feed builds have seen this product. */
  sightings: number;
  /** Last observed price. */
  price?: number;
  /** Lowest price we have recorded for this product. */
  lowPrice?: number;
  /** When that lowest price was observed. */
  lowPriceAt?: string;
}

export interface DealSnapshot {
  version: number;
  updatedAt: string;
  records: Record<string, SnapshotRecord>;
}

/** What the page may say about one deal, derived from the snapshot. */
export interface DealHistory {
  firstSeenAt: string;
  sightings: number;
  lowPrice?: number;
  lowPriceAt?: string;
  /** True when this observation set a new low for a product we had seen before. */
  isNewLow: boolean;
}

export function emptySnapshot(now: Date = new Date()): DealSnapshot {
  return { version: SNAPSHOT_VERSION, updatedAt: now.toISOString(), records: {} };
}

function usablePrice(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Fold one feed build into the snapshot.
 *
 * Pure and clock-injected: the same snapshot, deals and `now` always produce the
 * same result, which is what makes it testable without a store.
 */
export function observeDeals(
  snapshot: DealSnapshot,
  deals: readonly Pick<DealCandidate, 'product'>[],
  now: Date = new Date()
): { snapshot: DealSnapshot; history: Map<string, DealHistory> } {
  const stamp = now.toISOString();
  const records: Record<string, SnapshotRecord> = { ...snapshot.records };
  const history = new Map<string, DealHistory>();

  for (const { product } of deals) {
    const id = product.id;
    const previous = records[id];
    const price = usablePrice(product.price) ? product.price : undefined;

    const firstSeenAt = previous?.firstSeenAt ?? stamp;
    const lowPrice =
      price === undefined
        ? previous?.lowPrice
        : previous?.lowPrice === undefined
          ? price
          : Math.min(previous.lowPrice, price);
    const isNewLow =
      price !== undefined && previous?.lowPrice !== undefined && price < previous.lowPrice;
    const lowPriceAt = isNewLow
      ? stamp
      : price !== undefined && previous?.lowPrice === undefined
        ? stamp
        : previous?.lowPriceAt;

    records[id] = {
      id,
      source: product.source,
      name: product.name,
      firstSeenAt,
      lastSeenAt: stamp,
      sightings: (previous?.sightings ?? 0) + 1,
      price: price ?? previous?.price,
      lowPrice,
      lowPriceAt,
    };

    history.set(id, {
      firstSeenAt,
      sightings: records[id].sightings,
      lowPrice,
      lowPriceAt,
      isNewLow,
    });
  }

  return { snapshot: { version: SNAPSHOT_VERSION, updatedAt: stamp, records }, history };
}

/** Drop records we have not seen for `days`, so the document stays small. */
export function pruneSnapshot(
  snapshot: DealSnapshot,
  now: Date = new Date(),
  days: number = RETENTION_DAYS
): DealSnapshot {
  const cutoff = now.getTime() - days * 24 * 60 * 60 * 1000;
  const records: Record<string, SnapshotRecord> = {};

  for (const [id, record] of Object.entries(snapshot.records)) {
    const lastSeen = Date.parse(record.lastSeenAt);
    if (Number.isFinite(lastSeen) && lastSeen >= cutoff) records[id] = record;
  }

  return { ...snapshot, records };
}

function isSnapshot(value: unknown): value is DealSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<DealSnapshot>;
  return (
    candidate.version === SNAPSHOT_VERSION &&
    typeof candidate.updatedAt === 'string' &&
    Boolean(candidate.records) &&
    typeof candidate.records === 'object'
  );
}

export async function loadSnapshot(
  store: SnapshotStore = getSnapshotStore()
): Promise<DealSnapshot> {
  const stored = await store.get<DealSnapshot>(SNAPSHOT_KEY);
  // A version bump or a corrupt document must not take the feed down: start over.
  return isSnapshot(stored) ? stored : emptySnapshot();
}

export async function saveSnapshot(
  snapshot: DealSnapshot,
  store: SnapshotStore = getSnapshotStore()
): Promise<void> {
  await store.set(SNAPSHOT_KEY, snapshot);
}

/**
 * Load, observe and persist in one step.
 *
 * History is a *nice to have*: if the store fails (no Blobs context, network,
 * quota), the feed still returns today's deals with no history attached rather
 * than failing the request.
 */
export async function recordDealObservations(
  deals: readonly Pick<DealCandidate, 'product'>[],
  now: Date = new Date(),
  store: SnapshotStore = getSnapshotStore()
): Promise<{ history: Map<string, DealHistory>; warning?: string }> {
  try {
    const snapshot = await loadSnapshot(store);
    const observed = observeDeals(snapshot, deals, now);
    await saveSnapshot(pruneSnapshot(observed.snapshot, now), store);
    return { history: observed.history };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('Deal snapshot unavailable:', message);
    return { history: new Map(), warning: `Deal history unavailable: ${message}` };
  }
}

/** Exported for tests that need a product without a full candidate. */
export type ObservableProduct = Pick<UnifiedProduct, 'id' | 'name' | 'source' | 'price'>;
