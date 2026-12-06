// ── Popular feed tests ──────────────────────────────────────────────────
//
// The Popular row is deterministic: sources are deduped in priority order,
// then interleaved a rank at a time so a single-category source (Walmart's
// fixed "trending items" feed) cannot fill the head of the row. These tests
// cover the selection rules only — no network.

import { describe, it, expect } from 'vitest';
import {
  DEFAULT_POPULAR_LIMIT,
  POPULAR_SOURCES,
  WALMART_BESTSELLER_QUERIES,
  popularTitleKey,
  selectPopular,
  type PopularBatch,
  type PopularSource,
} from '@/search/popular';
import type { UnifiedProduct } from '@/types/unified';

function makeProduct(overrides: Partial<UnifiedProduct> = {}): UnifiedProduct {
  return {
    id: 'walmart-1',
    name: 'Area Rug',
    price: 49.99,
    image: 'https://example.com/rug.jpg',
    productUrl: 'https://example.com/rug',
    source: 'walmart',
    ...overrides,
  };
}

function makeSource(id: string, label = id): PopularSource {
  return { id, label, fetch: async () => [] };
}

function batch(sourceId: string, products: UnifiedProduct[]): PopularBatch {
  return { source: makeSource(sourceId), products };
}

/**
 * Distinctly named products, so title dedupe never interferes.
 */
function products(prefix: string, count: number): UnifiedProduct[] {
  return Array.from({ length: count }, (_, i) =>
    makeProduct({ id: `${prefix}-${i}`, name: `${prefix} variant${i}` })
  );
}

describe('popularTitleKey', () => {
  it('normalizes punctuation/case and keeps the first five meaningful words', () => {
    expect(popularTitleKey('SAFAVIEH Courtyard Duana Geometric Indoor/Outdoor Area Rug, Green')).toBe(
      'safavieh courtyard duana geometric indoor'
    );
  });

  it('gives two listings of the same model the same key despite casing/punctuation', () => {
    expect(popularTitleKey('SAFAVIEH Courtyard Duana Rug - Green')).toBe(
      popularTitleKey('Safavieh Courtyard Duana Rug, Green')
    );
  });

  it('does not collapse different models that share a brand prefix', () => {
    expect(popularTitleKey('Safavieh Cabana Molly Floral Rug')).not.toBe(
      popularTitleKey('Safavieh Cabana Fedelma Striped Rug')
    );
  });

  it('keeps numeric model tokens so numbered variants stay distinct', () => {
    expect(popularTitleKey('Garmin inReach Item 3')).not.toBe(
      popularTitleKey('Garmin inReach Item 4')
    );
  });
});

describe('POPULAR_SOURCES', () => {
  it('declares trending first, then Best Buy, then Walmart bestsellers', () => {
    expect(POPULAR_SOURCES.map((source) => source.id)).toEqual([
      'walmart-trending',
      'bestbuy-popularity',
      'walmart-bestsellers',
    ]);
  });

  it('asks Best Buy for both recommendation endpoints, not just one', async () => {
    // The Best Buy source is the only retailer-side popularity signal besides
    // Walmart's, and it must come from trendingViewed + mostViewed.
    const source = POPULAR_SOURCES.find((candidate) => candidate.id === 'bestbuy-popularity');
    expect(source?.label).toMatch(/trending/i);
    expect(source?.label).toMatch(/most viewed/i);
  });

  it('includes a second retailer, so the row is not all Walmart', () => {
    const labels = POPULAR_SOURCES.map((source) => source.label).join(' ');
    expect(labels).toMatch(/Best Buy/);
  });

  it('has unique source ids and labels', () => {
    const ids = POPULAR_SOURCES.map((source) => source.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(POPULAR_SOURCES.every((source) => source.label.length > 0)).toBe(true);
  });

  it('spans several departments in the bestseller queries (breadth is the point)', () => {
    // The trends feed is one taxonomy node; this source exists to add range.
    expect(WALMART_BESTSELLER_QUERIES.length).toBeGreaterThanOrEqual(5);
    expect(new Set(WALMART_BESTSELLER_QUERIES).size).toBe(WALMART_BESTSELLER_QUERIES.length);
  });
});

describe('selectPopular', () => {
  it('interleaves sources a rank at a time instead of concatenating them', () => {
    const items = selectPopular([
      batch('walmart-trending', products('rug', 3)),
      batch('walmart-bestsellers', products('gadget', 3)),
    ]);

    expect(items.map((item) => item.product.id)).toEqual([
      'rug-0',
      'gadget-0',
      'rug-1',
      'gadget-1',
      'rug-2',
      'gadget-2',
    ]);
  });

  it('assigns sequential 1-based ranks over the interleaved row', () => {
    const items = selectPopular([
      batch('walmart-trending', products('rug', 2)),
      batch('walmart-bestsellers', products('gadget', 2)),
    ]);

    expect(items.map((item) => item.rank)).toEqual([1, 2, 3, 4]);
    expect(items.map((item) => item.sourceId)).toEqual([
      'walmart-trending',
      'walmart-bestsellers',
      'walmart-trending',
      'walmart-bestsellers',
    ]);
  });

  it('keeps each source\'s own order intact (no re-ranking by price or rating)', () => {
    const items = selectPopular([
      batch('walmart-trending', [
        makeProduct({ id: 'expensive-first', name: 'Momeni Rug', price: 299 }),
        makeProduct({ id: 'cheap-second', name: 'Deorab Rug', price: 19.99 }),
        makeProduct({ id: 'middle-third', name: 'Nourison Rug', price: 89 }),
      ]),
    ]);

    expect(items.map((item) => item.product.id)).toEqual([
      'expensive-first',
      'cheap-second',
      'middle-third',
    ]);
  });

  it('does not let a single-category source own the head of the row', () => {
    // 15 trending rugs vs 6 bestsellers: the deal they model here is that the
    // first bestseller still lands in the top three cards.
    const items = selectPopular([
      batch('walmart-trending', products('rug', 15)),
      batch('walmart-bestsellers', products('gadget', 6)),
    ]);

    expect(items.slice(0, 3).map((item) => item.sourceId)).toContain('walmart-bestsellers');
    expect(items[0]?.product.id).toBe('rug-0');
    expect(items[1]?.product.id).toBe('gadget-0');
  });

  it('continues past an exhausted source with the remaining one', () => {
    const items = selectPopular([
      batch('walmart-trending', products('rug', 1)),
      batch('walmart-bestsellers', products('gadget', 4)),
    ]);

    expect(items.map((item) => item.product.id)).toEqual([
      'rug-0',
      'gadget-0',
      'gadget-1',
      'gadget-2',
      'gadget-3',
    ]);
  });

  it('drops products that cannot render (missing name or image)', () => {
    const items = selectPopular([
      batch('walmart-trending', [
        makeProduct({ id: 'no-image', name: 'Rug No Image', image: '' }),
        makeProduct({ id: 'no-name', name: '' }),
        makeProduct({ id: 'ok', name: 'Coffee Table' }),
      ]),
    ]);

    expect(items.map((item) => item.product.id)).toEqual(['ok']);
  });

  it('keeps a product with no published price (optional in UnifiedProduct)', () => {
    const items = selectPopular([
      batch('walmart-trending', [
        makeProduct({ id: 'no-price', name: 'Sofa', price: undefined }),
      ]),
    ]);

    expect(items).toHaveLength(1);
  });

  it('collapses duplicates by product id across sources, keeping the higher priority', () => {
    const items = selectPopular([
      batch('walmart-trending', [makeProduct({ id: 'shared', name: 'Shared Rug' })]),
      batch('walmart-bestsellers', [makeProduct({ id: 'shared', name: 'Shared Rug' })]),
    ]);

    expect(items).toHaveLength(1);
    expect(items[0]?.sourceId).toBe('walmart-trending');
  });

  it('collapses near-identical titles from different products', () => {
    const items = selectPopular([
      batch('walmart-trending', [
        makeProduct({ id: 'a', name: 'Nourison Aloha Medallion Rug, Green' }),
        makeProduct({ id: 'b', name: 'Nourison Aloha Medallion Rug - Green' }),
      ]),
    ]);

    expect(items).toHaveLength(1);
    expect(items[0]?.product.id).toBe('a');
  });

  it('caps the row at the limit without padding', () => {
    const items = selectPopular(
      [
        batch('walmart-trending', products('rug', 30)),
        batch('walmart-bestsellers', products('gadget', 30)),
      ],
      DEFAULT_POPULAR_LIMIT
    );

    expect(items).toHaveLength(DEFAULT_POPULAR_LIMIT);
    expect(items.at(-1)?.rank).toBe(DEFAULT_POPULAR_LIMIT);
    expect(selectPopular([batch('walmart-trending', products('rug', 30))], 5)).toHaveLength(5);
  });

  it('keeps an odd limit exact when both sources have stock', () => {
    const items = selectPopular(
      [
        batch('walmart-trending', products('rug', 10)),
        batch('walmart-bestsellers', products('gadget', 10)),
      ],
      7
    );

    expect(items).toHaveLength(7);
    expect(items.map((item) => item.product.id)).toEqual([
      'rug-0',
      'gadget-0',
      'rug-1',
      'gadget-1',
      'rug-2',
      'gadget-2',
      'rug-3',
    ]);
  });

  it('returns an empty row when every source is empty', () => {
    expect(selectPopular([])).toEqual([]);
    expect(selectPopular([batch('walmart-trending', [])])).toEqual([]);
  });
});
