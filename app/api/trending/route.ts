import { NextResponse } from 'next/server';
import { walmartAPI } from '@/lib/walmart';
import {
  searchShopifyWithExternalMerchants,
  convertShopifyToUnified,
  extractUPID,
} from '@/lib/shopify';
import {
  fetchShopifyProductPool,
  type ShopifyProductPool,
} from '@/search/shopify-pool';
import { buildShopifyHead } from '@/search/shopify-head';
import { normalizeWalmartProduct, UnifiedProduct } from '@/types/unified';
import { ProductCategory } from '@/types/categories';
import { groupByDepartment } from '@/search/department';
import {
  CATEGORY_ROW_LIMIT,
  fetchBestBuyCategoryRecommendations,
  mergeCategoryHeads,
} from '@/search/bestbuy-recommendations';
import { rowDiversityStats } from '@/search/diversity';
import { loadCovisitationSnapshot } from '@/search/recommendations/store';
import { covisitationHeads } from '@/search/recommendations/source';
import {
  banditView,
  chooseLead,
  type ArmSnapshot as BanditArmSnapshot,
} from '@/search/recommendations/bandit-service';
import type { Lead } from '@/search/recommendations/bandit';
import { armId } from '@/search/recommendations/bandit';
import { withinDeadline } from '@/lib/deadline';
import { WalmartSearchResponse } from '@/types/walmart';

/** Rows the home page paints, in display order. */
const ROW_CATEGORIES = ['electronics', 'home', 'fashion', 'sports', 'toys'] as const;

/**
 * Wall-clock budget for everything that reads or writes the personalisation
 * store (co-visitation snapshot + bandit state), measured from the start of the
 * route.
 *
 * A lead is a preference, never a correctness requirement, so it must never be
 * able to cost the shopper the page. Observed 2026-12-07 on Netlify: the
 * retailer fetches finished in ~4s, `Products grouped by department` logged, and
 * the request then died at the platform's 30s ceiling inside lead selection
 * (`/api/trending` answered 502 with no `Row leads` line). The previous deploy
 * without personalisation answered the same route in 8.8s. A deadline converts
 * a slow store into the deterministic cold-start rows instead of a 502.
 */
const PERSONALISATION_BUDGET_MS = 5_000;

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

/**
 * Shopify Global Catalog searches, one per department.
 *
 * Shopify categories are keyword queries: the Global Catalog has no
 * browse-by-category mode (an empty query needs explicit `filters.shops`) and
 * no popularity ordering, so depth comes from asking several queries rather
 * than paging one.
 *
 * The queries in a department must describe *different product types*. Earlier
 * this list carried a single electronics query ('headphones') and a single
 * fashion query ('shoes'); combined with a 60-item head limit that one shelf
 * filled an entire twelve-card row, which is exactly the "electronics is all
 * headphones, fashion is all shoes" report. Each department now contributes
 * three disjoint types, and there is a per-type cap downstream
 * (search/diversity.ts) so a deep shelf still cannot own the row.
 */
const SHOPIFY_CATEGORY_QUERIES: { category: ProductCategory; query: string }[] = [
  // electronics — computing, displays, audio (distinct types)
  { category: 'electronics', query: 'laptop' },
  { category: 'electronics', query: 'smart tv' },
  { category: 'electronics', query: 'bluetooth speaker' },
  // home — cookware, decor, textiles
  { category: 'home', query: 'cookware' },
  { category: 'home', query: 'wall art' },
  { category: 'home', query: 'bedding' },
  // fashion — bags, bottoms, eyewear (no footwear lead)
  { category: 'fashion', query: 'handbag' },
  { category: 'fashion', query: 'jeans' },
  { category: 'fashion', query: 'sunglasses' },
  // sports — training, weights, outdoors
  { category: 'sports', query: 'yoga mat' },
  { category: 'sports', query: 'dumbbells' },
  { category: 'sports', query: 'camping tent' },
  // toys — construction, tabletop, figures
  { category: 'toys', query: 'building blocks' },
  { category: 'toys', query: 'board game' },
  { category: 'toys', query: 'action figure' },
];

/** Learned recommendations per row. A minority of the forty-eight, on purpose. */
const COVISITATION_ITEMS_PER_ROW = 8;

/** Products filed under a department by the query that requested them. */
type CategoryHeads = Partial<Record<ProductCategory, UnifiedProduct[]>>;

function addHead(heads: CategoryHeads, category: ProductCategory, products: UnifiedProduct[]): void {
  if (products.length === 0) return;
  (heads[category] ??= []).push(...products);
}

export async function GET(request: Request) {
  try {
    console.log('=== Trending API called - fetching all retailer trending products ===');

    // Personalisation inputs. Both are optional: without them the route serves
    // the same cold-start rows it always did.
    //   · sessionId — identifies the bandit's RNG stream (search/recommendations/bandit.ts)
    //   · seeds     — product ids this device engaged with, most recent first
    //                 (lib/events/recent.ts), used to query the co-visitation model
    const requestUrl = new URL(request.url);
    const sessionId = requestUrl.searchParams.get('sessionId')?.slice(0, 64) || 'anonymous';
    const seeds = (requestUrl.searchParams.get('seeds') ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
      .slice(0, 8);
    // `?debug=1` adds the learned bandit state to the response so a real run can
    // show the numbers moving. It exposes no user data — arm ids and Beta counts.
    const debug = requestUrl.searchParams.get('debug') === '1';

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
        fetchShopifyProductPool(searchShopifyWithExternalMerchants, {
          query,
          // Home rows are discovery, not a Shopify-merchant list: brands that
          // don't sell on Shopify are valid shelf candidates (their offers link
          // out to the brand's own product page).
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
      // Only items the shared categoriser files under the department that asked
      // for the query become a head. This used to fall back to the raw pool when
      // fewer than SHOPIFY_MIN_ON_CATEGORY survived, which shipped the query's
      // drift straight into the row (observed 2026-12-06: a leather tote in the
      // electronics row, Chelsea boots in toys). See search/shopify-head.ts.
      const head = buildShopifyHead(pool.products, category);
      if (head.dropped) {
        console.log(
          `· Shopify (${category}) "${query}" had no on-category items of ` +
            `${head.candidates}; query contributed no head`
        );
        return;
      }

      const ranked = head.products.filter((product) => {
        const upid = extractUPID(product.id);
        if (!upid || shopifySeen.has(upid)) return false;
        shopifySeen.add(upid);
        return true;
      });
      const unified = convertShopifyToUnified(ranked);
      allProducts.push(...unified);
      addHead(shopifyHeads, category, unified);
      shopifyTotal += unified.length;
      console.log(
        `✓ Shopify (${category}) "${query}" ranked ${unified.length} of ${head.candidates} candidates ` +
          `(${head.onCategory} on-category${head.thin ? ', thin shelf' : ''} | ` +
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

    // Long tail behind the retailer rows. Department comes from the type
    // taxonomy (search/department.ts), never from copy that mentions a
    // department's products: a roll-top with a laptop compartment is a backpack,
    // and it led the electronics row before this rule existed.
    const resolved = groupByDepartment(
      allProducts.map((product) => ({
        product,
        name: product.name,
        ...(product.shortDescription ? { description: product.shortDescription } : {}),
        ...(product.category ? { category: product.category } : {}),
      }))
    );
    const categorizedProducts: Record<ProductCategory, UnifiedProduct[]> = {
      electronics: resolved.groups.electronics.map((entry) => entry.product),
      home: resolved.groups.home.map((entry) => entry.product),
      fashion: resolved.groups.fashion.map((entry) => entry.product),
      sports: resolved.groups.sports.map((entry) => entry.product),
      toys: resolved.groups.toys.map((entry) => entry.product),
      all: [],
    };

    console.log('Products grouped by department:', {
      electronics: categorizedProducts.electronics.length,
      home: categorizedProducts.home.length,
      fashion: categorizedProducts.fashion.length,
      sports: categorizedProducts.sports.length,
      toys: categorizedProducts.toys.length,
      unresolved: resolved.unresolved.length,
    });

    // ── Learned recommendations ─────────────────────────────────────────
    // Item-item co-visitation over the behavioural log (built hourly by
    // /api/cron/rebuild-covisitation). With seeds this is personal; without
    // them — a new device, or a snapshot built from too little traffic — it is
    // the department's most-engaged items, i.e. a popularity signal, and the
    // response labels it as such.

    // Every store-backed step below runs against one shared deadline so a slow
    // platform store degrades to the cold-start rows instead of hanging the
    // route past the function ceiling (see PERSONALISATION_BUDGET_MS).
    const personalisationDeadline = Date.now() + PERSONALISATION_BUDGET_MS;
    let personalisationFellBack = false;
    const withinBudget = async <T,>(promise: Promise<T>, fallbackValue: T): Promise<T> => {
      const outcome = await withinDeadline(promise, fallbackValue, personalisationDeadline - Date.now());
      if (outcome.fellBack) personalisationFellBack = true;
      return outcome.value;
    };

    const covisHeads: CategoryHeads = {};
    let covisitationAvailable = false;
    try {
      const snapshot = await withinBudget(loadCovisitationSnapshot(), null);
      covisitationAvailable = Boolean(snapshot && Object.keys(snapshot.items).length > 0);
      if (snapshot) {
        for (const category of ROW_CATEGORIES) {
          const heads = covisitationHeads({
            snapshot,
            department: category,
            seeds,
            limit: COVISITATION_ITEMS_PER_ROW,
          });
          if (heads.length > 0) addHead(covisHeads, category, heads);
        }
        console.log(
          `Co-visitation heads: ${Object.entries(covisHeads)
            .map(([category, items]) => `${category}=${items?.length ?? 0}`)
            .join(' ')} | seeds=${seeds.length} | items=${Object.keys(snapshot.items).length}`
        );
      } else {
        console.log('Co-visitation snapshot unavailable; rows are unpersonalised.');
      }
    } catch (error) {
      console.warn('Co-visitation heads skipped:', error);
    }

    // ── Bandit-chosen lead per row ───────────────────────────────────────
    // Only sources that actually produced items for this row are eligible: an
    // arm with nothing behind it would render an empty row and then learn from
    // its own self-inflicted zero.
    const headSources = ['bestbuy', 'shopify', 'covisitation'] as const;
    const leadByCategory: Partial<Record<ProductCategory, Lead>> = {};
    const armByCategory: Partial<Record<ProductCategory, string>> = {};
    const armStatsByCategory: Partial<Record<ProductCategory, BanditArmSnapshot>> = {};
    for (const category of ROW_CATEGORIES) {
      const available: Lead[] = [];
      if ((bestBuyFeeds?.byCategory[category]?.length ?? 0) > 0) available.push('bestbuy');
      if ((shopifyHeads[category]?.length ?? 0) > 0) available.push('shopify');
      if ((covisHeads[category]?.length ?? 0) > 0) available.push('covisitation');
      // 'catalog' always exists: the keyword-categorised base is the fallback.
      available.push('catalog');

      const defaultLead = available[0] ?? 'catalog';
      const startedAt = Date.now();
      const decision = await withinBudget(chooseLead({ category, sessionId, available }), {
        lead: defaultLead,
        armId: armId(category, defaultLead),
        sample: 0,
        stats: { impressions: 0, clicks: 0, rate: 0.5 },
      });
      if (Date.now() - startedAt > 500) {
        console.warn(`[trending] lead selection for ${category} took ${Date.now() - startedAt}ms`);
      }
      leadByCategory[category] = decision.lead;
      armByCategory[category] = decision.armId;
      armStatsByCategory[category] = decision.stats;
    }
    console.log(
      `Row leads: ${JSON.stringify(leadByCategory)}${personalisationFellBack ? ' (personalisation budget exhausted; some rows used the default lead)' : ''}`
    );

    // Each retailer's own popularity ranking is filed under the department it
    // was requested for, then interleaved a rank at a time so the head of a
    // row shows several retailers and product types instead of one block of
    // Best Buy TVs (see mergeCategoryHeads). `diversifyRow` then enforces the
    // per-type cap, which is what actually stops "all headphones".
    const withHeads = mergeCategoryHeads(
      categorizedProducts,
      [bestBuyFeeds?.byCategory ?? {}, shopifyHeads, covisHeads],
      CATEGORY_ROW_LIMIT,
      { leadByCategory, headSources: [...headSources] }
    );

    // Observability for the real run: the painted head of each row must show
    // more than one product type. This is the number that answers the original
    // "is the electronics row all headphones?" report.
    const rows = Object.fromEntries(
      ROW_CATEGORIES.map((category) => {
        const stats = rowDiversityStats(withHeads[category]);
        return [
          category,
          {
            items: withHeads[category].length,
            lead: leadByCategory[category],
            armId: armByCategory[category],
            // Live readout of what the bandit believes about the arm that led
            // this row, so learning is observable rather than claimed.
            armStats: armStatsByCategory[category],
            distinctTypesInRow: stats.distinctTypes,
            maxOfOneTypeInHead: stats.maxPerTypeInHead,
          },
        ];
      })
    );
    console.log('Row composition:', rows);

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
      // Personalisation observability: which arm led each row, and how varied
      // the painted head turned out.
      rows,
      personalisation: {
        sessionId,
        seeds: seeds.length,
        covisitationAvailable,
      },
      // `?debug=1` exposes the learned state so a run can *show* that a click
      // moved the numbers. Nothing user-identifying lives here — arm ids and
      // Beta counts only.
      ...(debug ? { debug: { arms: await withinBudget(banditView(), {}) } } : {}),
      // Observability: which retailer supplied how many ranked items per row.
      heads: {
        shopify: headCounts(shopifyHeads),
        covisitation: headCounts(covisHeads),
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
