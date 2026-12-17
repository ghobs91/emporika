// ── Per-category popular feeds ──────────────────────────────────────────
//
// The home page shows seven category carousels (see POPULAR_CATEGORIES in
// types/categories.ts): the four categories Best Buy, eBay and Walmart all
// sell (Electronics, Home & Kitchen, Sports & Outdoors, Toys & Games), plus
// Health & Beauty, Baby and Books/Music/Movies, which have no Best Buy
// department. Every shelf also asks Shopify's Global Catalog. Each row asks
// the retailers that sell it: "what is most popular in this department right
// now?"
//
// Each retailer answers in its own vocabulary:
//
// 1. `bestbuy-category` — `GET /v1/products/trendingViewed(categoryId=…)`
//    and `mostViewed(categoryId=…)` per department feed (already cached and
//    ranked by Best Buy in search/bestbuy-recommendations.ts). Only used for
//    the four common categories; the extra three shelves never call Best Buy.
// 2. `walmart-category-bestsellers` — Walmart Affiliates search with
//    `sort: 'bestseller'`, fanned across a few department queries for the
//    category. Each query keeps Walmart's own bestseller order; the three
//    query lists are interleaved a rank at a time so no single query owns the
//    head of the category pool.
// 3. `ebay-category-popularity` — first asks the Buy Marketing API
//    `getMerchandisedProducts(category_id, metric_name=BEST_SELLING)`, which
//    ranks catalog products by eBay's own sales velocity. That call needs the
//    `buy.marketing` OAuth scope and a category id Marketing accepts; when the
//    keyset lacks the scope (`invalid_scope`/403) or the category mapping is
//    rejected, this source falls back to category-scoped Browse search with
//    `sort` omitted (eBay Best Match). Books/Music/Movies spans three eBay
//    categories (Books & Magazines, Movies & TV, Music), interleaved a rank
//    at a time. Measured 2026-12-16: the current keyset lacks `buy.marketing`,
//    so the live path exercises that fallback.
// 4. `shopify-category-popularity` — Shopify's Global Catalog has no
//    bestseller ranking or category-only browse for cross-merchant queries.
//    We constrain `search_catalog` with the Shopify taxonomy category GIDs
//    (OR, including descendants) and a departmental query fan-out, add a
//    rating-count floor, then rank the returned pool locally by
//    `shopifyPopularityScore` (rating-weighted review count) via
//    `rankShopifyPoolByPopularity`. This is a review-backed popularity proxy,
//    not Shopify sales rank, so the source label says so.
//
// Selection is the existing deterministic `selectPopular`: dedupe by product
// id and normalized title in source-priority order, then interleave the
// retailers a rank at a time. A partial retailer outage yields a shorter row
// rather than an empty one, and nothing is padded.

import { walmartAPI } from '@/lib/walmart';
import { ebayAPI, EbayApiError, EbayScopeUnavailableError } from '@/lib/ebay';
import { fetchBestBuyCategoryRecommendations } from '@/search/bestbuy-recommendations';
import { selectPopular, type PopularBatch, type PopularSource } from '@/search/popular';
import { convertShopifyToUnified, searchShopifyProducts } from '@/lib/shopify';
import {
  fetchShopifyProductPool,
  rankShopifyPoolByPopularity,
} from '@/search/shopify-pool';
import type { ShopifyProduct } from '@/types/shopify';
import {
  getPopularCategoryConfig,
  isCommonCategory,
  type CommonCategory,
  type PopularCategory,
} from '@/types/categories';
import {
  normalizeEbayMerchandisedProduct,
  normalizeEbayProduct,
  normalizeWalmartProduct,
  type UnifiedProduct,
} from '@/types/unified';
import type { PopularItem, PopularSourceStatus } from '@/types/popular';

/** Home carousel row size: 15 scrollable cards per popular category. */
export const CATEGORY_POPULAR_DEFAULT_LIMIT = 15;

/** Full category page size: "even more" of the same ranked category feed. */
export const CATEGORY_POPULAR_FULL_LIMIT = 60;

/** Hard upper bound accepted by the category-popular API. */
export const CATEGORY_POPULAR_MAX_LIMIT = 60;

/** Per-source timeout; the route also sets maxDuration=60. */
export const CATEGORY_POPULAR_SOURCE_TIMEOUT_MS = 25000;

/**
 * Walmart department queries asked with `sort: 'bestseller'` for each popular
 * category. Fixed (not randomized) so rows are reproducible; three queries per
 * category keep the pool broad enough for a 15-card row and a 60-card page.
 */
export const WALMART_CATEGORY_POPULAR_QUERIES: Record<
  PopularCategory,
  readonly [string, string, string]
> = {
  electronics: ['electronics', 'computer accessories', 'headphones'],
  home: ['home kitchen', 'kitchen appliances', 'bedding'],
  sports: ['sports outdoors', 'fitness equipment', 'camping gear'],
  toys: ['toys', 'board games', 'action figures'],
  'health-beauty': ['health and beauty', 'skin care', 'vitamins supplements'],
  baby: ['baby', 'baby essentials', 'diapers'],
  'books-music-movies': ['books', 'vinyl records', 'dvd movies'],
};

/**
 * Shopify Global Catalog search queries for each shelf. They sit inside the
 * taxonomy category filter (so the query only narrows within the department)
 * and widen the candidate pool before the local review-weighted ranking.
 */
export const SHOPIFY_CATEGORY_POPULAR_QUERIES: Record<
  PopularCategory,
  readonly [string, string, string]
> = {
  electronics: ['electronics', 'computer accessories', 'headphones'],
  home: ['home kitchen', 'kitchen appliances', 'bedding'],
  sports: ['sports outdoors', 'fitness equipment', 'camping gear'],
  toys: ['toys', 'board games', 'action figures'],
  'health-beauty': ['health and beauty', 'skin care', 'vitamins supplements'],
  baby: ['baby', 'baby essentials', 'diapers'],
  'books-music-movies': ['books', 'vinyl records', 'movies'],
};

export function normalizeCategoryPopularLimit(limit?: number | null): number {
  if (limit === undefined || limit === null || !Number.isFinite(limit)) {
    return CATEGORY_POPULAR_DEFAULT_LIMIT;
  }
  return Math.min(Math.max(Math.trunc(limit), 1), CATEGORY_POPULAR_MAX_LIMIT);
}

/**
 * Interleave already-ordered lists a rank at a time so one query cannot
 * arrive as a contiguous block at the front of the category pool.
 */
export function interleaveProductRounds(lists: UnifiedProduct[][]): UnifiedProduct[] {
  const out: UnifiedProduct[] = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let index = 0; index < longest; index++) {
    for (const list of lists) {
      const product = list[index];
      if (product) out.push(product);
    }
  }
  return out;
}

/**
 * Walmart bestsellers for one category, fanned across its department queries.
 * One failed query does not discard the others.
 */
export async function fetchWalmartCategoryPopular(
  category: PopularCategory,
  limit: number
): Promise<UnifiedProduct[]> {
  const perQuery = Math.min(25, Math.max(10, Math.ceil(limit / 2)));
  const queries = WALMART_CATEGORY_POPULAR_QUERIES[category];
  const settled = await Promise.allSettled(
    queries.map((query) =>
      walmartAPI.searchProducts({ query, numItems: perQuery, sort: 'bestseller' })
    )
  );

  const lists: UnifiedProduct[][] = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      lists.push((result.value.items ?? []).map(normalizeWalmartProduct));
    } else {
      console.error(
        `Walmart ${category} bestseller query "${queries[index]}" failed:`,
        result.reason
      );
    }
  });
  return interleaveProductRounds(lists);
}

function categoryDisplayName(category: PopularCategory): string {
  return getPopularCategoryConfig(category)
    .name.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, '')
    .trim();
}

/**
 * Only a missing scope or a rejected category mapping falls back to Browse
 * Best Match. Network/5xx errors stay errors so a service outage is not
 * silently mislabeled as "Best Match" popularity.
 */
function isEbayMarketingFallbackError(error: unknown): boolean {
  if (error instanceof EbayScopeUnavailableError) return true;
  if (error instanceof EbayApiError) {
    return error.status === 400 || error.status === 404 || error.status === 422;
  }
  return false;
}

/**
 * One eBay category: Buy Marketing best sellers first, Browse Best Match only
 * when Marketing cannot be called for this keyset/category.
 */
async function fetchEbayCategoryIdPopular(
  category: PopularCategory,
  ebayId: string,
  requestLimit: number
): Promise<UnifiedProduct[]> {
  const displayName = categoryDisplayName(category);
  const marketingLimit = Math.min(100, Math.max(15, requestLimit));

  try {
    const response = await ebayAPI.getMerchandisedProducts(ebayId, marketingLimit, 'BEST_SELLING');
    return (response.merchandisedProducts ?? []).map((product) =>
      normalizeEbayMerchandisedProduct(product, displayName)
    );
  } catch (error) {
    if (!isEbayMarketingFallbackError(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `eBay Marketing category ${ebayId} unavailable (${message}); falling back to Browse Best Match`
    );
  }

  const response = await ebayAPI.getCategoryPopularProducts(ebayId, requestLimit);
  return (response.itemSummaries ?? []).map(normalizeEbayProduct);
}

/** eBay category popular items inside one category (or several interleaved). */
export async function fetchEbayCategoryPopular(
  category: PopularCategory,
  limit: number
): Promise<UnifiedProduct[]> {
  const ebayIds = getPopularCategoryConfig(category).ebayIds;
  if (ebayIds.length === 0) return [];
  const requestLimit = Math.min(200, Math.max(45, limit * 2));

  if (ebayIds.length === 1) {
    return fetchEbayCategoryIdPopular(category, ebayIds[0], requestLimit);
  }

  const perId = Math.min(200, Math.max(20, Math.ceil(requestLimit / ebayIds.length)));
  const settled = await Promise.allSettled(
    ebayIds.map((ebayId) => fetchEbayCategoryIdPopular(category, ebayId, perId))
  );
  const lists: UnifiedProduct[][] = [];
  let firstError: unknown;
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      lists.push(result.value);
    } else {
      if (!firstError) firstError = result.reason;
      console.error(
        `eBay ${category} category ${ebayIds[index]} failed:`,
        result.reason
      );
    }
  });
  if (lists.length === 0 && firstError) throw firstError;
  return interleaveProductRounds(lists);
}

/** Best Buy's own per-category trendingViewed/mostViewed items. */
export async function fetchBestBuyCategoryPopular(
  category: CommonCategory
): Promise<UnifiedProduct[]> {
  const recommendations = await fetchBestBuyCategoryRecommendations();
  return recommendations.byCategory[category] ?? [];
}

/**
 * Shopify review-backed category pool. Global Catalog returns no sales-rank
 * ordering and cross-merchant category browsing requires a shop scope, so we
 * filter by taxonomy category GIDs and a few department queries, enforce a
 * rating-count floor, and rank the pooled products with the shared
 * review-count-weighted score. One query failing keeps the others; if every
 * query fails the source is reported as failed rather than silently empty.
 */
export async function fetchShopifyCategoryPopular(
  category: PopularCategory,
  limit: number
): Promise<UnifiedProduct[]> {
  const categories = [...getPopularCategoryConfig(category).shopifyCategoryIds];
  if (categories.length === 0) return [];

  const queries = SHOPIFY_CATEGORY_POPULAR_QUERIES[category];
  const products: ShopifyProduct[] = [];
  let firstError: unknown;

  // Sequential within a shelf: the live Global Catalog rate-limits bursts
  // (~5 rapid requests -> 429 with retry_after 1s). Seven home carousels call
  // their sources concurrently, so a shelf should not fire three queries at
  // once on top of that.
  for (const query of queries) {
    try {
      const pool = await fetchShopifyProductPool(
        searchShopifyProducts,
        {
          query,
          filters: {
            available: true,
            ships_to: { country: 'US' },
            categories,
            rating: { variant: { min: 4, min_count: 5 } },
          },
          context: { address_country: 'US', currency: 'USD', language: 'en' },
        },
        1
      );
      products.push(...pool.products);
    } catch (error) {
      if (!firstError) firstError = error;
      console.error(`Shopify ${category} query "${query}" failed:`, error);
    }
  }

  if (products.length === 0 && firstError) throw firstError;

  const unique = new Map<string, ShopifyProduct>();
  for (const product of products) {
    if (!unique.has(product.id)) unique.set(product.id, product);
  }

  const ranked = rankShopifyPoolByPopularity(
    [...unique.values()],
    Math.max(limit, CATEGORY_POPULAR_DEFAULT_LIMIT)
  );
  return convertShopifyToUnified(ranked);
}

/**
 * Sources for one category, highest priority first. Priority decides who wins
 * a deduplicated item; selectPopular then interleaves the retailers. Only the
 * four common categories include Best Buy; the three extra shelves are
 * Walmart + eBay + Shopify. Shopify is last priority because its ordering is
 * a review-backed proxy rather than a retailer popularity ranking.
 */
export function categoryPopularSources(
  category: PopularCategory,
  limit: number
): PopularSource[] {
  const config = getPopularCategoryConfig(category);
  const categoryName = categoryDisplayName(category);

  const sources: PopularSource[] = [];
  if (config.retailers.includes('bestbuy') && isCommonCategory(category)) {
    sources.push({
      id: 'bestbuy-category-popularity',
      label: `Best Buy trending & most viewed — ${categoryName}`,
      fetch: () => fetchBestBuyCategoryPopular(category),
    });
  }
  sources.push(
    {
      id: 'walmart-category-bestsellers',
      label: `Walmart bestsellers — ${categoryName}`,
      fetch: () => fetchWalmartCategoryPopular(category, limit),
    },
    {
      id: 'ebay-category-popularity',
      label: `eBay category bestsellers — ${categoryName}`,
      fetch: () => fetchEbayCategoryPopular(category, limit),
    }
  );
  if (config.retailers.includes('shopify')) {
    sources.push({
      id: 'shopify-category-popularity',
      label: `Shopify popular picks (review-ranked) — ${categoryName}`,
      fetch: () => fetchShopifyCategoryPopular(category, limit),
    });
  }
  return sources;
}

export interface FetchedCategoryPopular {
  items: PopularItem[];
  sources: PopularSourceStatus[];
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    ),
  ]);
}

/**
 * Fetch every retailer's category-popular list and merge them deterministically.
 * A failing or timed-out source is reported in `sources`, never thrown.
 */
export async function fetchCategoryPopular(
  category: PopularCategory,
  limit: number = CATEGORY_POPULAR_DEFAULT_LIMIT
): Promise<FetchedCategoryPopular> {
  const safeLimit = normalizeCategoryPopularLimit(limit);
  const sources = categoryPopularSources(category, safeLimit);

  const settled = await Promise.allSettled(
    sources.map((source) =>
      withTimeout(source.fetch(), CATEGORY_POPULAR_SOURCE_TIMEOUT_MS, source.id)
    )
  );

  const batches: PopularBatch[] = [];
  const statuses: PopularSourceStatus[] = [];

  settled.forEach((result, index) => {
    const source = sources[index];
    if (result.status === 'fulfilled') {
      batches.push({ source, products: result.value });
      statuses.push({ id: source.id, label: source.label, fetched: result.value.length });
      console.log(`Category popular source ${source.id}: ${result.value.length} items`);
    } else {
      const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
      statuses.push({ id: source.id, label: source.label, fetched: 0, error: message });
      console.error(`Category popular source ${source.id} failed:`, result.reason);
    }
  });

  const items = selectPopular(batches, safeLimit);
  return { items, sources: statuses };
}
