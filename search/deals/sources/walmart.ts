import { mapWithConcurrency } from '@/search/concurrency';
import { walmartAPI } from '@/lib/walmart';
import { normalizeWalmartProduct } from '@/types/unified';
import type { WalmartProduct } from '@/types/walmart';
import { rotate } from '../rotate';
import { toDealCandidate } from '../select';
import type { DealSourceResult } from '../types';

/**
 * Walmart deals — merchant-declared markdowns only.
 *
 * Walmart publishes its own promotional vocabulary per item: `clearance`,
 * `flashDeal`, `limitedTimeDeal`, `isDailyDeal`, plus `strikeThroughPrice` and
 * `msrp` on item detail. Those are the signals used here; nothing is inferred
 * from our own price history.
 *
 * Two measurements from 2026-11-28 shaped the query list:
 *
 *   - Keyword queries ("clearance", "rollback") return the *tail* of Walmart's
 *     marketplace: no-name sellers (PrettyCare, INSE, KANFUAQ) whose MSRP is
 *     invented, priced 62–88% off. Recognisable products almost never appear.
 *   - Brand and category queries ("sony", "kitchen", "instant pot") return
 *     real merchandise with real rollbacks — Sony ULT WEAR $242→$150, Gourmia
 *     slow cooker $50→$18, Farberware 12-piece $99→$29, Galaxy S25+ $1000→$624.
 *     Walmart's affiliate API has no "on sale" filter (`specialOffer` is
 *     accepted and silently ignored — verified across rollback, clearance and
 *     rollback_and_clearance), so brand-targeted search is the way in.
 *
 * `extraSavings` / `annualEvent` are deliberately ignored: they are set on 93%
 * and 78% of live results and mark a seasonal pricing program, not a deal.
 */

/**
 * Aisle-phrased brand queries. Rotated by hour so the feed changes through the
 * day without ever falling back to unbranded marketplace stock.
 */
export const WALMART_DEAL_QUERIES = [
  'sony',
  'samsung',
  'ninja',
  'dyson',
  'instant pot',
  'kitchen cookware',
  'dewalt',
  'apple airpods',
  'jbl',
  'bose',
  'shark vacuum',
  'lego',
  'nintendo switch',
  'xbox',
  'keurig',
  'cuisinart',
  'roborock',
  'onn electronics',
  'ozark trail',
  'the pioneer woman',
] as const;

const QUERIES_PER_RUN = 8;
const SEARCH_CONCURRENCY = 3;
const ITEMS_PER_QUERY = 25;
/** Item-detail requests per refresh; each one is a signed API call. */
const MAX_ITEM_LOOKUPS = 24;
const LOOKUP_CONCURRENCY = 8;
/**
 * Wall-clock budget for the whole source, below the feed-wide source timeout.
 *
 * Measured 2026-12-06 on a cold build: 8 searches at concurrency 3 take ~7s and
 * 24 item lookups add ~9s, so the source alone ran ~16s locally — the dominant
 * tail of the deals feed and the reason `/api/deals` hit Netlify's 30s function
 * gateway and returned 502. The search phase is the source; detail lookups are
 * only confirmations and may be cut short, so this deadline lands after search
 * and inside the lookups.
 */
const BUDGET_MS = 10_000;
/** A single search or lookup that hangs must not eat the budget. */
const SEARCH_TIMEOUT_MS = 8_000;
const LOOKUP_TIMEOUT_MS = 4_000;

/** Reject after `ms` so one hung request cannot hold a concurrency slot. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/** Walmart's per-item promotion flags that stand on their own. */
function hasPromotionFlag(item: WalmartProduct): boolean {
  return (
    item.clearance === true ||
    item.flashDeal === true ||
    item.limitedTimeDeal === true ||
    item.isDailyDeal === true
  );
}

/** The comparison price Walmart publishes for this row, if any. */
function comparisonPrice(item: WalmartProduct): number | undefined {
  if (typeof item.strikeThroughPrice === 'number' && item.strikeThroughPrice > item.salePrice) {
    return item.strikeThroughPrice;
  }
  if (typeof item.msrp === 'number' && item.msrp > item.salePrice) {
    return item.msrp;
  }
  return undefined;
}

/** Could this row be a declared markdown, pending detail confirmation? */
function isPossibleMarkdown(item: WalmartProduct): boolean {
  return hasPromotionFlag(item) || comparisonPrice(item) !== undefined;
}

/** Strongest-first, then deepest markdown, so lookups land on real deals. */
function priority(a: WalmartProduct, b: WalmartProduct): number {
  const flagDelta = Number(hasPromotionFlag(b)) - Number(hasPromotionFlag(a));
  if (flagDelta !== 0) return flagDelta;
  const savingsOf = (item: WalmartProduct) =>
    (comparisonPrice(item) ?? item.salePrice) - item.salePrice;
  return savingsOf(b) - savingsOf(a);
}

export async function fetchWalmartDealCandidates(now = new Date()): Promise<DealSourceResult> {
  if (!process.env.WALMART_CONSUMER_ID) {
    return {
      source: 'walmart',
      candidates: [],
      error: 'Walmart API credentials are not configured',
    };
  }

  const startedAt = Date.now();
  const remaining = () => BUDGET_MS - (Date.now() - startedAt);
  const outOfTime = () => remaining() <= 0;

  const hour = Math.floor(now.getTime() / 3_600_000);
  const queries = rotate(WALMART_DEAL_QUERIES, hour).slice(0, QUERIES_PER_RUN);

  // Search first: collect the promoted-looking rows across queries.
  const byItemId = new Map<number, WalmartProduct>();
  let succeeded = 0;
  const failures: unknown[] = [];
  await mapWithConcurrency(queries, SEARCH_CONCURRENCY, async (query) => {
    // Past the deadline we stop starting new searches and keep what we have.
    if (outOfTime()) return;
    try {
      const response = await withTimeout(
        walmartAPI.searchProducts({
          query,
          numItems: ITEMS_PER_QUERY,
          sort: 'bestseller',
        }),
        SEARCH_TIMEOUT_MS,
        `Walmart search "${query}"`
      );
      succeeded++;
      for (const item of response.items ?? []) {
        if (!byItemId.has(item.itemId)) byItemId.set(item.itemId, item);
      }
    } catch (error) {
      failures.push(error);
    }
  });

  // Every query failed — this is a real source failure, not an empty catalog.
  if (succeeded === 0) {
    const lastError = failures.at(-1);
    throw lastError instanceof Error ? lastError : new Error('Walmart search failed');
  }

  const pool = [...byItemId.values()].filter(isPossibleMarkdown).sort(priority);
  const needsDetail = pool
    .filter((item) => item.strikeThroughPrice === undefined)
    .slice(0, MAX_ITEM_LOOKUPS);

  const detailed = new Map<number, WalmartProduct>();
  const lookups = mapWithConcurrency(needsDetail, LOOKUP_CONCURRENCY, async (item) => {
    // Lookups are confirmations, not the source: when the budget is spent we
    // fall back to the search row, whose own flags may already prove the deal.
    if (outOfTime()) return;
    try {
      const detail = await withTimeout(
        walmartAPI.getItem(item.itemId),
        Math.min(LOOKUP_TIMEOUT_MS, Math.max(remaining(), 1_000)),
        `Walmart item ${item.itemId}`
      );
      detailed.set(item.itemId, { ...item, ...detail });
    } catch {
      // Keep the search row: its own flags may still prove the markdown.
    }
  });

  // `outOfTime()` only gates *starting* work, so a lookup that began at the
  // deadline could still hold the source for its full timeout — which is how a
  // 10s budget produced a 13s source and, on the deployed function, a 502.
  // Racing the lookup phase against the remaining budget makes the deadline
  // binding: unanswered lookups keep running but their results are ignored.
  await Promise.race([
    lookups,
    new Promise<void>((resolve) =>
      setTimeout(resolve, Math.max(remaining(), 0))
    ),
  ]);

  const candidates = [];
  for (const item of pool) {
    const merged = detailed.get(item.itemId) ?? item;
    const candidate = toDealCandidate(normalizeWalmartProduct(merged));
    if (candidate) candidates.push(candidate);
  }

  return { source: 'walmart', candidates };
}
