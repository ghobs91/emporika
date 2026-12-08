// ── Provider capabilities definitions ───────────────────────────────────

import type { ProviderCapabilities, ProviderId } from '../types';

/**
 * Known capabilities for each integrated retailer.
 * Describes what each provider's API can actually do — used by the orchestrator
 * to determine which filters can be applied where and to label unsupported filters.
 */
export const PROVIDER_CAPABILITIES: Record<ProviderId, ProviderCapabilities> = {
  walmart: {
    providerId: 'walmart',
    supportsKeywordSearch: true,
    supportsCategorySearch: true,
    supportsBrandFilters: false,
    supportsPriceFilters: false,
    supportsAvailabilityFilters: true,
    supportsDestinationFiltering: false,
    supportsVariantLookup: false,
    supportsProductDetailLookup: false,
    supportsGTINLookup: false,
    supportsShippingData: true,
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 5,
    maxResultsPerQuery: 25,
    maxConcurrentRequests: 2,
    supportedCountries: ['US'],
    notes: ['Price/sort are applied via sort order, not hard filters'],
  },

  bestbuy: {
    providerId: 'bestbuy',
    supportsKeywordSearch: true,
    supportsCategorySearch: true,
    supportsBrandFilters: true,
    supportsPriceFilters: true,
    supportsAvailabilityFilters: true,
    supportsDestinationFiltering: false,
    supportsVariantLookup: false,
    supportsProductDetailLookup: false,
    supportsGTINLookup: false,
    supportsShippingData: true,
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 5,
    maxResultsPerQuery: 30,
    maxConcurrentRequests: 2,
    supportedCountries: ['US'],
    notes: ['Rich category path and manufacturer data available'],
  },

  target: {
    providerId: 'target',
    supportsKeywordSearch: true,
    supportsCategorySearch: false,
    supportsBrandFilters: false,
    supportsPriceFilters: false,
    supportsAvailabilityFilters: false,
    supportsDestinationFiltering: false,
    supportsVariantLookup: false,
    supportsProductDetailLookup: false,
    supportsGTINLookup: false,
    supportsShippingData: false,
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 5,
    maxResultsPerQuery: 24,
    maxConcurrentRequests: 2,
    supportedCountries: ['US'],
    notes: [
      'DISABLED — see search/providers/availability.ts',
      'Price is served only by redsky.target.com, which answers every request we originate with HTTP 435 (PerimeterX)',
      'The catalog index (titles, images, ratings) is built and parked in lib/target-index.ts',
    ],
  },

  ebay: {
    providerId: 'ebay',
    supportsKeywordSearch: true,
    supportsCategorySearch: true,
    supportsBrandFilters: false,
    supportsPriceFilters: true,
    supportsAvailabilityFilters: true,
    supportsDestinationFiltering: false,
    supportsVariantLookup: false,
    supportsProductDetailLookup: false,
    supportsGTINLookup: true,
    supportsShippingData: true,
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 5,
    maxResultsPerQuery: 50,
    maxConcurrentRequests: 3,
    supportedCountries: ['US'],
    notes: [
      'GTIN/UPC/EAN lookup supported via gtin parameter',
      'Condition filtering supported via filter parameter',
      'Items are from marketplace sellers (not a single retailer)',
    ],
  },

  costco: {
    providerId: 'costco',
    supportsKeywordSearch: true,
    supportsCategorySearch: false,
    supportsBrandFilters: false,
    supportsPriceFilters: false,
    supportsAvailabilityFilters: true,
    supportsDestinationFiltering: false,
    supportsVariantLookup: false,
    supportsProductDetailLookup: false,
    supportsGTINLookup: false,
    supportsShippingData: false,
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 5,
    maxResultsPerQuery: 24,
    maxConcurrentRequests: 1,
    supportedCountries: ['US'],
    notes: [
      'Served by Costco\'s GRS (Google Retail Search) API at gdx-api.costco.com',
      'The search endpoint is Kasada-guarded; the browser extension is the only working path',
      'Filters are limited to ShipIt eligibility',
    ],
  },

  shopify: {
    providerId: 'shopify',
    supportsKeywordSearch: true,
    supportsCategorySearch: true,
    supportsBrandFilters: true,
    supportsPriceFilters: true,
    supportsAvailabilityFilters: true,
    supportsDestinationFiltering: true,
    supportsVariantLookup: true,
    supportsProductDetailLookup: true,
    supportsGTINLookup: false,
    supportsShippingData: true,
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 5,
    maxResultsPerQuery: 50,
    maxConcurrentRequests: 2,
    supportedCountries: ['US', 'CA', 'GB', 'AU', 'DE', 'FR', 'JP'],
    notes: [
      'Global Catalog MCP — aggregates across all Shopify merchants',
      'UPID-based product identity',
      'Rich variant/option data available',
      'Condition, price, and shipping filters supported',
    ],
  },
  /**
   * Etsy Open API v3 — the first provider that natively enforces price.
   * `min_price`/`max_price` are search parameters, so they are applied by Etsy
   * and reported as applied rather than as `unsupportedFilters`.
   * No brand filter, no rating/review data, and shipping is a separate
   * endpoint we do not call, so those stay unsupported.
   */
  etsy: {
    providerId: 'etsy',
    supportsKeywordSearch: true,
    supportsCategorySearch: true,
    supportsBrandFilters: false,
    supportsPriceFilters: true,
    supportsAvailabilityFilters: false,
    supportsDestinationFiltering: false,
    supportsVariantLookup: false,
    supportsProductDetailLookup: false,
    supportsGTINLookup: false,
    supportsShippingData: false,
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 5,
    maxResultsPerQuery: 100,
    maxConcurrentRequests: 1,
    supportedCountries: ['US'],
    notes: [
      'Official Open API v3 — one request header (`x-api-key`), no bot challenge',
      'Price filters are native (`min_price`/`max_price`), not post-filtered',
      'Two upstream calls per search: /listings/active, then /listings/batch for images and shop',
      'No brand, rating, shipping or condition field — condition is inferred from when_made',
    ],
  },

  amazon: {
    providerId: 'amazon',
    supportsKeywordSearch: true,
    supportsCategorySearch: false,
    supportsBrandFilters: false,
    supportsPriceFilters: true,
    supportsAvailabilityFilters: false,
    supportsDestinationFiltering: false,
    supportsVariantLookup: false,
    supportsProductDetailLookup: false,
    supportsGTINLookup: false,
    supportsShippingData: true,
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 3,
    // PA-API caps ItemCount at 10 per call — pages are the only way past it.
    maxResultsPerQuery: 10,
    // New Associates accounts get ~1 request/second; the orchestrator must not
    // fan out, or every extra query after the first returns TooManyRequests.
    maxConcurrentRequests: 1,
    supportedCountries: ['US'],
    notes: [
      'Official Product Advertising API 5.0 — SigV4-signed POST, no bot challenge',
      'Price filters are native (MinPrice/MaxPrice), not post-filtered',
      'Returns at most 10 items per request, so result depth is page-bound',
      'Requires an approved Associates account with 3 qualifying sales in 180 days',
      'Prices are Associate-visible list prices; Amazon does not expose coupons or Prime-only pricing',
    ],
  },

  lowes: {
    providerId: 'lowes',
    supportsKeywordSearch: true,
    // Lowe's documents a long tail of storefront parameters (categoryPath,
    // searchBy, storeNumber, zipCode) but never their value vocabulary. Until
    // partner access lets the accepted values be checked, only `searchTerms` is
    // sent — anything else is post-filtered and reported as unsupported.
    supportsCategorySearch: false,
    supportsBrandFilters: false,
    supportsPriceFilters: false,
    supportsAvailabilityFilters: false,
    supportsDestinationFiltering: false,
    // `POST /items` (≤100 omniItemIds) and `POST /products/details` exist and
    // are the intended enrichment hooks — not wired yet.
    supportsVariantLookup: false,
    supportsProductDetailLookup: false,
    supportsGTINLookup: false,
    supportsShippingData: false,
    // Store-level inventory exists (`storeNumber`, `aisle`/`bay` in the SFTP
    // store feed) but is not requested by this integration.
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 2,
    // The documented `maxResults` ceiling used here; Lowe's publishes the
    // parameter but not a hard cap.
    maxResultsPerQuery: 60,
    maxConcurrentRequests: 1,
    supportedCountries: ['US'],
    notes: [
      "Official Product Catalog API — Bearer access token plus `X-Partner-Id` header",
      'Access is granted per approved partner; without both env vars the provider is unavailable',
      'Search is GET /search/items with `searchTerms`; price, brand and category are post-filtered',
      'The response body is not published, so the reader resolves fields by alias',
      'Prices are store-level USD; `stock` counts units, where 0 means none at that store',
    ],
  },

  backmarket: {
    providerId: 'backmarket',
    supportsKeywordSearch: true,
    supportsCategorySearch: false,
    supportsBrandFilters: false,
    supportsPriceFilters: false,
    supportsAvailabilityFilters: false,
    supportsDestinationFiltering: false,
    supportsVariantLookup: false,
    supportsProductDetailLookup: false,
    supportsGTINLookup: false,
    supportsShippingData: false,
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 1,
    maxResultsPerQuery: 25,
    maxConcurrentRequests: 1,
    supportedCountries: ['US'],
    notes: [
      'Collected in the user\'s browser via the extension — no server-side adapter',
      'Every listing is a refurbished device; condition is carried per listing',
      'Hard filters are applied server-side after collection, never faked',
    ],
  },

  slickdeals: {
    providerId: 'slickdeals',
    // Not a retailer: a deals-forward syndication feed consumed only by the
    // /deals page. Declared here so the capability map stays exhaustive, and so
    // anything that asks can see it cannot answer a product search.
    supportsKeywordSearch: false,
    supportsCategorySearch: false,
    supportsBrandFilters: false,
    supportsPriceFilters: false,
    supportsAvailabilityFilters: false,
    supportsDestinationFiltering: false,
    supportsVariantLookup: false,
    supportsProductDetailLookup: false,
    supportsGTINLookup: false,
    supportsShippingData: false,
    supportsPickupData: false,
    supportsReturnPolicyData: false,
    maxQueriesPerRequest: 0,
    maxResultsPerQuery: 25,
    maxConcurrentRequests: 1,
    supportedCountries: ['US'],
    notes: [
      'RSS syndication feed of community-vetted deals — not searchable',
      'Titles carry the price; most posts publish no comparison price',
      'Every card links back to the Slickdeals thread for attribution',
    ],
  },
};

/** Get capabilities for a provider, throwing if unknown. */
export function getCapabilities(providerId: ProviderId): ProviderCapabilities {
  const caps = PROVIDER_CAPABILITIES[providerId];
  if (!caps) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  return caps;
}

/** Providers that support optional detail enrichment via getProductDetails. */
export function supportsDetailEnrichment(providerId: ProviderId): boolean {
  return PROVIDER_CAPABILITIES[providerId]?.supportsProductDetailLookup ?? false;
}
