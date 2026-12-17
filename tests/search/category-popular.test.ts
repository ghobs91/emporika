// ── Per-category popular feeds ──────────────────────────────────────────
//
// Covers the category-popular contract: the common category set (Best Buy,
// eBay and Walmart intersection), deterministic limit handling, Walmart
// bestseller-query fan-out/interleaving, eBay Buy Marketing BEST_SELLING with
// Browse Best Match fallback, Shopify taxonomy-filtered review-ranked picks,
// and four-retailer merge order. No network: retailer clients are spied and
// the Shopify search entry point is mocked.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { walmartAPI } from '@/lib/walmart';
import { ebayAPI, EbayApiError, EbayScopeUnavailableError } from '@/lib/ebay';
import { searchShopifyProducts } from '@/lib/shopify';
import { fetchBestBuyCategoryRecommendations } from '@/search/bestbuy-recommendations';
import {
  CATEGORY_POPULAR_DEFAULT_LIMIT,
  CATEGORY_POPULAR_FULL_LIMIT,
  CATEGORY_POPULAR_MAX_LIMIT,
  SHOPIFY_CATEGORY_POPULAR_QUERIES,
  WALMART_CATEGORY_POPULAR_QUERIES,
  categoryPopularSources,
  fetchCategoryPopular,
  fetchEbayCategoryPopular,
  fetchShopifyCategoryPopular,
  fetchWalmartCategoryPopular,
  interleaveProductRounds,
  normalizeCategoryPopularLimit,
} from '@/search/category-popular';
import {
  COMMON_CATEGORIES,
  POPULAR_CATEGORIES,
  PRODUCT_CATEGORIES,
  getPopularCategoryConfig,
  isCommonCategory,
  isPopularCategory,
} from '@/types/categories';
import type { UnifiedProduct } from '@/types/unified';
import type { WalmartSearchResponse } from '@/types/walmart';
import type { EbaySearchResponse } from '@/types/ebay';
import type {
  ShopifyProduct,
  ShopifyRating,
  ShopifySearchResponse,
} from '@/types/shopify';

vi.mock('@/lib/shopify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shopify')>();
  return {
    ...actual,
    searchShopifyProducts: vi.fn(async () => null),
  };
});

vi.mock('@/search/bestbuy-recommendations', () => ({
  fetchBestBuyCategoryRecommendations: vi.fn(async () => ({
    byCategory: {
      electronics: [
        {
          id: 'bestbuy-electronics-1',
          name: 'Best Buy Electronics Item One',
          price: 99,
          image: 'https://example.com/bb-e1.jpg',
          productUrl: 'https://example.com/bb-e1',
          source: 'bestbuy',
        },
        {
          id: 'bestbuy-electronics-2',
          name: 'Best Buy Electronics Item Two',
          price: 149,
          image: 'https://example.com/bb-e2.jpg',
          productUrl: 'https://example.com/bb-e2',
          source: 'bestbuy',
        },
      ],
      home: [],
      fashion: [],
      sports: [],
      toys: [],
      all: [],
    },
    statuses: [],
    count: 2,
  })),
}));

function product(id: string, name: string, source: UnifiedProduct['source']): UnifiedProduct {
  return {
    id,
    name,
    price: 19.99,
    image: `https://example.com/${id}.jpg`,
    productUrl: `https://example.com/${id}`,
    source,
  };
}

function walmartResponse(items: Array<{ itemId: number; name: string }>): WalmartSearchResponse {
  return {
    query: 'electronics',
    sort: 'bestseller',
    responseGroup: 'base',
    items: items.map(({ itemId, name }) => ({
      itemId,
      parentItemId: itemId,
      name,
      salePrice: 19.99,
      msrp: 0,
      upc: String(itemId),
      categoryPath: 'Electronics',
      thumbnailImage: `https://example.com/${itemId}.jpg`,
      largeImage: `https://example.com/${itemId}.jpg`,
      productTrackingUrl: `https://www.walmart.com/ip/${itemId}`,
      productUrl: `https://www.walmart.com/ip/${itemId}`,
    })),
    totalResults: items.length,
    start: 1,
    numItems: items.length,
  };
}

function ebayResponse(items: Array<{ itemId: string; title: string }>): EbaySearchResponse {
  return {
    href: '',
    total: items.length,
    limit: items.length,
    offset: 0,
    itemSummaries: items.map(({ itemId, title }) => ({
      itemId,
      title,
      image: { imageUrl: `https://example.com/${itemId}.jpg` },
      price: { value: '19.99', currency: 'USD' },
      itemWebUrl: `https://www.ebay.com/itm/${itemId}`,
      categories: [{ categoryId: '293', categoryName: 'Consumer Electronics' }],
    })),
  };
}

function mockEbayMarketingUnavailable() {
  return vi
    .spyOn(ebayAPI, 'getMerchandisedProducts')
    .mockRejectedValue(new EbayScopeUnavailableError('{"error":"invalid_scope"}'));
}

function shopifyProduct(
  id: string,
  title: string,
  rating?: { value: number; count: number }
): ShopifyProduct {
  const ratingValue: ShopifyRating | undefined = rating
    ? { value: rating.value, scale_max: 5, count: rating.count }
    : undefined;
  return {
    id: `gid://shopify/p/${id}`,
    title,
    description: { plain: `${title} description` },
    price_range: {
      min: { amount: 19.99, currency: 'USD' },
      max: { amount: 19.99, currency: 'USD' },
    },
    media: [{ type: 'image', url: `https://example.com/${id}.jpg` }],
    variants: [
      {
        id: `gid://shopify/ProductVariant/${id}`,
        title: 'Default',
        url: `https://example.com/products/${id}`,
        price: { amount: 19.99, currency: 'USD' },
        seller: { name: 'Example Store', domain: 'example.myshopify.com' },
      },
    ],
    ...(ratingValue ? { rating: ratingValue } : {}),
  } as ShopifyProduct;
}

function shopifyResponse(products: ShopifyProduct[]): ShopifySearchResponse {
  return {
    ucp: { version: '2026-08-25', capabilities: {} },
    products,
    pagination: {
      cursor: 'cursor',
      has_next_page: false,
      total_count: products.length,
    },
  };
}

beforeEach(() => {
  const shopifySearch = vi.mocked(searchShopifyProducts);
  shopifySearch.mockReset();
  shopifySearch.mockResolvedValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('common retailer categories', () => {
  it('is the intersection of Best Buy, eBay and Walmart (fashion excluded)', () => {
    expect(COMMON_CATEGORIES).toEqual(['electronics', 'home', 'sports', 'toys']);
    expect(isCommonCategory('fashion')).toBe(false);
    expect(isCommonCategory('all')).toBe(false);
    expect(isCommonCategory('home')).toBe(true);
    expect(isCommonCategory('unknown')).toBe(false);
  });

  it('every common category has both an eBay department id and a Best Buy category id', () => {
    for (const category of COMMON_CATEGORIES) {
      expect(PRODUCT_CATEGORIES[category].ebayId).toMatch(/^\d+$/);
      expect(PRODUCT_CATEGORIES[category].bestBuyCategory).toBeTruthy();
    }
  });
});

describe('extra popular categories', () => {
  it('appends health & beauty, baby, and books/music/movies to the front-page roster', () => {
    expect(POPULAR_CATEGORIES).toEqual([
      'electronics',
      'home',
      'sports',
      'toys',
      'health-beauty',
      'baby',
      'books-music-movies',
    ]);
    expect(isPopularCategory('health-beauty')).toBe(true);
    expect(isPopularCategory('baby')).toBe(true);
    expect(isPopularCategory('books-music-movies')).toBe(true);
    expect(isPopularCategory('fashion')).toBe(false);
    expect(isPopularCategory('all')).toBe(false);
    expect(isPopularCategory('unknown')).toBe(false);
  });

  it('uses Walmart, eBay and Shopify sources and has three queries per extra shelf', () => {
    for (const category of ['health-beauty', 'baby', 'books-music-movies'] as const) {
      const config = getPopularCategoryConfig(category);
      expect(config.retailers).toEqual(['walmart', 'ebay', 'shopify']);
      expect(config.ebayIds.length).toBeGreaterThan(0);
      expect(config.shopifyCategoryIds.length).toBeGreaterThan(0);
      expect(WALMART_CATEGORY_POPULAR_QUERIES[category]).toHaveLength(3);
      expect(SHOPIFY_CATEGORY_POPULAR_QUERIES[category]).toHaveLength(3);

      const sources = categoryPopularSources(category, 15);
      expect(sources.map((s) => s.id)).toEqual([
        'walmart-category-bestsellers',
        'ebay-category-popularity',
        'shopify-category-popularity',
      ]);
      expect(sources.every((s) => !s.id.startsWith('bestbuy'))).toBe(true);
    }
  });

  it('maps every shelf to Shopify taxonomy category GIDs', () => {
    for (const category of POPULAR_CATEGORIES) {
      const config = getPopularCategoryConfig(category);
      expect(config.shopifyCategoryIds.length).toBeGreaterThan(0);
      for (const gid of config.shopifyCategoryIds) {
        expect(gid).toMatch(/^gid:\/\/shopify\/TaxonomyCategory\/[a-z]+$/);
      }
    }
    expect(getPopularCategoryConfig('electronics').shopifyCategoryIds).toEqual([
      'gid://shopify/TaxonomyCategory/el',
      'gid://shopify/TaxonomyCategory/co',
    ]);
    expect(getPopularCategoryConfig('books-music-movies').shopifyCategoryIds).toEqual([
      'gid://shopify/TaxonomyCategory/me',
    ]);
  });
});

describe('category popular limit handling', () => {
  it('defaults to 15 for home rows and accepts 60 for the full category page', () => {
    expect(CATEGORY_POPULAR_DEFAULT_LIMIT).toBe(15);
    expect(CATEGORY_POPULAR_FULL_LIMIT).toBe(60);
    expect(normalizeCategoryPopularLimit(undefined)).toBe(15);
    expect(normalizeCategoryPopularLimit(Number.NaN)).toBe(15);
    expect(normalizeCategoryPopularLimit(60)).toBe(60);
  });

  it('clamps to 1..60 so a caller cannot request an unbounded feed', () => {
    expect(normalizeCategoryPopularLimit(0)).toBe(1);
    expect(normalizeCategoryPopularLimit(-5)).toBe(1);
    expect(normalizeCategoryPopularLimit(999)).toBe(CATEGORY_POPULAR_MAX_LIMIT);
    expect(normalizeCategoryPopularLimit(15.9)).toBe(15);
  });
});

describe('interleaveProductRounds', () => {
  it('interleaves rank-at-a-time instead of concatenating one query block', () => {
    const out = interleaveProductRounds([
      [product('a1', 'A One', 'walmart'), product('a2', 'A Two', 'walmart')],
      [product('b1', 'B One', 'walmart'), product('b2', 'B Two', 'walmart')],
      [product('c1', 'C One', 'walmart')],
    ]);
    expect(out.map((p) => p.id)).toEqual(['a1', 'b1', 'c1', 'a2', 'b2']);
  });
});

describe('Walmart category bestsellers', () => {
  it('uses three fixed bestseller queries per common category and interleaves them', async () => {
    const queries = WALMART_CATEGORY_POPULAR_QUERIES.electronics;
    const search = vi.spyOn(walmartAPI, 'searchProducts').mockImplementation(async (params) => {
      const query = params.query ?? '';
      const index = Math.max(0, queries.indexOf(query as (typeof queries)[number]));
      return walmartResponse([
        { itemId: index * 10 + 1, name: `Walmart ${query} Top Item` },
        { itemId: index * 10 + 2, name: `Walmart ${query} Second Item` },
      ]);
    });

    const items = await fetchWalmartCategoryPopular('electronics', 15);

    expect(queries).toHaveLength(3);
    for (const query of queries) {
      expect(search).toHaveBeenCalledWith(
        expect.objectContaining({ query, sort: 'bestseller', numItems: 10 })
      );
    }
    // Three query lists interleaved rank-at-a-time, not concatenated.
    expect(items.map((p) => p.name)).toEqual([
      `Walmart ${queries[0]} Top Item`,
      `Walmart ${queries[1]} Top Item`,
      `Walmart ${queries[2]} Top Item`,
      `Walmart ${queries[0]} Second Item`,
      `Walmart ${queries[1]} Second Item`,
      `Walmart ${queries[2]} Second Item`,
    ]);
  });

  it('keeps the surviving queries when one department query rejects', async () => {
    const queries = WALMART_CATEGORY_POPULAR_QUERIES.home;
    vi.spyOn(walmartAPI, 'searchProducts').mockImplementation(async (params) => {
      if (params.query === queries[0]) throw new Error('walmart query failed');
      const index = Math.max(1, queries.indexOf(params.query as (typeof queries)[number]));
      return walmartResponse([
        { itemId: index, name: `Walmart ${params.query} Item` },
      ]);
    });

    const items = await fetchWalmartCategoryPopular('home', 15);
    expect(items.map((p) => p.name)).toEqual([
      `Walmart ${queries[1]} Item`,
      `Walmart ${queries[2]} Item`,
    ]);
  });
});

describe('eBay category popular', () => {
  it('uses Buy Marketing BEST_SELLING catalog products before Browse', async () => {
    const marketing = vi.spyOn(ebayAPI, 'getMerchandisedProducts').mockResolvedValue({
      merchandisedProducts: [
        {
          epid: '12345',
          title: 'eBay Catalog TV',
          image: { imageUrl: 'https://example.com/catalog-tv.jpg' },
          marketPriceDetails: [
            { estimatedStartPrice: { value: '199.99', currency: 'USD' } },
            { estimatedStartPrice: { value: '149.99', currency: 'USD' } },
          ],
          averageRating: '4.6',
          reviewCount: 120,
        },
      ],
    });
    const browse = vi.spyOn(ebayAPI, 'getCategoryPopularProducts');

    const items = await fetchEbayCategoryPopular('electronics', 15);

    expect(marketing).toHaveBeenCalledWith('293', 45, 'BEST_SELLING');
    expect(browse).not.toHaveBeenCalled();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'ebay-product-12345',
      name: 'eBay Catalog TV',
      price: 149.99,
      image: 'https://example.com/catalog-tv.jpg',
      productUrl: 'https://www.ebay.com/p/12345',
      source: 'ebay',
      category: 'Electronics',
      customerRating: 4.6,
      reviewCount: 120,
    });
  });

  it('falls back to Browse Best Match when the Marketing scope is unavailable', async () => {
    const marketing = mockEbayMarketingUnavailable();
    const browse = vi
      .spyOn(ebayAPI, 'getCategoryPopularProducts')
      .mockResolvedValue(ebayResponse([{ itemId: 'eb1', title: 'eBay TV' }]));

    const items = await fetchEbayCategoryPopular('electronics', 15);

    expect(marketing).toHaveBeenCalledWith('293', 45, 'BEST_SELLING');
    expect(browse).toHaveBeenCalledWith('293', 45);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'ebay-eb1',
      name: 'eBay TV',
      source: 'ebay',
      category: 'Consumer Electronics',
    });
  });

  it('falls back when the category mapping is rejected by Marketing', async () => {
    vi.spyOn(ebayAPI, 'getMerchandisedProducts').mockRejectedValue(
      new EbayApiError(400, 'Bad Request', 'invalid category id')
    );
    const browse = vi
      .spyOn(ebayAPI, 'getCategoryPopularProducts')
      .mockResolvedValue(ebayResponse([{ itemId: 'eb2', title: 'eBay Fallback TV' }]));

    const items = await fetchEbayCategoryPopular('electronics', 15);

    expect(browse).toHaveBeenCalledWith('293', 45);
    expect(items.map((p) => p.id)).toEqual(['ebay-eb2']);
  });

  it('does not hide a Marketing server failure behind Browse Best Match', async () => {
    vi.spyOn(ebayAPI, 'getMerchandisedProducts').mockRejectedValue(
      new EbayApiError(500, 'Internal Server Error', 'upstream failed')
    );
    const browse = vi.spyOn(ebayAPI, 'getCategoryPopularProducts');

    await expect(fetchEbayCategoryPopular('electronics', 15)).rejects.toThrow(
      /500 Internal Server Error/
    );
    expect(browse).not.toHaveBeenCalled();
  });

  it('fans books/music/movies across three eBay categories and interleaves them', async () => {
    mockEbayMarketingUnavailable();
    const method = vi
      .spyOn(ebayAPI, 'getCategoryPopularProducts')
      .mockImplementation(async (categoryId) =>
        ebayResponse([
          { itemId: `${categoryId}-0`, title: `eBay ${categoryId} Zero` },
          { itemId: `${categoryId}-1`, title: `eBay ${categoryId} One` },
        ])
      );

    const items = await fetchEbayCategoryPopular('books-music-movies', 15);

    expect(method).toHaveBeenCalledTimes(3);
    expect(method).toHaveBeenCalledWith('267', 20);
    expect(method).toHaveBeenCalledWith('11232', 20);
    expect(method).toHaveBeenCalledWith('11233', 20);
    expect(items.map((p) => p.name)).toEqual([
      'eBay 267 Zero',
      'eBay 11232 Zero',
      'eBay 11233 Zero',
      'eBay 267 One',
      'eBay 11232 One',
      'eBay 11233 One',
    ]);
  });
});

describe('Shopify category popular', () => {
  it('filters by taxonomy GIDs with a rating floor and ranks by review-weighted rating', async () => {
    const search = vi.mocked(searchShopifyProducts);
    search.mockImplementation(async (params) => {
      if (params.query === SHOPIFY_CATEGORY_POPULAR_QUERIES.electronics[0]) {
        return shopifyResponse([
          shopifyProduct('low', 'Low Reviewed Headphones', { value: 4.2, count: 10 }),
          shopifyProduct('high', 'High Reviewed Headphones', { value: 4.8, count: 500 }),
        ]);
      }
      if (params.query === SHOPIFY_CATEGORY_POPULAR_QUERIES.electronics[1]) {
        return shopifyResponse([
          shopifyProduct('mid', 'Mid Reviewed Headphones', { value: 4.5, count: 100 }),
          shopifyProduct('high', 'Duplicate High Reviewed Headphones', { value: 4.8, count: 500 }),
        ]);
      }
      return shopifyResponse([
        shopifyProduct('unrated', 'Unrated Headphones'),
      ]);
    });

    const items = await fetchShopifyCategoryPopular('electronics', 15);

    expect(search).toHaveBeenCalledTimes(3);
    for (const query of SHOPIFY_CATEGORY_POPULAR_QUERIES.electronics) {
      expect(search).toHaveBeenCalledWith(
        expect.objectContaining({
          query,
          filters: expect.objectContaining({
            available: true,
            ships_to: { country: 'US' },
            categories: [
              'gid://shopify/TaxonomyCategory/el',
              'gid://shopify/TaxonomyCategory/co',
            ],
            rating: { variant: { min: 4, min_count: 5 } },
          }),
          context: { address_country: 'US', currency: 'USD', language: 'en' },
        })
      );
    }
    expect(items.map((product) => product.name)).toEqual([
      'High Reviewed Headphones — Example Store',
      'Mid Reviewed Headphones — Example Store',
      'Low Reviewed Headphones — Example Store',
      'Unrated Headphones — Example Store',
    ]);
    expect(items.map((product) => product.id)).toEqual([
      'shopify-high',
      'shopify-mid',
      'shopify-low',
      'shopify-unrated',
    ]);
  });

  it('keeps surviving queries when one Shopify query rejects', async () => {
    const search = vi.mocked(searchShopifyProducts);
    const queries = SHOPIFY_CATEGORY_POPULAR_QUERIES.baby;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    search.mockImplementation(async (params) => {
      if (params.query === queries[0]) throw new Error('shopify query failed');
      return shopifyResponse([
        shopifyProduct('baby-ok', `Shopify Baby ${params.query}`, { value: 4.5, count: 30 }),
      ]);
    });

    const items = await fetchShopifyCategoryPopular('baby', 15);

    expect(search).toHaveBeenCalledTimes(3);
    expect(items).toHaveLength(1);
    expect(items[0].name).toContain('Shopify Baby');
    expect(consoleError).toHaveBeenCalled();
  });

  it('reports a failure when every Shopify query rejects', async () => {
    const search = vi.mocked(searchShopifyProducts);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    search.mockRejectedValue(new Error('shopify down'));

    await expect(fetchShopifyCategoryPopular('home', 15)).rejects.toThrow('shopify down');
    expect(consoleError).toHaveBeenCalledTimes(3);
  });

  it('returns an empty list without searching when a shelf has no taxonomy ids', async () => {
    const search = vi.mocked(searchShopifyProducts);
    const original = getPopularCategoryConfig('sports').shopifyCategoryIds;
    const config = getPopularCategoryConfig('sports') as { shopifyCategoryIds: readonly string[] };
    config.shopifyCategoryIds = [];
    try {
      await expect(fetchShopifyCategoryPopular('sports', 15)).resolves.toEqual([]);
      expect(search).not.toHaveBeenCalled();
    } finally {
      config.shopifyCategoryIds = original;
    }
  });
});

describe('category popular sources and merge', () => {
  it('declares all four retailers with unique ids and labels', () => {
    const sources = categoryPopularSources('toys', 15);
    expect(sources.map((s) => s.id)).toEqual([
      'bestbuy-category-popularity',
      'walmart-category-bestsellers',
      'ebay-category-popularity',
      'shopify-category-popularity',
    ]);
    expect(new Set(sources.map((s) => s.id)).size).toBe(4);
    expect(sources.every((s) => s.label.includes('Toys & Games'))).toBe(true);
  });

  it('never calls Best Buy when merging an extra category without a Best Buy department', async () => {
    const bestBuy = vi.mocked(fetchBestBuyCategoryRecommendations);
    bestBuy.mockClear();
    const queries = WALMART_CATEGORY_POPULAR_QUERIES.baby;
    vi.spyOn(walmartAPI, 'searchProducts').mockImplementation(async (params) => {
      const query = params.query ?? '';
      const index = Math.max(0, queries.indexOf(query as (typeof queries)[number]));
      return walmartResponse([{ itemId: index + 1, name: `Walmart ${query} Baby Item` }]);
    });
    mockEbayMarketingUnavailable();
    vi.spyOn(ebayAPI, 'getCategoryPopularProducts').mockResolvedValue(
      ebayResponse([{ itemId: 'eb-baby', title: 'eBay Baby Item' }])
    );
    vi.mocked(searchShopifyProducts).mockResolvedValue(
      shopifyResponse([
        shopifyProduct('shop-baby', 'Shopify Baby Item', { value: 4.7, count: 80 }),
      ])
    );

    const result = await fetchCategoryPopular('baby', 6);

    expect(bestBuy).not.toHaveBeenCalled();
    expect(result.sources.map((source) => source.id)).toEqual([
      'walmart-category-bestsellers',
      'ebay-category-popularity',
      'shopify-category-popularity',
    ]);
    expect(result.sources.every((source) => source.fetched > 0)).toBe(true);
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.every((item) => item.sourceId !== 'bestbuy-category-popularity')).toBe(true);
  });

  it('merges the four retailer feeds a rank at a time, keeping each source order', async () => {
    const queries = WALMART_CATEGORY_POPULAR_QUERIES.electronics;
    vi.spyOn(walmartAPI, 'searchProducts').mockImplementation(async (params) => {
      const query = params.query ?? '';
      const index = Math.max(0, queries.indexOf(query as (typeof queries)[number]));
      return walmartResponse([
        { itemId: index + 1, name: `Walmart ${query} Product` },
      ]);
    });
    mockEbayMarketingUnavailable();
    vi.spyOn(ebayAPI, 'getCategoryPopularProducts').mockResolvedValue(
      ebayResponse([
        { itemId: 'eb-0', title: 'eBay Product Zero' },
        { itemId: 'eb-1', title: 'eBay Product One' },
      ])
    );
    vi.mocked(searchShopifyProducts).mockResolvedValue(
      shopifyResponse([
        shopifyProduct('sh-0', 'Shopify Product Zero', { value: 4.8, count: 300 }),
        shopifyProduct('sh-1', 'Shopify Product One', { value: 4.6, count: 120 }),
      ])
    );

    const result = await fetchCategoryPopular('electronics', 3);

    expect(result.items).toHaveLength(3);
    expect(result.items.map((item) => item.sourceId)).toEqual([
      'bestbuy-category-popularity',
      'walmart-category-bestsellers',
      'ebay-category-popularity',
    ]);
    expect(result.items.map((item) => item.rank)).toEqual([1, 2, 3]);
    expect(result.sources.every((source) => source.fetched > 0)).toBe(true);
    expect(queries).toHaveLength(3);
  });
});
