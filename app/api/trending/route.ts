import { NextResponse } from 'next/server';
import { walmartAPI } from '@/lib/walmart';
import { searchShopifyProducts, convertShopifyToUnified, extractUPID } from '@/lib/shopify';
import {
  fetchShopifyProductPool,
  rankShopifyPoolByPopularity,
  type ShopifyProductPool,
} from '@/search/shopify-pool';
import { normalizeWalmartProduct, UnifiedProduct } from '@/types/unified';
import { ProductCategory } from '@/types/categories';
import { categorizeText, groupProductsByCategory } from '@/lib/categorize-product';
import {
  CATEGORY_ROW_LIMIT,
  fetchBestBuyCategoryRecommendations,
  mergeCategoryHeads,
} from '@/search/bestbuy-recommendations';
import { WalmartSearchResponse } from '@/types/walmart';

// Set runtime config for serverless function
export const runtime = 'nodejs';
export const maxDuration = 60; // 60 seconds max

/**
 * Walmart departments asked for the carousels.
 *
 * The route used to pick *one random* bestseller query per request, so three
 * of the five categories had no Walmart presence at all and the row's content
 * changed at random. Each query below is filed under the department it was
 * requested for (a Walmart bestseller search answers with that department's
 * shelf), which also stops the keyword categoriser from filing a toy
 * collectible under fashion.
 */
const WALMART_CATEGORY_QUERIES: { category: ProductCategory; query: string }[] = [
  { category: 'electronics', query: 'headphones' },
  { category: 'electronics', query: 'smart tv' },
  { category: 'electronics', query: 'laptop' },
  { category: 'home', query: 'kitchen' },
  { category: 'home', query: 'air fryer' },
  { category: 'home', query: 'vacuum' },
  { category: 'fashion', query: 'shoes' },
  { category: 'fashion', query: 'jacket' },
  { category: 'fashion', query: 'dress' },
  { category: 'sports', query: 'fitness' },
  { category: 'sports', query: 'bike' },
  { category: 'sports', query: 'tent' },
  { category: 'toys', query: 'lego' },
  { category: 'toys', query: 'toys' },
  { category: 'toys', query: 'dolls' },
];

/** Bestsellers per Walmart query. Two per department keeps the row varied. */
const WALMART_ITEMS_PER_QUERY = 15;
/** Ranked Shopify items kept per department (row is 48 deep, 3 sources). */
const SHOPIFY_HEAD_LIMIT = 60;
/** Below this, the on-category filter is too thin to trust over the raw pool. */
const SHOPIFY_MIN_ON_CATEGORY = 12;

/** Shopify Global Catalog searches, one per storefront department. */
/**
 * Shopify categories are keyword queries: the Global Catalog has no
 * browse-by-category mode (an empty query needs explicit `filters.shops`) and
 * no popularity ordering, so a department with a thin shelf gets a second
 * query rather than a bigger page (a page is capped at 50).
 */
const SHOPIFY_CATEGORY_QUERIES: { category: ProductCategory; query: string }[] = [
  { category: 'electronics', query: 'headphones' },
  { category: 'electronics', query: 'smart home' },
  { category: 'home', query: 'home decor' },
  { category: 'home', query: 'kitchen' },
  { category: 'fashion', query: 'shoes' },
  { category: 'sports', query: 'fitness' },
  { category: 'sports', query: 'gym' },
  { category: 'toys', query: 'toys' },
  { category: 'toys', query: 'lego' },
];

/** Products filed under a department by the query that requested them. */
type CategoryHeads = Partial<Record<ProductCategory, UnifiedProduct[]>>;

function addHead(heads: CategoryHeads, category: ProductCategory, products: UnifiedProduct[]): void {
  if (products.length === 0) return;
  (heads[category] ??= []).push(...products);
}

export async function GET() {
  try {
    console.log('=== Trending API called - fetching all retailer trending products ===');

    // Add timeout wrapper to prevent hanging
    const timeoutPromise = <T,>(promise: Promise<T>, ms: number): Promise<T> => {
      return Promise.race([
        promise,
        new Promise<T>((_, reject) =>
          setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms)
        )
      ]);
    };

    // Best Buy — both recommendation endpoints, asked per Best Buy category
    // that maps onto an app category (search/bestbuy-recommendations.ts).
    // These requests are serialized and rate-limit-retried inside lib/bestbuy,
    // so this promise runs alongside the other retailers without bursting.
    const bestBuyPromise = fetchBestBuyCategoryRecommendations().catch((error) => {
      console.error('Best Buy category recommendations failed:', error);
      return null;
    });

    // Target is deliberately disabled — see search/providers/availability.ts.
    // Its Redsky host answers server requests with an HTTP 435 PerimeterX
    // challenge, so calling it here only added a 15s timeout and an empty row.

    const walmartCalls = WALMART_CATEGORY_QUERIES.map(({ query }) =>
      timeoutPromise(
        walmartAPI.searchProducts({
          query,
          numItems: WALMART_ITEMS_PER_QUERY,
          sort: 'bestseller',
        }),
        15000
      )
    );
    console.log(
      `Adding Walmart bestsellers: ${WALMART_CATEGORY_QUERIES.map((c) => c.query).join(', ')}`
    );

    // The Global Catalog has no popularity ordering, so each category is a
    // keyword query and depth comes from paging its cursor (server caps a page
    // at 50). The pool is then ranked by review count before it becomes a head.
    const shopifyCalls = SHOPIFY_CATEGORY_QUERIES.map(({ query }) =>
      timeoutPromise(
        fetchShopifyProductPool(searchShopifyProducts, {
          query,
          filters: {
            ships_to: { country: 'US' },
            available: true,
            rating: { variant: { min: 4.5, min_count: 50 } },
          },
          context: { address_country: 'US' },
        }),
        25000
      )
    );
    console.log(
      `Adding Shopify Global Catalog searches: ${SHOPIFY_CATEGORY_QUERIES.map((c) => c.query).join(', ')}`
    );

    // Fetch from every retailer in parallel. `Promise.allSettled` per retailer
    // so one dead query costs only its own items.
    const [walmartResults, bestBuyFeeds, shopifyResults] = await Promise.all([
      Promise.allSettled(walmartCalls),
      bestBuyPromise,
      Promise.allSettled(shopifyCalls),
    ]);

    const allProducts: UnifiedProduct[] = [];
    const shopifyHeads: CategoryHeads = {};

    // ── Walmart ─────────────────────────────────────────────────────────
    let walmartTotal = 0;
    walmartResults.forEach((result, index) => {
      const { query } = WALMART_CATEGORY_QUERIES[index];
      if (result.status === 'rejected') {
        console.error(`✗ Walmart "${query}" API call failed:`, result.reason);
        return;
      }
      try {
        const items = ((result.value as WalmartSearchResponse).items || []).map(
          normalizeWalmartProduct
        );
        // Walmart's bestseller shelf is coarse: a "shoes" or "headphones"
        // query comes back with the same general bestseller mix, so filing the
        // response under the department that asked for it put headphones in
        // the fashion row (observed 2026-12-03). These items therefore join
        // the keyword-categorised base instead of a forced head.
        allProducts.push(...items);
        walmartTotal += items.length;
      } catch (error) {
        console.error(`✗ Error processing Walmart "${query}" response:`, error);
      }
    });
    console.log(`✓ Walmart returned ${walmartTotal} bestsellers across ${WALMART_CATEGORY_QUERIES.length} queries`);

    // ── Best Buy ────────────────────────────────────────────────────────
    if (bestBuyFeeds) {
      console.log(`✓ Best Buy recommendation feeds returned ${bestBuyFeeds.count} products`, {
        electronics: bestBuyFeeds.byCategory.electronics.length,
        home: bestBuyFeeds.byCategory.home.length,
        sports: bestBuyFeeds.byCategory.sports.length,
        toys: bestBuyFeeds.byCategory.toys.length,
        feedsSkipped: bestBuyFeeds.statuses.filter((s) => s.skipped).length,
        failedFeeds: bestBuyFeeds.statuses.filter((s) => s.error).length,
      });
    } else {
      console.error('✗ Best Buy recommendation feeds unavailable');
    }

    // ── Shopify Global Catalog ──────────────────────────────────────────
    // Dedupe by UPID across category searches; each search's items are filed
    // under the department that asked for them.
    const shopifySeen = new Set<string>();
    let shopifyTotal = 0;
    shopifyResults.forEach((result, index) => {
      const { category, query } = SHOPIFY_CATEGORY_QUERIES[index];
      if (result.status === 'rejected') {
        console.error(
          `✗ Shopify (${query}) search failed:`,
          result.reason instanceof Error ? result.reason.message : result.reason
        );
        return;
      }

      const pool = result.value as ShopifyProductPool;
      // Keyword queries drift ("home decor" returns a t-shirt), and ranking by
      // review count would put that drift at the front of the row, so keep only
      // candidates the shared categoriser agrees belong to this department.
      // Fewer than SHOPIFY_MIN_ON_CATEGORY survivors means the shelf is thin —
      // fall back to the ungated pool rather than shipping an empty row.
      const onCategory = pool.products.filter(
        (product) =>
          categorizeText(
            product.title,
            // Titles on Shopify are brand-heavy ("Crusher® Evo"), so the
            // description is needed for the categoriser to see the product at
            // all. A short snippet is enough and keeps the pass cheap.
            product.description?.plain?.slice(0, 400)
          ) === category
      );
      const gated = onCategory.length >= SHOPIFY_MIN_ON_CATEGORY;
      const ranked = rankShopifyPoolByPopularity(
        gated ? onCategory : pool.products,
        SHOPIFY_HEAD_LIMIT
      ).filter(
        (product) => {
          const upid = extractUPID(product.id);
          if (!upid || shopifySeen.has(upid)) return false;
          shopifySeen.add(upid);
          return true;
        }
      );
      const unified = convertShopifyToUnified(ranked);
      allProducts.push(...unified);
      addHead(shopifyHeads, category, unified);
      shopifyTotal += unified.length;
      console.log(
        `✓ Shopify (${category}) ranked ${unified.length} of ${pool.products.length} candidates ` +
          `(${onCategory.length} on-category${gated ? '' : ', gate bypassed'} | ` +
          `${pool.pages}p of ${pool.totalCount} matches, more=${pool.hasMore})`
      );
    });
    console.log(`Shopify total: ${shopifyTotal} highly-rated products across ${SHOPIFY_CATEGORY_QUERIES.length} categories`);

    console.log(`Total items fetched: ${allProducts.length}`);

    // If no products were fetched, return empty categories to avoid frontend hanging
    if (allProducts.length === 0 && !bestBuyFeeds?.count) {
      console.warn('No products fetched from any retailer');
      const emptyCategories: Record<ProductCategory, UnifiedProduct[]> = {
        electronics: [],
        home: [],
        fashion: [],
        sports: [],
        toys: [],
        all: [],
      };
      return NextResponse.json({
        categorizedProducts: emptyCategories,
      });
    }

    // Keyword categorisation provides the long tail behind the retailer rows.
    const categorizedProducts = groupProductsByCategory(allProducts);

    console.log('Products grouped by keyword:', {
      electronics: categorizedProducts.electronics.length,
      home: categorizedProducts.home.length,
      fashion: categorizedProducts.fashion.length,
      sports: categorizedProducts.sports.length,
      toys: categorizedProducts.toys.length,
      all: categorizedProducts.all.length,
    });

    // Each retailer's own popularity ranking is filed under the department it
    // was requested for, then interleaved a rank at a time so the head of a
    // row shows several retailers and product types instead of one block of
    // Best Buy TVs (see mergeCategoryHeads).
    const withHeads = mergeCategoryHeads(categorizedProducts, [
      bestBuyFeeds?.byCategory ?? {},
      shopifyHeads,
    ]);

    console.log('Carousel rows after merging retailer heads:', {
      electronics: withHeads.electronics.length,
      home: withHeads.home.length,
      fashion: withHeads.fashion.length,
      sports: withHeads.sports.length,
      toys: withHeads.toys.length,
      all: withHeads.all.length,
      limit: CATEGORY_ROW_LIMIT,
    });

    const headCounts = (heads: CategoryHeads) => ({
      electronics: heads.electronics?.length ?? 0,
      home: heads.home?.length ?? 0,
      fashion: heads.fashion?.length ?? 0,
      sports: heads.sports?.length ?? 0,
      toys: heads.toys?.length ?? 0,
    });

    return NextResponse.json({
      categorizedProducts: withHeads,
      // Observability: which retailer supplied how many ranked items per row.
      heads: {
        shopify: headCounts(shopifyHeads),
      },
      bestBuy: bestBuyFeeds
        ? {
            count: bestBuyFeeds.count,
            byCategory: {
              electronics: bestBuyFeeds.byCategory.electronics.length,
              home: bestBuyFeeds.byCategory.home.length,
              sports: bestBuyFeeds.byCategory.sports.length,
              toys: bestBuyFeeds.byCategory.toys.length,
            },
            statuses: bestBuyFeeds.statuses,
          }
        : { count: 0, statuses: [] },
    });
  } catch (error) {
    console.error('Trending items error:', error);

    // Return empty categories instead of error to prevent frontend from hanging
    const emptyCategories: Record<ProductCategory, UnifiedProduct[]> = {
      electronics: [],
      home: [],
      fashion: [],
      sports: [],
      toys: [],
      all: [],
    };

    return NextResponse.json(
      {
        categorizedProducts: emptyCategories,
        error: 'Failed to fetch trending items'
      },
      { status: 200 } // Return 200 to allow frontend to handle gracefully
    );
  }
}
