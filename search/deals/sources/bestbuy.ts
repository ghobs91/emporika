import { bestBuyAPI } from '@/lib/bestbuy';
import { normalizeBestBuyProduct } from '@/types/unified';
import { toDealCandidate } from '../select';
import type { DealSourceResult } from '../types';

/**
 * Best Buy deals — the `onSale` flag Best Buy sets on its own catalog.
 *
 * The filter runs server-side (`(onSale=true)&(onlineAvailability=true)`), so
 * every returned product is one Best Buy itself marks down; `regularPrice` is
 * the comparison price it publishes alongside.
 *
 * Ordering is `salesRankShortTerm.asc` only. Measured 2026-11-28:
 *   - `salesRankShortTerm.asc` → mainstream products that happen to be on sale
 *     (GE appliances, Hisense TVs, headphones, cameras).
 *   - `percentSavings.desc`    → the brands whose MSRP is permanently fictional.
 *     Sonance and bObsweep filled the page with "80% off" on the same four
 *     SKUs, plus ZAGG stylus tips at 91% off. Sorting by discount optimises
 *     for invented list prices, which is precisely the wrong signal.
 *
 * A price floor and a review floor still cut the accessory tail. Best Buy
 * rate-limits per second (HTTP 403 "reached the per second limit"), so the
 * second request is spaced and a throttled request is retried once.
 */

const PAGE_SIZE = 50;
const MIN_PERCENT_SAVINGS = 20;
/** Filters out stylus tips, cases and cables that dominate percentage-off. */
const MIN_PRICE = 50;
/** Keeps obscure listings with no shopper signal out of a "best deals" page. */
const MIN_REVIEWS = 50;
const REQUEST_SPACING_MS = 1_100;
const THROTTLE_RETRY_MS = 2_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isThrottled(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('per second limit') || message.includes('"errorCode":"403"');
}

async function fetchPage(page: number): Promise<Awaited<ReturnType<typeof bestBuyAPI.getOnSaleProducts>>> {
  try {
    return await bestBuyAPI.getOnSaleProducts({
      page,
      pageSize: PAGE_SIZE,
      minPercentSavings: MIN_PERCENT_SAVINGS,
      minPrice: MIN_PRICE,
      minReviews: MIN_REVIEWS,
      sort: 'salesRankShortTerm.asc',
    });
  } catch (error) {
    if (!isThrottled(error)) throw error;
    await sleep(THROTTLE_RETRY_MS);
    return bestBuyAPI.getOnSaleProducts({
      page,
      pageSize: PAGE_SIZE,
      minPercentSavings: MIN_PERCENT_SAVINGS,
      minPrice: MIN_PRICE,
      minReviews: MIN_REVIEWS,
      sort: 'salesRankShortTerm.asc',
    });
  }
}

export async function fetchBestBuyDealCandidates(): Promise<DealSourceResult> {
  if (!process.env.BESTBUY_API_KEY) {
    return {
      source: 'bestbuy',
      candidates: [],
      error: 'Best Buy API key is not configured',
    };
  }

  const products = [];
  for (const page of [1, 2]) {
    if (page > 1) await sleep(REQUEST_SPACING_MS);
    const response = await fetchPage(page);
    products.push(...response.products);
  }

  const candidates = [];
  for (const product of products) {
    const candidate = toDealCandidate(normalizeBestBuyProduct(product));
    if (candidate) candidates.push(candidate);
  }

  return { source: 'bestbuy', candidates };
}
