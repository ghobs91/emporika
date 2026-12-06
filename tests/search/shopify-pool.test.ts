import { describe, expect, it, vi } from 'vitest';
import {
  SHOPIFY_POOL_MAX_PAGES,
  SHOPIFY_POOL_PAGE_SIZE,
  fetchShopifyProductPool,
  rankShopifyPoolByPopularity,
  shopifyPopularityScore,
  type ShopifySearchFn,
} from '@/search/shopify-pool';
import type { ShopifyProduct, ShopifySearchResponse } from '@/types/shopify';

function product(
  id: string,
  rating?: { value: number; count: number; scale_max?: number }
): ShopifyProduct {
  return {
    id: `gid://shopify/p/${id}`,
    title: `Product ${id}`,
    description: {},
    price_range: { min: { amount: 1000, currency: 'USD' }, max: { amount: 1000, currency: 'USD' } },
    variants: [],
    ...(rating
      ? { rating: { value: rating.value, count: rating.count, scale_max: rating.scale_max ?? 5 } }
      : {}),
  } as ShopifyProduct;
}

function response(
  products: ShopifyProduct[],
  pagination: { cursor?: string; has_next_page: boolean; total_count: number }
): ShopifySearchResponse {
  return {
    ucp: { version: '2026-08-25', capabilities: {} },
    products,
    pagination: {
      cursor: pagination.cursor ?? '',
      has_next_page: pagination.has_next_page,
      total_count: pagination.total_count,
    },
  };
}

describe('fetchShopifyProductPool', () => {
  it('walks the cursor until the page budget is spent', async () => {
    const search = vi
      .fn<ShopifySearchFn>()
      .mockResolvedValueOnce(
        response([product('a'), product('b')], { cursor: 'c1', has_next_page: true, total_count: 373 })
      )
      .mockResolvedValueOnce(
        response([product('c')], { cursor: 'c2', has_next_page: true, total_count: 373 })
      );

    const pool = await fetchShopifyProductPool(search, { query: 'headphones' });

    expect(pool.products.map((p) => p.id)).toEqual([
      'gid://shopify/p/a',
      'gid://shopify/p/b',
      'gid://shopify/p/c',
    ]);
    expect(pool.pages).toBe(SHOPIFY_POOL_MAX_PAGES);
    expect(pool.totalCount).toBe(373);
    expect(pool.hasMore).toBe(true);
    // The catalog clamps anything above 50, so never ask for more.
    expect(search.mock.calls[0][0].pagination).toEqual({ limit: SHOPIFY_POOL_PAGE_SIZE });
    expect(search.mock.calls[1][0].pagination).toEqual({
      limit: SHOPIFY_POOL_PAGE_SIZE,
      cursor: 'c1',
    });
  });

  it('stops early when the catalog reports the last page', async () => {
    const search = vi
      .fn<ShopifySearchFn>()
      .mockResolvedValueOnce(
        response([product('a')], { has_next_page: false, total_count: 1 })
      );

    const pool = await fetchShopifyProductPool(search, { query: 'toys' });

    expect(pool.pages).toBe(1);
    expect(pool.hasMore).toBe(false);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('detects when a page returns nothing usable', async () => {
    const search = vi
      .fn<ShopifySearchFn>()
      .mockResolvedValueOnce(
        response([product('a')], { cursor: 'c1', has_next_page: true, total_count: 2 })
      )
      .mockResolvedValueOnce(response([], { has_next_page: true, total_count: 2 }));

    const pool = await fetchShopifyProductPool(search, { query: 'dolls' });

    expect(pool.products).toHaveLength(1);
    expect(pool.pages).toBe(2);
  });

  it('does not duplicate a product that appears on two pages', async () => {
    const search = vi
      .fn<ShopifySearchFn>()
      .mockResolvedValueOnce(
        response([product('a'), product('b')], { cursor: 'c1', has_next_page: true, total_count: 3 })
      )
      .mockResolvedValueOnce(
        response([product('b'), product('c')], { cursor: 'c2', has_next_page: false, total_count: 3 })
      );

    const pool = await fetchShopifyProductPool(search, { query: 'shoes' });

    expect(pool.products.map((p) => p.id)).toEqual([
      'gid://shopify/p/a',
      'gid://shopify/p/b',
      'gid://shopify/p/c',
    ]);
  });

  it('returns an empty pool when the catalog cannot be reached', async () => {
    const search = vi.fn<ShopifySearchFn>().mockResolvedValueOnce(null);

    const pool = await fetchShopifyProductPool(search, { query: 'lego' });

    expect(pool).toEqual({ products: [], pages: 1, totalCount: 0, hasMore: false });
  });
});

describe('rankShopifyPoolByPopularity', () => {
  it('puts the most-reviewed product first, since the catalog has no sales signal', () => {
    const ranked = rankShopifyPoolByPopularity([
      product('niche', { value: 4.7, count: 51 }),
      product('popular', { value: 4.6, count: 21872 }),
      product('mid', { value: 4.9, count: 900 }),
    ]);

    expect(ranked.map((p) => p.id)).toEqual([
      'gid://shopify/p/popular',
      'gid://shopify/p/mid',
      'gid://shopify/p/niche',
    ]);
  });

  it('normalizes by rating scale before comparing counts', () => {
    const tenScale = shopifyPopularityScore(product('x', { value: 10, count: 1000, scale_max: 10 }));
    const fiveScale = shopifyPopularityScore(product('y', { value: 5, count: 1000 }));

    expect(tenScale).toBe(fiveScale);
  });

  it('treats a missing rating as least popular and never mutates the input', () => {
    const input = [product('unrated'), product('rated', { value: 4.5, count: 120 })];
    const ranked = rankShopifyPoolByPopularity(input);

    expect(ranked.map((p) => p.id)).toEqual([
      'gid://shopify/p/rated',
      'gid://shopify/p/unrated',
    ]);
    expect(input.map((p) => p.id)).toEqual([
      'gid://shopify/p/unrated',
      'gid://shopify/p/rated',
    ]);
  });

  it('honours the limit after ranking', () => {
    const ranked = rankShopifyPoolByPopularity(
      [
        product('a', { value: 4.5, count: 10 }),
        product('b', { value: 4.5, count: 500 }),
        product('c', { value: 4.5, count: 90 }),
      ],
      2
    );

    expect(ranked.map((p) => p.id)).toEqual([
      'gid://shopify/p/b',
      'gid://shopify/p/c',
    ]);
  });
});
