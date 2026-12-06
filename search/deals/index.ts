import type { RetailerSource } from '@/types/unified';
import { fetchBestBuyDealCandidates } from './sources/bestbuy';
import { fetchEbayDealCandidates } from './sources/ebay';
import { fetchShopifyDealCandidates } from './sources/shopify';
import { fetchSlickdealsDealCandidates } from './sources/slickdeals';
import { fetchWalmartDealCandidates } from './sources/walmart';
import type { DealCandidate, DealSourceResult } from './types';

/**
 * Explicit-signal deals feed.
 *
 * Each merchant is asked for the products *it* marks down — Walmart's
 * clearance/flash/rollback flags plus its struck-through price, Best Buy's
 * `onSale` catalog filter, eBay's Buy Deals feed (or its `marketingPrice` when
 * the feeds API is still unapproved), and Shopify's merchant compare-at prices.
 * No source contributes a product just because its list price is higher than
 * its sale price: the merchant has to say it is on sale.
 *
 * Slickdeals is the exception, and is labelled as such: its items are deal
 * *editorial* rather than a merchant declaration, arriving through a public RSS
 * feed and linking back to the thread that vetted them.
 *
 * Sources run independently: one failing merchant degrades the feed to the
 * others and reports itself in `sources`, it does not empty the page.
 */

export interface DealFeedResult {
  candidates: DealCandidate[];
  sources: DealSourceResult[];
}

/**
 * Per-merchant deadline. Keeps one slow retailer from holding the page.
 *
 * This is a *platform* budget, not a comfort setting: Netlify kills a
 * synchronous function with a 502 at 30s, and that kill happens before any
 * timeout inside this module can fire — so a slow source previously took the
 * whole route down instead of degrading. Local cold builds measure ~10s
 * (Walmart dominates at ~7s of search plus detail lookups, eBay ~7s), and the
 * deployed function adds cold start and slower egress, so the source cap stays
 * far below the gateway limit.
 */
export const DEAL_SOURCE_TIMEOUT_MS = 15_000;

const SOURCES: Array<{
  source: RetailerSource;
  load: () => Promise<DealSourceResult>;
}> = [
  { source: 'walmart', load: fetchWalmartDealCandidates },
  { source: 'bestbuy', load: fetchBestBuyDealCandidates },
  { source: 'ebay', load: fetchEbayDealCandidates },
  { source: 'shopify', load: fetchShopifyDealCandidates },
  { source: 'slickdeals', load: fetchSlickdealsDealCandidates },
];

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms)
    ),
  ]);
}

export async function fetchDealFeed(): Promise<DealFeedResult> {
  const startedAt = Date.now();
  const settled = await Promise.allSettled(
    SOURCES.map(async ({ source, load }) => {
      const t0 = Date.now();
      try {
        return await withTimeout(load(), DEAL_SOURCE_TIMEOUT_MS);
      } finally {
        console.info('[deals] source %s took %dms', source, Date.now() - t0);
      }
    })
  );

  const sources: DealSourceResult[] = settled.map((result, index) => {
    const { source } = SOURCES[index];
    if (result.status === 'fulfilled') return result.value;
    const reason = result.reason;
    return {
      source,
      candidates: [],
      error: reason instanceof Error ? reason.message : 'Deals source failed',
    };
  });

  console.info('[deals] feed fetched in %dms', Date.now() - startedAt);
  return {
    candidates: sources.flatMap((result) => result.candidates),
    sources,
  };
}
