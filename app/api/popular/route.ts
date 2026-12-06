import { NextResponse } from 'next/server';
import {
  DEFAULT_POPULAR_LIMIT,
  POPULAR_SOURCES,
  selectPopular,
  type PopularBatch,
} from '@/search/popular';
import type { PopularItem, PopularSourceStatus } from '@/types/popular';

/**
 * Popular feed for the home page "Popular" carousel.
 *
 * Asks every registered popularity source for the products it currently ranks
 * as popular, then takes them in source-priority order (see search/popular.ts).
 * Nothing here re-ranks: the retailers' own ordering is the signal.
 *
 * A source that fails or times out is dropped with a log line rather than
 * failing the row — the feed is a nice-to-have and a partial row beats none.
 */

export const runtime = 'nodejs';
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 5 * 60 * 1000;
const SOURCE_TIMEOUT_MS = 15000;

interface PopularPayload {
  items: PopularItem[];
  count: number;
  sources: PopularSourceStatus[];
}

let cache: { at: number; payload: PopularPayload } | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    ),
  ]);
}

async function fetchAllSources(): Promise<{ batches: PopularBatch[]; sources: PopularSourceStatus[] }> {
  const settled = await Promise.allSettled(
    POPULAR_SOURCES.map((source) =>
      withTimeout(source.fetch(), SOURCE_TIMEOUT_MS, source.id)
    )
  );

  const batches: PopularBatch[] = [];
  const sources: PopularSourceStatus[] = [];

  settled.forEach((result, index) => {
    const source = POPULAR_SOURCES[index];
    if (result.status === 'fulfilled') {
      batches.push({ source, products: result.value });
      sources.push({ id: source.id, label: source.label, fetched: result.value.length });
      console.log(`Popular source ${source.id}: ${result.value.length} items`);
    } else {
      const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
      sources.push({ id: source.id, label: source.label, fetched: 0, error: message });
      console.error(`Popular source ${source.id} failed:`, result.reason);
    }
  });

  return { batches, sources };
}

export async function GET() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return NextResponse.json({ ...cache.payload, cached: true });
  }

  try {
    const { batches, sources } = await fetchAllSources();
    const items = selectPopular(batches, DEFAULT_POPULAR_LIMIT);
    const payload: PopularPayload = { items, count: items.length, sources };

    // Only cache a feed that actually has something in it, so a transient
    // source outage doesn't pin an empty row for the whole TTL.
    if (items.length > 0) cache = { at: Date.now(), payload };

    return NextResponse.json(payload);
  } catch (error) {
    console.error('Popular API error:', error);
    return NextResponse.json(
      { items: [], count: 0, sources: [], error: 'Failed to load popular items' },
      { status: 200 }
    );
  }
}
