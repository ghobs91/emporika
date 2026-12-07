// ── Best Buy recommendation feeds ───────────────────────────────────────
//
// Best Buy's `trendingViewed` and `mostViewed` endpoints return a flat list
// with no category path, so an item's category is only knowable from the
// request that produced it. These tests cover that contract — URL shape,
// normalization, rank-preserving merge, category grouping, dedupe, capping,
// and the "a failed feed costs only its own items" rule. No network: the
// recommendation client methods are spied out.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { bestBuyAPI, buildBestBuyRecommendationPath } from '@/lib/bestbuy';
import {
  BESTBUY_CATEGORY_FEEDS,
  BESTBUY_ITEMS_PER_CATEGORY,
  BESTBUY_RECOMMENDATION_ENDPOINTS,
  fetchBestBuyCategoryRecommendations,
  fetchBestBuyPopularRecommendations,
  groupBestBuyRecommendationsByCategory,
  interleaveRecommendations,
  mergeCategoryHeads,
  normalizeBestBuyRecommendations,
  resetBestBuyRecommendationCache,
  type BestBuyRecommendationItem,
} from '@/search/bestbuy-recommendations';
import type { BestBuyRecommendationResponse } from '@/types/bestbuy';
import type { UnifiedProduct } from '@/types/unified';

function response(
  items: Array<{ sku: string; title: string; rank?: number }>
): BestBuyRecommendationResponse {
  return {
    results: items.map(({ sku, title, rank }) => ({
      sku,
      names: { title },
      prices: { regular: 199.99, current: 149.99 },
      images: { standard: `https://pisces.bbystatic.com/${sku}.jpg` },
      links: { web: `https://www.bestbuy.com/site/${sku}` },
      ...(rank === undefined ? {} : { rank }),
    })),
  };
}

function item(
  overrides: Omit<Partial<BestBuyRecommendationItem>, 'product'> & {
    product?: Partial<UnifiedProduct>;
  } = {}
): BestBuyRecommendationItem {
  const { product, ...rest } = overrides;
  return {
    product: {
      id: 'bestbuy-1',
      name: 'Insignia 24" Class F20 Series Smart TV',
      price: 79.99,
      image: 'https://example.com/tv.jpg',
      productUrl: 'https://example.com/tv',
      source: 'bestbuy',
      ...product,
    },
    endpoint: 'trendingViewed',
    category: 'electronics',
    categoryId: 'abcat0100000',
    rank: 1,
    ...rest,
  };
}

describe('buildBestBuyRecommendationPath', () => {
  it('uses the documented `products/<endpoint>(categoryId=<id>)` form', () => {
    expect(buildBestBuyRecommendationPath('trendingViewed', 'abcat0100000')).toBe(
      'products/trendingViewed(categoryId=abcat0100000)'
    );
    expect(buildBestBuyRecommendationPath('mostViewed', 'pcmcat252700050006')).toBe(
      'products/mostViewed(categoryId=pcmcat252700050006)'
    );
  });

  it('asks the uncategorised endpoint when no category is given', () => {
    expect(buildBestBuyRecommendationPath('trendingViewed')).toBe('products/trendingViewed');
    expect(buildBestBuyRecommendationPath('mostViewed')).toBe('products/mostViewed');
  });

  it('rejects a category id that is not a plain Best Buy id', () => {
    // The id is interpolated into the path, so anything else must not pass.
    expect(() => buildBestBuyRecommendationPath('mostViewed', 'abcat0100000)/products')).toThrow(
      /Invalid Best Buy category id/
    );
  });
});

describe('BESTBUY_CATEGORY_FEEDS', () => {
  it('maps every category Best Buy actually sells into an app category', () => {
    const categories = new Set(BESTBUY_CATEGORY_FEEDS.map((feed) => feed.category));
    expect(categories).toEqual(new Set(['electronics', 'home', 'sports', 'toys']));
  });

  it('leaves fashion to the other retailers (Best Buy sells no apparel)', () => {
    expect(BESTBUY_CATEGORY_FEEDS.some((feed) => feed.category === 'fashion')).toBe(false);
  });

  it('never asks the same category twice, so the quota is not spent twice', () => {
    const ids = BESTBUY_CATEGORY_FEEDS.map((feed) => feed.categoryId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^[A-Za-z0-9]+$/.test(id))).toBe(true);
    expect(BESTBUY_CATEGORY_FEEDS.every((feed) => feed.label.length > 0)).toBe(true);
  });

  it('queries both recommendation endpoints', () => {
    expect([...BESTBUY_RECOMMENDATION_ENDPOINTS]).toEqual(['trendingViewed', 'mostViewed']);
  });

  it('declares at least one endpoint per feed, drawn from the two known ones', () => {
    for (const feed of BESTBUY_CATEGORY_FEEDS) {
      expect(feed.endpoints.length).toBeGreaterThan(0);
      for (const endpoint of feed.endpoints) {
        expect(BESTBUY_RECOMMENDATION_ENDPOINTS).toContain(endpoint);
      }
    }
  });

  it('spreads three or more Best Buy departments across electronics and home', () => {
    // The carousels used to be fed by one department each, which made a whole
    // row look like a single product type (six Best Buy TVs).
    const electronics = BESTBUY_CATEGORY_FEEDS.filter((feed) => feed.category === 'electronics');
    const home = BESTBUY_CATEGORY_FEEDS.filter((feed) => feed.category === 'home');

    expect(electronics.length).toBeGreaterThanOrEqual(3);
    expect(home.length).toBeGreaterThanOrEqual(3);
    expect(new Set(electronics.map((feed) => feed.label)).size).toBe(electronics.length);
  });
});

describe('normalizeBestBuyRecommendations', () => {
  it("keeps Best Buy's own ordering and copies its rank through", () => {
    const items = normalizeBestBuyRecommendations(
      response([
        { sku: '1', title: 'TV A', rank: 3 },
        { sku: '2', title: 'TV B', rank: 7 },
      ]),
      { endpoint: 'trendingViewed', category: 'electronics', categoryId: 'abcat0100000' }
    );

    expect(items.map((entry) => entry.product.id)).toEqual(['bestbuy-1', 'bestbuy-2']);
    expect(items.map((entry) => entry.rank)).toEqual([3, 7]);
    expect(items.every((entry) => entry.endpoint === 'trendingViewed')).toBe(true);
    expect(items.every((entry) => entry.category === 'electronics')).toBe(true);
    expect(items.every((entry) => entry.categoryId === 'abcat0100000')).toBe(true);
  });

  it('falls back to the list position when the retailer omits rank', () => {
    const items = normalizeBestBuyRecommendations(response([{ sku: '9', title: 'Speaker' }]), {
      endpoint: 'mostViewed',
      category: 'home',
      categoryId: 'abcat0900000',
    });

    expect(items[0]?.rank).toBe(1);
    expect(items[0]?.product.price).toBe(149.99);
    expect(items[0]?.product.originalPrice).toBe(199.99);
  });

  it('drops entries that could not render instead of failing the whole feed', () => {
    const payload: BestBuyRecommendationResponse = {
      results: [
        {
          sku: '1',
          names: { title: 'No image' },
          prices: { regular: 10, current: 10 },
          images: { standard: '' },
          links: { web: 'https://example.com/1' },
        },
        {
          sku: '2',
          names: { title: '' },
          prices: { regular: 10, current: 10 },
          images: { standard: 'https://example.com/2.jpg' },
          links: { web: 'https://example.com/2' },
        },
        {
          sku: '3',
          names: { title: 'Renderable' },
          prices: { regular: 10, current: 10 },
          images: { standard: 'https://example.com/3.jpg' },
          links: { web: 'https://example.com/3' },
        },
      ],
    } as BestBuyRecommendationResponse;

    const items = normalizeBestBuyRecommendations(payload, {
      endpoint: 'trendingViewed',
      category: 'toys',
      categoryId: 'pcmcat252700050006',
    });

    expect(items.map((entry) => entry.product.id)).toEqual(['bestbuy-3']);
  });

  it('returns nothing for a missing response', () => {
    expect(
      normalizeBestBuyRecommendations(null, {
        endpoint: 'mostViewed',
        category: 'home',
        categoryId: 'abcat0900000',
      })
    ).toEqual([]);
  });
});

describe('interleaveRecommendations', () => {
  it('merges feeds a rank at a time so both heads reach the top', () => {
    expect(interleaveRecommendations([['trend-1', 'trend-2'], ['viewed-1']]))
      .toEqual(['trend-1', 'viewed-1', 'trend-2']);
  });

  it('continues past an exhausted feed', () => {
    expect(interleaveRecommendations([['a'], ['b', 'c', 'd']])).toEqual(['a', 'b', 'c', 'd']);
  });

  it('returns an empty list when there is nothing to merge', () => {
    expect(interleaveRecommendations([])).toEqual([]);
    expect(interleaveRecommendations([[], []])).toEqual([]);
  });
});

describe('groupBestBuyRecommendationsByCategory', () => {
  it('files an item under the category it was requested for, not its title', () => {
    // Best Buy's payload has no category path: a TV returned by the toys feed
    // is a toys item, and re-deriving that from the title would be wrong.
    const grouped = groupBestBuyRecommendationsByCategory([
      item({
        product: { id: 'bestbuy-tv', name: 'Samsung 65" Class OLED TV' },
        category: 'toys',
        categoryId: 'pcmcat252700050006',
      }),
    ]);

    expect(grouped.toys.map((product) => product.id)).toEqual(['bestbuy-tv']);
    expect(grouped.electronics).toEqual([]);
  });

  it('collapses the same sku appearing in both endpoints of one category', () => {
    const grouped = groupBestBuyRecommendationsByCategory([
      item({ product: { id: 'bestbuy-5' }, endpoint: 'trendingViewed' }),
      item({ product: { id: 'bestbuy-5' }, endpoint: 'mostViewed' }),
    ]);

    expect(grouped.electronics.map((product) => product.id)).toEqual(['bestbuy-5']);
  });

  it('keeps the same product in two different categories (different rows)', () => {
    const grouped = groupBestBuyRecommendationsByCategory([
      item({ product: { id: 'bestbuy-7' }, category: 'home' }),
      item({ product: { id: 'bestbuy-7' }, category: 'electronics' }),
    ]);

    expect(grouped.home).toHaveLength(1);
    expect(grouped.electronics).toHaveLength(1);
  });

  it('interleaves the categories for the combined "all" row', () => {
    const grouped = groupBestBuyRecommendationsByCategory([
      item({ product: { id: 'bestbuy-e1' }, category: 'electronics' }),
      item({ product: { id: 'bestbuy-e2' }, category: 'electronics' }),
      item({ product: { id: 'bestbuy-h1' }, category: 'home' }),
    ]);

    expect(grouped.all.map((product) => product.id)).toEqual([
      'bestbuy-e1',
      'bestbuy-h1',
      'bestbuy-e2',
    ]);
  });

  it('caps each row at the limit without padding', () => {
    const many = Array.from({ length: BESTBUY_ITEMS_PER_CATEGORY + 5 }, (_, index) =>
      item({ product: { id: `bestbuy-${index}` }, category: 'sports' })
    );

    const grouped = groupBestBuyRecommendationsByCategory(many);
    expect(grouped.sports).toHaveLength(BESTBUY_ITEMS_PER_CATEGORY);
    expect(groupBestBuyRecommendationsByCategory(many, 3).sports).toHaveLength(3);
    expect(grouped.fashion).toEqual([]);
  });
});

describe('mergeCategoryHeads', () => {
  function product(id: string, source: UnifiedProduct['source'] = 'bestbuy'): UnifiedProduct {
    return {
      id,
      name: id,
      price: 10,
      image: `https://example.com/${id}.jpg`,
      productUrl: `https://example.com/${id}`,
      source,
    };
  }

  const empty = () => ({ electronics: [], home: [], fashion: [], sports: [], toys: [], all: [] });

  it('interleaves each retailer head a rank at a time instead of stacking blocks', () => {
    const merged = mergeCategoryHeads(
      {
        ...empty(),
        electronics: [
          product('keyword-1', 'walmart'),
          product('keyword-2', 'walmart'),
          product('keyword-3', 'walmart'),
          product('keyword-4', 'walmart'),
        ],
      },
      [
        { electronics: [product('bestbuy-1'), product('bestbuy-2'), product('bestbuy-3')] },
        { electronics: [product('walmart-1', 'walmart'), product('walmart-2', 'walmart')] },
      ]
    );

    // First four cards: three different retailers' heads, then more variety.
    expect(merged.electronics.slice(0, 5).map((entry) => entry.id)).toEqual([
      'bestbuy-1',
      'walmart-1',
      'keyword-1',
      'bestbuy-2',
      'walmart-2',
    ]);
  });

  it('does not duplicate an item the keyword categoriser also placed', () => {
    const merged = mergeCategoryHeads(
      { ...empty(), electronics: [product('bestbuy-1'), product('keyword-1', 'walmart')] },
      [{ electronics: [product('bestbuy-1')] }]
    );

    expect(merged.electronics.map((entry) => entry.id)).toEqual(['bestbuy-1', 'keyword-1']);
  });

  it('gives the bandit-chosen lead first claim on overlapping ids', () => {
    // Live failure: the covisitation head held the TV wall mount that Best Buy
    // also recommends, so it was claimed and filtered out before the lead was
    // rotated into place. The row still reported `lead: covisitation` while
    // opening with a Best Buy card.
    const merged = mergeCategoryHeads(
      { ...empty(), electronics: [product('keyword-1', 'walmart')] },
      [
        { electronics: [product('shared-mount'), product('bestbuy-2')] },
        { electronics: [product('shared-mount', 'shopify'), product('rec-2', 'shopify')] },
      ],
      6,
      { leadByCategory: { electronics: 'covisitation' }, headSources: ['bestbuy', 'covisitation'] }
    );

    expect(merged.electronics[0].id).toBe('shared-mount');
    // Claimed by the lead source, so it appears exactly once.
    expect(merged.electronics.filter((entry) => entry.id === 'shared-mount')).toHaveLength(1);
    expect(merged.electronics.map((entry) => entry.id)).toContain('rec-2');
  });

  it('leaves a category untouched when no retailer head covers it', () => {
    const merged = mergeCategoryHeads(
      { ...empty(), fashion: [product('shopify-1', 'shopify')] },
      [{ electronics: [] }]
    );

    expect(merged.fashion.map((entry) => entry.id)).toEqual(['shopify-1']);
  });

  it('caps a row at the limit without padding it', () => {
    const many = Array.from({ length: 80 }, (_, index) => product(`keyword-${index}`, 'walmart'));
    const merged = mergeCategoryHeads(
      { ...empty(), electronics: many },
      [{ electronics: [product('bestbuy-1')] }],
      10
    );

    expect(merged.electronics).toHaveLength(10);
  });

  it('rebuilds the combined row from the merged category heads', () => {
    const merged = mergeCategoryHeads(
      { ...empty(), home: [product('keyword-home', 'walmart')] },
      [{ electronics: [product('bestbuy-tv')], home: [product('bestbuy-fridge')] }]
    );

    expect(merged.all.map((entry) => entry.id)).toEqual([
      'bestbuy-tv',
      'bestbuy-fridge',
      'keyword-home',
    ]);
  });
});

describe('fetchBestBuyCategoryRecommendations', () => {
  beforeEach(() => {
    resetBestBuyRecommendationCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetBestBuyRecommendationCache();
  });

  it('asks each feed its declared endpoints', async () => {
    const trending = vi.spyOn(bestBuyAPI, 'getTrendingProducts').mockResolvedValue(response([]));
    const viewed = vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockResolvedValue(response([]));

    await fetchBestBuyCategoryRecommendations();

    const expectsTrending = BESTBUY_CATEGORY_FEEDS.filter((feed) =>
      feed.endpoints.includes('trendingViewed')
    );
    const expectsViewed = BESTBUY_CATEGORY_FEEDS.filter((feed) =>
      feed.endpoints.includes('mostViewed')
    );

    expect(trending).toHaveBeenCalledTimes(expectsTrending.length);
    expect(viewed).toHaveBeenCalledTimes(expectsViewed.length);
    expect(trending.mock.calls.map((call) => call[0])).toEqual(
      expectsTrending.map((feed) => feed.categoryId)
    );
    expect(viewed.mock.calls.map((call) => call[0])).toEqual(
      expectsViewed.map((feed) => feed.categoryId)
    );
  });

  it('skips the remaining feeds once a department is full', async () => {
    // Every feed answers with ten distinct items, so electronics fills its cap
    // after three feeds and the department's later feeds must not be paid for.
    let sku = 0;
    const trending = vi.spyOn(bestBuyAPI, 'getTrendingProducts').mockImplementation(async () =>
      response(
        Array.from({ length: 10 }, () => ({ sku: `sku-${sku++}`, title: `Item ${sku}` }))
      )
    );
    const viewed = vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockImplementation(async () =>
      response(
        Array.from({ length: 10 }, () => ({ sku: `sku-${sku++}`, title: `Item ${sku}` }))
      )
    );

    const result = await fetchBestBuyCategoryRecommendations();

    const electronicsIds = new Set(
      BESTBUY_CATEGORY_FEEDS.filter((feed) => feed.category === 'electronics').map(
        (feed) => feed.categoryId
      )
    );
    const electronicsCalls = trending.mock.calls
      .map((call) => call[0])
      .filter((categoryId) => categoryId && electronicsIds.has(categoryId));

    expect(result.byCategory.electronics).toHaveLength(BESTBUY_ITEMS_PER_CATEGORY);
    expect(electronicsCalls.length).toBeLessThan(electronicsIds.size);
    expect(result.statuses.some((status) => status.skipped)).toBe(true);
    expect(viewed).toHaveBeenCalled();
  });

  it('places each feed\'s products in that feed\'s app category', async () => {
    vi.spyOn(bestBuyAPI, 'getTrendingProducts').mockImplementation(async (categoryId?: string) =>
      categoryId === 'pcmcat252700050006'
        ? response([{ sku: 'toy-1', title: 'LEGO City Set', rank: 1 }])
        : response([])
    );
    vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockImplementation(async (categoryId?: string) =>
      categoryId === 'abcat0900000'
        ? response([{ sku: 'appliance-1', title: 'Insignia Top-Freezer Refrigerator', rank: 2 }])
        : response([])
    );

    const result = await fetchBestBuyCategoryRecommendations();

    expect(result.byCategory.toys.map((entry) => entry.id)).toEqual(['bestbuy-toy-1']);
    expect(result.byCategory.home.map((entry) => entry.id)).toEqual(['bestbuy-appliance-1']);
    expect(result.count).toBe(2);
    expect(result.statuses.filter((status) => status.error)).toEqual([]);
  });

  it('keeps the other categories when one feed fails', async () => {
    vi.spyOn(bestBuyAPI, 'getTrendingProducts').mockImplementation(async (categoryId?: string) => {
      if (categoryId === 'abcat0100000') throw new Error('Best Buy trendingViewed API error: 403 - per second limit');
      return response([{ sku: 'ok-1', title: 'NordicTrack Treadmill', rank: 1 }]);
    });
    vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockResolvedValue(response([]));

    const result = await fetchBestBuyCategoryRecommendations();

    expect(result.count).toBeGreaterThan(0);
    const failed = result.statuses.filter((status) => status.error);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.categoryId).toBe('abcat0100000');
    expect(failed[0]?.endpoint).toBe('trendingViewed');
  });

  it('does not throw when every feed fails', async () => {
    vi.spyOn(bestBuyAPI, 'getTrendingProducts').mockRejectedValue(new Error('403 per second limit'));
    vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockRejectedValue(new Error('403 per second limit'));

    const result = await fetchBestBuyCategoryRecommendations();

    expect(result.count).toBe(0);
    expect(result.byCategory.electronics).toEqual([]);
    const declaredEndpoints = BESTBUY_CATEGORY_FEEDS.reduce(
      (total, feed) => total + feed.endpoints.length,
      0
    );
    expect(result.statuses).toHaveLength(declaredEndpoints);
  });

  it('serves a repeat call from cache instead of re-spending the quota', async () => {
    const trending = vi
      .spyOn(bestBuyAPI, 'getTrendingProducts')
      .mockResolvedValue(response([{ sku: '1', title: 'TCL 55" TV', rank: 1 }]));
    const viewed = vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockResolvedValue(response([]));

    await fetchBestBuyCategoryRecommendations();
    const callsAfterFirst = trending.mock.calls.length + viewed.mock.calls.length;
    await fetchBestBuyCategoryRecommendations();

    expect(trending.mock.calls.length + viewed.mock.calls.length).toBe(callsAfterFirst);
  });

  it('shares one in-flight fetch between simultaneous callers', async () => {
    const trending = vi
      .spyOn(bestBuyAPI, 'getTrendingProducts')
      .mockResolvedValue(response([{ sku: '1', title: 'LG OLED TV', rank: 1 }]));
    const viewed = vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockResolvedValue(response([]));

    await Promise.all([
      fetchBestBuyCategoryRecommendations(),
      fetchBestBuyCategoryRecommendations(),
    ]);

    const feedCount = (endpoint: 'trendingViewed' | 'mostViewed') =>
      BESTBUY_CATEGORY_FEEDS.filter((feed) => feed.endpoints.includes(endpoint)).length;

    // Empty responses fill nothing, so no department is skipped and every
    // declared endpoint is asked exactly once despite two simultaneous callers.
    expect(trending.mock.calls.length).toBe(feedCount('trendingViewed'));
    expect(viewed.mock.calls.length).toBe(feedCount('mostViewed'));
  });
});

describe('fetchBestBuyPopularRecommendations', () => {
  beforeEach(() => {
    resetBestBuyRecommendationCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetBestBuyRecommendationCache();
  });

  it('merges trending and most-viewed globally, alternating by rank', async () => {
    vi.spyOn(bestBuyAPI, 'getTrendingProducts').mockResolvedValue(
      response([
        { sku: 't1', title: 'Trending One', rank: 1 },
        { sku: 't2', title: 'Trending Two', rank: 2 },
      ])
    );
    vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockResolvedValue(
      response([{ sku: 'v1', title: 'Viewed One', rank: 1 }])
    );

    const products = await fetchBestBuyPopularRecommendations();

    expect(products.map((product) => product.id)).toEqual([
      'bestbuy-t1',
      'bestbuy-v1',
      'bestbuy-t2',
    ]);
  });

  it('asks the global endpoints first, then one head per department', async () => {
    const trending = vi.spyOn(bestBuyAPI, 'getTrendingProducts').mockResolvedValue(response([]));
    const viewed = vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockResolvedValue(response([]));

    await fetchBestBuyPopularRecommendations();

    expect(viewed).toHaveBeenCalledTimes(1);
    expect(viewed.mock.calls[0]?.[0]).toBeUndefined();
    expect(trending.mock.calls[0]?.[0]).toBeUndefined();
    // The remaining requests are department heads, which keep the row from
    // being the same two narrow global lists every load.
    const departmentCalls = trending.mock.calls.slice(1).map((call) => call[0]);
    expect(departmentCalls.length).toBeGreaterThan(0);
    expect(departmentCalls.every((categoryId) => typeof categoryId === 'string')).toBe(true);
    expect(new Set(departmentCalls).size).toBe(departmentCalls.length);
  });

  it('dedupes a product that is both trending and most viewed', async () => {
    vi.spyOn(bestBuyAPI, 'getTrendingProducts').mockResolvedValue(
      response([{ sku: 'shared', title: 'Jackery Explorer 300', rank: 1 }])
    );
    vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockResolvedValue(
      response([{ sku: 'shared', title: 'Jackery Explorer 300', rank: 3 }])
    );

    const products = await fetchBestBuyPopularRecommendations();
    expect(products.map((product) => product.id)).toEqual(['bestbuy-shared']);
  });

  it('still returns the surviving endpoint when the other one fails', async () => {
    vi.spyOn(bestBuyAPI, 'getTrendingProducts').mockRejectedValue(new Error('403 per second limit'));
    vi.spyOn(bestBuyAPI, 'getMostViewedProducts').mockResolvedValue(
      response([{ sku: 'v1', title: 'Viewed One', rank: 1 }])
    );

    const products = await fetchBestBuyPopularRecommendations();
    expect(products.map((product) => product.id)).toEqual(['bestbuy-v1']);
  });
});
