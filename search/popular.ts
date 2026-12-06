// ── Popular feed ────────────────────────────────────────────────────────
//
// "Popular" is a different question from "deals": not "what is marked down"
// but "what is selling right now". That answer comes from retailer-side
// popularity signals, each of which arrives already ranked by the retailer.
// Nothing here re-scores an item: a retailer's own ordering is the only real
// signal we have, and inventing a score on top of it (price, rating, savings)
// would turn "popular" into "cheap". The result is deterministic — same
// source data in, same row out.
//
// Sources (declared in POPULAR_SOURCES):
//
// 1. `walmart-trending` — Walmart Affiliates "Trending Items"
//    (https://walmart.io/docs/affiliates/v1/trending-items → GET /v2/trends).
//    Measured 2026-11-23: a fixed ~15 items, all carrying the same taxonomy
//    node (`5428_1102183_133056`, Patio & Outdoor Decor > Outdoor Rugs), and
//    the endpoint ignores every query parameter tried (categoryId, numItems,
//    publisherId, …). So it is a genuine Walmart signal but structurally
//    single-category: it cannot supply a broad row by itself.
//
// 2. `bestbuy-popularity` — Best Buy's two recommendation endpoints,
//    `GET /v1/products/trendingViewed` and `GET /v1/products/mostViewed`
//    (see search/bestbuy-recommendations.ts). Measured 2026-11-23: the
//    trending feed returned 8 items carrying Best Buy's own `rank`, one item
//    per category (camera, projector, gaming PC, e-reader, coffee maker,
//    security camera, toy, adapter) — a *different retailer's* popularity
//    signal, which is why it sits above more Walmart breadth. Measured
//    2026-12-03: the most-viewed feed adds 3 more globally ranked items, so
//    the two are interleaved a rank at a time (and deduped — a sku can be
//    both trending and most-viewed). Two dead ends measured on the same key:
//    `sort=bestSellingRank.asc` changes nothing (it returns an order identical
//    to no sort, and the `bestSellingRank` / `salesRank*Term` fields are always
//    null), and the path-style category form
//    `products((categoryPath.id=…))/trendingViewed` answers 404 — the working
//    form is `products/trendingViewed(categoryId=…)`, which the per-category
//    carousels use.
//
// 3. `walmart-bestsellers` — Walmart Affiliates search with
//    `sort: 'bestseller'`, fanned across departments. Measured the same day:
//    6 queries returned 58 items spanning 22 distinct taxonomy nodes, i.e. the
//    breadth the trends feed lacks. Each query keeps Walmart's own bestseller
//    ordering; the queries are interleaved a rank at a time so the source's
//    own head is not one department in a block.
//
// Selection rule: sources are deduped in priority order (a higher source wins
// a contested item), then interleaved round-robin so no single source owns the
// top of the row. That matters specifically because source #1 is one category:
// plain concatenation would put 15 rugs ahead of everything else.

import { walmartAPI } from '@/lib/walmart';
import { fetchBestBuyPopularRecommendations } from '@/search/bestbuy-recommendations';
import { productTitleKey } from '@/search/title-key';
import { normalizeWalmartProduct, type UnifiedProduct } from '@/types/unified';
import type { PopularItem } from '@/types/popular';

export type { PopularItem };

/** Default row size for the home-page "Popular" carousel. */
export const DEFAULT_POPULAR_LIMIT = 24;

/**
 * Departments queried with `sort: 'bestseller'`. Fixed (not randomized) so the
 * row is reproducible; each query contributes in Walmart's own bestseller
 * order. Keep this list category-diverse — breadth is its entire purpose.
 */
export const WALMART_BESTSELLER_QUERIES = [
  'electronics',
  'kitchen',
  'toys',
  'fashion',
  'fitness',
  'beauty',
] as const;

/** How many bestsellers to ask Walmart for per query. */
const BESTSELLERS_PER_QUERY = 10;

/** One retailer-side popularity signal. */
export interface PopularSource {
  /** Stable id, surfaced in the API response for observability. */
  id: string;
  /** Human-readable label (logs + response metadata). */
  label: string;
  /**
   * Fetch this source's products **in the retailer's own popularity order**
   * (index 0 = most popular). Must not re-sort, randomize, or pad.
   */
  fetch: () => Promise<UnifiedProduct[]>;
}

/**
 * Interleave already-ordered lists a rank at a time: first item of each list,
 * then second item of each, and so on. Used to stop one query (or department)
 * from arriving as a contiguous block.
 */
function interleaveRounds(lists: UnifiedProduct[][]): UnifiedProduct[] {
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
 * Popularity sources, highest priority first. Priority decides who wins a
 * deduplicated item; the selection below interleaves them so each source is
 * represented near the head of the row.
 */
export const POPULAR_SOURCES: PopularSource[] = [
  {
    id: 'walmart-trending',
    label: 'Walmart trending items',
    fetch: async () => {
      const response = await walmartAPI.getTrendingItems();
      return (response.items ?? []).map(normalizeWalmartProduct);
    },
  },
  {
    id: 'bestbuy-popularity',
    label: 'Best Buy trending & most viewed',
    fetch: async () => fetchBestBuyPopularRecommendations(),
  },
  {
    id: 'walmart-bestsellers',
    label: 'Walmart bestsellers',
    fetch: async () => {
      // One failed department must not cost the whole source its items.
      const settled = await Promise.allSettled(
        WALMART_BESTSELLER_QUERIES.map((query) =>
          walmartAPI.searchProducts({ query, numItems: BESTSELLERS_PER_QUERY, sort: 'bestseller' })
        )
      );

      const lists: UnifiedProduct[][] = [];
      settled.forEach((result, index) => {
        const query = WALMART_BESTSELLER_QUERIES[index];
        if (result.status === 'fulfilled') {
          lists.push((result.value.items ?? []).map(normalizeWalmartProduct));
        } else {
          console.error(`Bestseller query "${query}" failed:`, result.reason);
        }
      });

      return interleaveRounds(lists);
    },
  },
];

/** A source's fetched products, paired with the source that produced them. */
export interface PopularBatch {
  source: PopularSource;
  products: UnifiedProduct[];
}

/**
 * Normalized title key so near-identical listings collapse to one row entry.
 * Same shape of rule as the deals feed: first five meaningful words.
 */
export const popularTitleKey = productTitleKey;
/** A surviving candidate plus the source that supplied it. */
interface Candidate {
  product: UnifiedProduct;
  source: PopularSource;
}

/**
 * Build the Popular row from already-fetched source batches.
 *
 * - Batches must arrive in source priority order.
 * - A product needs a name and an image to render; price is optional because
 *   some retailers publish a catalog without one.
 * - Duplicates collapse by product id and by title key, and the
 *   higher-priority source keeps the slot.
 * - Survivors are interleaved a rank at a time across sources, so a
 *   single-category source cannot fill the head of the row.
 * - `limit` caps the result; there is no padding — a short feed stays short
 *   rather than being filled with filler no retailer ranked popular.
 */
export function selectPopular(
  batches: PopularBatch[],
  limit: number = DEFAULT_POPULAR_LIMIT
): PopularItem[] {
  // 1. Dedupe in priority order → one candidate list per source.
  const seenIds = new Set<string>();
  const seenTitles = new Set<string>();
  const perSource: Candidate[][] = [];

  for (const { source, products } of batches) {
    const candidates: Candidate[] = [];
    for (const product of products) {
      if (!product?.name || !product.image) continue;
      if (seenIds.has(product.id)) continue;

      const key = productTitleKey(product.name);
      if (key && seenTitles.has(key)) continue;

      seenIds.add(product.id);
      if (key) seenTitles.add(key);
      candidates.push({ product, source });
    }
    perSource.push(candidates);
  }

  // 2. Round-robin across sources, a rank at a time.
  const ordered: Candidate[] = [];
  const longest = Math.max(0, ...perSource.map((candidates) => candidates.length));
  for (let index = 0; index < longest && ordered.length < limit; index++) {
    for (const candidates of perSource) {
      if (ordered.length >= limit) break;
      const candidate = candidates[index];
      if (candidate) ordered.push(candidate);
    }
  }

  // 3. Number the final row.
  return ordered.map((candidate, index) => ({
    product: candidate.product,
    rank: index + 1,
    sourceId: candidate.source.id,
    sourceLabel: candidate.source.label,
  }));
}
