import { NextResponse } from 'next/server';
import { fetchDealFeed, type DealFeedResult } from '@/search/deals';
import { selectDeals } from '@/search/deals/select';
import { buildLanes, toLaneInput, type DealLanes } from '@/search/deals/lanes';
import { buildFacets, EMPTY_FACETS, type DealFacets } from '@/search/deals/facets';
import { recordDealObservations, type DealHistory } from '@/lib/deal-snapshots';
import type { UnifiedProduct } from '@/types/unified';
import type { ProductCategory } from '@/types/categories';

/**
 * Deals feed for the "Deals for you" carousel and the full `/deals` page.
 *
 * Everything here is a markdown the merchant itself declares — see
 * `search/deals` for the per-retailer signals (Walmart clearance/flash/rollback
 * flags and strikethrough price, Best Buy's `onSale` filter, eBay's Buy Deals
 * feed, Shopify's compare-at prices). A product with only a higher list price
 * is not included: that is normal retail, not a sale.
 *
 * Selection is deterministic (`search/deals/select.ts`): dedupe, rank by
 * stated discount plus review-backed popularity, cap per merchant and per
 * category, then interleave so no single retailer owns the top of the page.
 *
 * The response also reports per-merchant counts and warnings so a degraded feed
 * (e.g. eBay's Deals API awaiting approval) is visible instead of silent.
 *
 * `lanes` carries the time-shaped view of the same deals — new today, ending
 * soon, most popular — as product ids, so the page can build rails without
 * duplicating the cards in the payload.
 *
 * `facets` carries the filters (price ceilings, clearance, coupons, freebies) as
 * product ids over the same deals — filters, not extra inventory.
 *
 * Every build also records what it saw in the deal snapshot
 * (`lib/deal-snapshots.ts`), which is what lets the page say "first seen 3h ago"
 * for retailers that publish no timestamp, and "lowest price we have recorded"
 * for products we have watched before. History is best-effort: if the store is
 * unavailable the feed still returns today's deals.
 */

export const runtime = 'nodejs';
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Wall-clock budgets for this route.
 *
 * Netlify terminates a synchronous function at the gateway (observed: 502 after
 * 30.1s) and that kill lands *outside* every timeout in this codebase, so a slow
 * build was reported to the shopper as a transport error instead of a degraded
 * feed. These deadlines make the route finish on its own terms: the feed is
 * bounded first, then history — which is a nice-to-have — is bounded separately
 * so a slow snapshot store can never hold the response.
 */
const FEED_BUDGET_MS = 13_000;
const HISTORY_BUDGET_MS = 2_500;

/** Resolve with `fallback()` after `ms`, so a stalled await cannot own the request. */
function withDeadline<T>(promise: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback()), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** One deal as served to clients: the product plus why it qualified. */
export interface DealItem {
  product: UnifiedProduct;
  /** Deterministic category, from lib/categorize-product. */
  category: ProductCategory;
  /** Dollars between the merchant's comparison price and the current price. */
  savings: number;
  /** Savings as a fraction of the merchant's comparison price, 0–1. */
  discountPct: number;
  /** What we have observed ourselves over time; absent when history is unavailable. */
  history?: DealHistory;
}

interface DealsPayload {
  deals: DealItem[];
  count: number;
  /** Time-based lane membership, as product ids into `deals`. */
  lanes: DealLanes;
  /** Filter membership (price ceilings, clearance, coupons, freebies). */
  facets: DealFacets;
  /** ISO timestamp this payload was assembled, for the page's "updated" line. */
  servedAt: string;
  sources: Array<{
    source: string;
    count: number;
    warning?: string;
    error?: string;
  }>;
  warnings: string[];
}

let cache: { at: number; payload: DealsPayload } | null = null;

export async function GET() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return NextResponse.json(
      { ...cache.payload, cached: true },
      { headers: { 'Server-Timing': 'cache;desc="hit"' } }
    );
  }

  const timings: string[] = [];

  try {
    let feedExceededBudget = false;
    const feedStartedAt = Date.now();
    const feed = await withDeadline<DealFeedResult>(fetchDealFeed(), FEED_BUDGET_MS, () => {
      feedExceededBudget = true;
      return { candidates: [], sources: [] };
    });
    timings.push(`feed;dur=${Date.now() - feedStartedAt}`);

    const selectStartedAt = Date.now();
    const selected = selectDeals(feed.candidates);
    timings.push(`select;dur=${Date.now() - selectStartedAt}`);

    const now = new Date();
    const historyStartedAt = Date.now();
    const { history, warning: historyWarning } = await withDeadline(
      recordDealObservations(selected, now),
      HISTORY_BUDGET_MS,
      () => ({
        history: new Map<string, DealHistory>(),
        warning: 'Deal history unavailable: the snapshot store exceeded its budget',
      })
    );
    timings.push(`history;dur=${Date.now() - historyStartedAt}`);

    const payload: DealsPayload = {
      deals: selected.map((candidate) => ({
        product: candidate.product,
        category: candidate.category,
        savings: Math.round(candidate.savings * 100) / 100,
        discountPct: Math.round(candidate.discountPct * 10000) / 10000,
        history: history.get(candidate.product.id),
      })),
      count: selected.length,
      // One clock for the whole payload: lanes, expiry and history agree.
      lanes: buildLanes(
        selected.map((candidate) =>
          toLaneInput(candidate, history.get(candidate.product.id)?.firstSeenAt)
        ),
        now
      ),
      facets: buildFacets(selected),
      servedAt: now.toISOString(),
      sources: feed.sources.map((result) => ({
        source: result.source,
        count: result.candidates.length,
        warning: result.warning,
        error: result.error,
      })),
      warnings: [
        ...feed.sources
          .map((result) => result.warning)
          .filter((warning): warning is string => Boolean(warning)),
        ...(historyWarning ? [historyWarning] : []),
        ...(feedExceededBudget
          ? ['The deals feed exceeded its build budget, so this response is partial']
          : []),
      ],
    };

    // A partial feed is cached only for as long as it takes the next request to
    // try again: caching an empty shelf for five minutes would outlive the fault.
    if (feedExceededBudget) {
      return NextResponse.json(
        { ...payload, cached: false },
        { headers: { 'Server-Timing': timings.join(', ') } }
      );
    }

    cache = { at: Date.now(), payload };
    return NextResponse.json(
      { ...payload, cached: false },
      { headers: { 'Server-Timing': timings.join(', ') } }
    );
  } catch (error) {
    console.error('Deals API error:', error);
    return NextResponse.json(
      {
        deals: [],
        count: 0,
        lanes: { newToday: [], endingSoon: [], popular: [] },
        facets: EMPTY_FACETS,
        servedAt: new Date().toISOString(),
        sources: [],
        warnings: [],
        error: 'Failed to load deals',
      },
      { status: 200 }
    );
  }
}
