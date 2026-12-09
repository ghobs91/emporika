import { searchShopifyProducts, convertShopifyToUnified } from '@/lib/shopify';
import { SHOPIFY_SOURCES_MERCHANTS_ONLY } from '@/types/shopify';
import type { ShopifySearchResponse } from '@/types/shopify';
import { rotate } from '../rotate';
import { toDealCandidate } from '../select';
import type { DealSourceResult } from '../types';

/**
 * Shopify deals — merchant compare-at prices across the Global Catalog.
 *
 * The Global Catalog has no "on sale" filter, so the feed searches broadly and
 * keeps products whose variant carries a `list_price` above its `price`. That
 * `list_price` is the merchant's own compare-at price, which is what makes this
 * a declared markdown rather than a price-difference guess.
 *
 * `preferMarkdown` makes the converter describe the in-stock variant with the
 * deepest markdown, so the displayed price and the strikethrough always refer
 * to the same purchasable offer.
 */

export const SHOPIFY_DEAL_QUERIES = [
  'headphones',
  'home & kitchen',
  'shoes',
  'fitness gear',
  'toys',
  'clearance',
] as const;

const QUERIES_PER_RUN = 4;
const ITEMS_PER_QUERY = 24;

export async function fetchShopifyDealCandidates(now = new Date()): Promise<DealSourceResult> {
  if (!process.env.SHOPIFY_CLIENT_ID && !process.env.SHOPIFY_BUYER_TOKEN) {
    return {
      source: 'shopify',
      candidates: [],
      error: 'Shopify credentials are not configured',
    };
  }

  const hour = Math.floor(now.getTime() / 3_600_000);
  const queries = rotate(SHOPIFY_DEAL_QUERIES, hour).slice(0, QUERIES_PER_RUN);

  const candidates = [];
  for (const query of queries) {
    const response = (await searchShopifyProducts({
      query,
      context: { address_country: 'US' },
      // Deals are Shopify-merchant markdowns: external brands publish no
      // `list_price`, so paging them here could only push real markdowns out of
      // the result window.
      sources: SHOPIFY_SOURCES_MERCHANTS_ONLY,
      filters: { available: true },
      pagination: { limit: ITEMS_PER_QUERY },
    })) as ShopifySearchResponse | null;

    const products = convertShopifyToUnified(response?.products ?? [], {
      preferMarkdown: true,
    });
    for (const product of products) {
      const candidate = toDealCandidate(product);
      if (candidate) candidates.push(candidate);
    }
  }

  return { source: 'shopify', candidates };
}
