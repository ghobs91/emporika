import type {
  ShopifyProduct,
  ShopifySearchParams,
  ShopifySearchResponse,
} from '@/types/shopify';

/**
 * One page of the Shopify Global Catalog can never exceed 50 products: the
 * server clamps `pagination.limit` (asking for 200 returns 50), so the only way
 * to widen a category pool is to walk cursors. Verified 2026-12-03 against
 * `https://catalog.shopify.com/api/ucp/mcp`.
 */
export const SHOPIFY_POOL_PAGE_SIZE = 50;

/** Pages walked per query by default (100 candidates per category). */
export const SHOPIFY_POOL_MAX_PAGES = 2;

export interface ShopifyProductPool {
  products: ShopifyProduct[];
  /** Pages actually requested. */
  pages: number;
  /** Server-reported match count for the query (`pagination.total_count`). */
  totalCount: number;
  /** True when the catalog had more matches than were fetched. */
  hasMore: boolean;
}

export type ShopifySearchFn = (
  params: ShopifySearchParams
) => Promise<ShopifySearchResponse | null>;

/**
 * Fetch a category's candidate pool by walking the catalog's cursor.
 *
 * The Global Catalog exposes no popularity ordering or browse-by-category
 * mode (only `search_catalog`, and a query is required unless specific shops
 * are named), so a category is expressed as a keyword query and depth comes
 * from paging. Pages are fetched sequentially — each cursor lives inside the
 * previous response.
 */
export async function fetchShopifyProductPool(
  search: ShopifySearchFn,
  params: ShopifySearchParams,
  maxPages: number = SHOPIFY_POOL_MAX_PAGES
): Promise<ShopifyProductPool> {
  const products: ShopifyProduct[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let pages = 0;
  let totalCount = 0;
  let hasMore = false;

  while (pages < maxPages) {
    const response = await search({
      ...params,
      pagination: {
        ...params.pagination,
        limit: SHOPIFY_POOL_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      },
    });
    pages += 1;

    const page = response?.products ?? [];
    for (const product of page) {
      if (seen.has(product.id)) continue;
      seen.add(product.id);
      products.push(product);
    }

    totalCount = response?.pagination?.total_count ?? totalCount;
    const nextCursor = response?.pagination?.cursor;
    hasMore = Boolean(response?.pagination?.has_next_page);
    if (!hasMore || !nextCursor || page.length === 0) break;
    cursor = nextCursor;
  }

  return { products, pages, totalCount, hasMore };
}

/**
 * Ranking score for a catalog product: review count weighted by how close its
 * rating is to the top of its scale.
 *
 * Shopify's catalog returns no sales or trend signal, and this pool is already
 * filtered to well-reviewed items, so accumulated review count is the most
 * honest popularity proxy available (`Crusher Evo`: 4.6 / 21,872 reviews vs
 * `ARROW PRO H858`: 4.7 / 51 — the former is the popular item).
 */
export function shopifyPopularityScore(product: ShopifyProduct): number {
  const rating = product.rating;
  if (!rating) return 0;
  const scale = rating.scale_max > 0 ? rating.scale_max : 5;
  const normalized = Math.min(Math.max(rating.value / scale, 0), 1);
  return Math.max(rating.count ?? 0, 0) * normalized;
}

/** Most-reviewed first, best-rated breaking ties; stable and non-mutating. */
export function rankShopifyPoolByPopularity(
  products: ShopifyProduct[],
  limit?: number
): ShopifyProduct[] {
  return [...products]
    .sort((a, b) => {
      const scoreDiff = shopifyPopularityScore(b) - shopifyPopularityScore(a);
      if (scoreDiff !== 0) return scoreDiff;
      return (b.rating?.value ?? 0) - (a.rating?.value ?? 0);
    })
    .slice(0, limit);
}
