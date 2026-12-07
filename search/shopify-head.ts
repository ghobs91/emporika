// ── Shopify head builder ────────────────────────────────────────────────
//
// The Global Catalog has no browse-by-category mode, so a department's shelf is
// a set of keyword queries ("smart tv", "building blocks"). Those queries drift:
// the observed run of the home page returned a leather tote for "smart tv" and
// Chelsea boots for "building blocks".
//
// The route used to bypass the on-category filter whenever fewer than a dozen
// items survived it, which is exactly when the drift was worst — a thin shelf
// was filled with whatever the query returned. A shorter honest head is better
// than a longer wrong one: the row is assembled from Best Buy, Walmart,
// co-visitation and the keyword-categorised base anyway, so dropping a query
// costs a few cards, while shipping drift costs trust in the whole row.

import { rankShopifyPoolByPopularity } from '@/search/shopify-pool';
import { resolveDepartment } from '@/search/department';
import type { ProductCategory } from '@/types/categories';
import type { ShopifyProduct } from '@/types/shopify';

/** Ranked items kept per department, per query. */
export const SHOPIFY_HEAD_LIMIT = 18;

/**
 * Below this many on-category survivors the shelf is "thin": it is still used,
 * but the log says so, because a thin shelf is usually a query that needs
 * rewriting rather than an empty catalog.
 */
export const SHOPIFY_MIN_ON_CATEGORY = 12;

export interface ShopifyHeadOptions {
  limit?: number;
  minOnCategory?: number;
}

export interface ShopifyHeadResult {
  /** On-category products, most-reviewed first. Empty when nothing qualified. */
  products: ShopifyProduct[];
  /** How many candidates the categoriser accepted. */
  onCategory: number;
  /** How many candidates the query returned. */
  candidates: number;
  /** True when nothing on-category survived, so the query contributed no head. */
  dropped: boolean;
  /** True when the surviving shelf is smaller than `minOnCategory`. */
  thin: boolean;
}

/**
 * Decide which of a drifted keyword result may lead a department row.
 *
 * `category` is the department that *asked* for the query, so it is the
 * authority here — an item that is a different kind of thing is drift, not a
 * candidate, no matter how popular it is. Department comes from the shared
 * resolver (search/department.ts), which judges the product's type and refuses
 * to guess: a backpack with a laptop compartment is a backpack.
 */
export function buildShopifyHead(
  candidates: readonly ShopifyProduct[],
  category: ProductCategory,
  options: ShopifyHeadOptions = {}
): ShopifyHeadResult {
  const limit = options.limit ?? SHOPIFY_HEAD_LIMIT;
  const minOnCategory = options.minOnCategory ?? SHOPIFY_MIN_ON_CATEGORY;

  const onCategory = candidates.filter((product) => {
    const description = product.description?.plain?.slice(0, 400);
    return (
      resolveDepartment({
        name: product.title,
        ...(description ? { description } : {}),
      }) === category
    );
  });

  return {
    products: rankShopifyPoolByPopularity(onCategory, limit),
    onCategory: onCategory.length,
    candidates: candidates.length,
    dropped: onCategory.length === 0,
    thin: onCategory.length < minOnCategory,
  };
}
