// ── Provider adapters: wrap existing retailer API classes into the
//     RetailerSearchProvider interface ────────────────────────────────────

import type {
  ProviderId,
  ProviderProductCandidate,
  ProviderSearchRequest,
  ProviderSearchResult,
  RetailerSearchProvider,
  ProviderCapabilities,
  Money,
} from '../types';
import type { ProviderUnavailability } from '@/types/unified';
import type { EbayItemSummary } from '@/types/ebay';
import { axisOfOptionName } from '@/lib/variant-options';
import { getCapabilities } from './capabilities';
import { withoutDisabledProviders } from './availability';
import type { BrowserProviderId, BrowserOnlyProviderId } from '../browser-providers';
import { walmartAPI } from '@/lib/walmart';
import { bestBuyAPI } from '@/lib/bestbuy';
import { isTargetIndexAvailable, loadTargetIndex } from '@/lib/target-index';
import { targetProductUrl } from '@/lib/target-deep-links';
import {
  isPrecomputedTargetAvailable,
  lookupPrecomputedTarget,
  precomputedTargetStats,
} from '@/lib/target-precomputed';
import { ebayAPI } from '@/lib/ebay';
import { searchShopifyWithExternalMerchants } from '@/lib/shopify';
import { filterByExclusions } from '@/lib/queryPlanner/post-filter';
import {
  countryFromHost,
  extractShippingFromText,
  formatShippingDays,
  isCrossBorderMarketplaceHost,
  normalizeCountryCode,
  parseShippingDays,
  shippingDaysFromDates,
} from '../shipping';
import { etsyAPI, isEtsyConfigured, isEtsyAuthError } from '@/lib/etsy';
import {
  amazonAPI,
  isAmazonAuthError,
  isAmazonConfigured,
  isAmazonThrottled,
  MAX_ITEM_COUNT,
} from '@/lib/amazon';
import {
  isLowesAuthError,
  isLowesConfigured,
  isLowesThrottled,
  lowesAPI,
  lowesProductUrl,
} from '@/lib/lowes';
import {
  amazonBestListing,
  amazonListingCondition,
  etsyListingCondition,
  etsyMoneyToNumber,
  etsyPlainText,
} from '@/types/unified';

// ── Helpers ────────────────────────────────────────────────────────────

function nowISO(): string {
  return new Date().toISOString();
}

/**
 * Build a money value, or nothing when the provider did not supply a usable
 * number. Some retailer payloads (notably Best Buy `salePrice`) omit the price
 * on unavailable items; emitting `{ amount: undefined }` used to reach the
 * ranker and throw, taking down the whole search response.
 */
function toMoney(amount: number, currency = 'USD'): Money | undefined {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return undefined;
  return { amount, currency };
}

/**
 * Classify a provider failure so the UI can say *why* a retailer is missing
 * instead of quietly returning a shorter list.
 *
 * 403 and 435 are what an edge bot manager (Varnish, PerimeterX, Akamai)
 * returns to non-browser clients. Retrying does not help, so these must not be
 * reported as a transient "try again".
 */
function classifyProviderError(error: unknown): ProviderUnavailability {
  const message = error instanceof Error ? error.message : String(error);
  const status = Number(/\b(4\d{2}|5\d{2})\b/.exec(message)?.[1] ?? NaN);

  if (
    status === 403 ||
    status === 435 ||
    status === 429 ||
    /perimeterx|px-cdn|captcha|bot challenge|access denied|kasada/i.test(message)
  ) {
    return {
      kind: 'blocked_by_edge',
      detail:
        'This retailer blocks automated requests from servers. It can only be searched from your own browser.',
    };
  }

  if (status === 401 || status === 407) {
    return {
      kind: 'missing_credentials',
      detail: 'This retailer rejected the configured credentials.',
    };
  }

  return {
    kind: 'network_error',
    detail: 'This retailer did not respond. Try again in a moment.',
  };
}

/**
 * Retailers publish their spec tables in three shapes: `{name, value}` pairs
 * (Best Buy `details`), `Record<string, string>` maps (Walmart `attributes`) and
 * name/value aspect arrays (eBay `localizedAspects`). All three become the same
 * `{label, value}` list, so `extractProductAttributes` sees one input.
 */
function structuredSpecs(
  entries:
    | Record<string, unknown>
    | Array<{ name?: string; label?: string; value?: unknown; values?: unknown }>
    | null
    | undefined
): Array<{ label: string; value: string }> {
  const specs: Array<{ label: string; value: string }> = [];
  const push = (label: unknown, value: unknown) => {
    const text = Array.isArray(value) ? value.filter(Boolean).join(', ') : value;
    if (typeof label !== 'string' || typeof text !== 'string') return;
    const cleanLabel = label.trim();
    const cleanValue = text.trim();
    if (!cleanLabel || !cleanValue) return;
    specs.push({ label: cleanLabel, value: cleanValue });
  };
  if (Array.isArray(entries)) {
    for (const entry of entries) push(entry.name ?? entry.label, entry.value ?? entry.values);
  } else if (entries && typeof entries === 'object') {
    for (const [label, value] of Object.entries(entries)) push(label, value);
  }
  return specs;
}

/** "Model Number: X" and friends come back as flat fields, not a table. */
function flatSpecs(fields: Array<[string, unknown]>): Array<{ label: string; value: string }> {
  return structuredSpecs(
    Object.fromEntries(fields.filter(([, value]) => typeof value === 'string' && value.trim()))
  );
}

// ── Walmart adapter ────────────────────────────────────────────────────

const walmartAdapter: RetailerSearchProvider = {
  id: 'walmart',
  capabilities: getCapabilities('walmart'),

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    const start = performance.now();
    const unsupported: string[] = [];

    if (request.categoryHints) unsupported.push('categoryHints');
    if (request.preferredBrands) unsupported.push('preferredBrands');
    if (request.excludedBrands) unsupported.push('excludedBrands');
    if (request.minPrice) unsupported.push('minPrice');
    if (request.maxPrice) unsupported.push('maxPrice');
    if (request.destination) unsupported.push('destination');

    try {
      const response = await walmartAPI.searchProducts({
        query: effectiveKeywordQuery(request),
        numItems: Math.min(request.resultLimit, 25),
      });

      const rawProducts: ProviderProductCandidate[] = (response.items || []).map(item => ({
        providerId: 'walmart' as ProviderId,
        providerProductId: String(item.itemId),
        canonicalProductHints: {
          upc: item.upc ? [item.upc] : undefined,
          model: item.modelNumber,
        },
        title: item.name,
        // `longDescription` carries the spec table `shortDescription` only
        // summarises, so it is the richer source for the attribute parser.
        description: item.longDescription ?? item.shortDescription,
        // The affiliate API does publish the merchant's brand (`brandName`);
        // it is a field, not an inference, so it is safe to carry.
        brand: item.brandName,
        specifications: [
          ...structuredSpecs(item.attributes),
          ...flatSpecs([
            ['Model Number', item.modelNumber],
            ['Color', item.color],
            ['Size', item.size],
            ['Gender', item.gender],
            ['Age Range', item.age],
          ]),
        ],
        categoryPath: item.categoryPath ? [item.categoryPath] : undefined,
        imageUrls: [item.largeImage, item.mediumImage, item.thumbnailImage].filter(Boolean) as string[],
        productUrl: item.productUrl,
        price: toMoney(item.salePrice),
        listPrice: item.msrp > item.salePrice ? toMoney(item.msrp) : undefined,
        condition: item.bundle ? 'new' : 'new',
        availability: item.availableOnline !== false ? 'in_stock' : 'out_of_stock',
        rating: item.customerRating ? parseFloat(item.customerRating) : undefined,
        reviewCount: item.numReviews,
        fulfillment: (() => {
          // Walmart publishes eligibility flags and rates per speed tier rather
          // than a delivery date. Use the fastest tier it actually positively
          // flags (`isTwoDayShippingEligible` is a boolean; a 2-3 day rate only
          // exists when that service is offered), and still report the
          // cheapest tier's cost so the landed price stays honest.
          const twoDay = item.isTwoDayShippingEligible === true;
          const twoThree = !twoDay && item.twoThreeDayShippingRate !== undefined;
          const rates = [item.standardShipRate, item.twoThreeDayShippingRate].filter(
            (rate): rate is number => typeof rate === 'number' && Number.isFinite(rate)
          );
          return {
            shippingSupported: true,
            shippingCost: rates.length ? toMoney(Math.min(...rates)) : undefined,
            ...(twoDay ? { shippingEstimate: '2-day shipping', shippingMinDays: 2, shippingMaxDays: 2 } : {}),
            ...(twoThree ? { shippingEstimate: '2–3 day shipping', shippingMinDays: 2, shippingMaxDays: 3 } : {}),
          };
        })(),
        rawFieldAvailability: {
          name: true, price: true, image: true, url: true,
          brand: !!item.brandName, rating: !!item.customerRating,
          reviews: !!item.numReviews, description: !!item.shortDescription,
          upc: !!item.upc, shipping: true, availability: true,
        },
        sourceSearches: [request.query],
      }));
      const products = applyProviderPostFilters(rawProducts, request);

      return {
        providerId: 'walmart',
        query: request.query,
        products,
        warnings: [],
        partial: false,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: products.length,
          appliedFilters: ['keyword', ...appliedPlannerFilters(request)],
          unsupportedFilters: unsupported,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return {
        providerId: 'walmart',
        query: request.query,
        products: [],
        warnings: [message],
        partial: true,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: 0,
          appliedFilters: [],
          unsupportedFilters: unsupported,
        },
      };
    }
  },
};

// ── Best Buy adapter ───────────────────────────────────────────────────

const bestbuyAdapter: RetailerSearchProvider = {
  id: 'bestbuy',
  capabilities: getCapabilities('bestbuy'),

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    const start = performance.now();
    const unsupported: string[] = [];

    if (request.destination) unsupported.push('destination');
    if (request.categoryHints) unsupported.push('categoryHints');
    if (request.preferredBrands) unsupported.push('preferredBrands');
    if (request.excludedBrands) unsupported.push('excludedBrands');
    if (request.minPrice) unsupported.push('minPrice');
    if (request.maxPrice) unsupported.push('maxPrice');

    try {
      // `searchProducts` scopes the query to Best Buy's matching catalogue
      // category internally: its relevance order is phrase-blind, so an
      // unscoped "playstation 5 console" answers with PS4 games.
      const response = await bestBuyAPI.searchProducts({
        query: effectiveKeywordQuery(request),
        pageSize: Math.min(Math.max(request.resultLimit, 30), 100),
      });

      const rawProducts: ProviderProductCandidate[] = (response.products || []).map(item => ({
        providerId: 'bestbuy' as ProviderId,
        providerProductId: String(item.sku),
        canonicalProductHints: {
          upc: item.upc ? [item.upc] : undefined,
          brand: item.manufacturer,
          model: item.modelNumber,
        },
        title: item.name,
        description: item.shortDescription,
        brand: item.manufacturer,
        specifications: [
          ...structuredSpecs(item.details),
          ...flatSpecs([
            ['Model Number', item.modelNumber],
            ['Color', item.color],
            ['Height', item.height],
            ['Width', item.width],
            ['Depth', item.depth],
            ['Weight', item.weight],
            ['Warranty Labor', item.warrantyLabor],
            ['Warranty Parts', item.warrantyParts],
          ]),
        ],
        features: (item.features ?? [])
          .map(entry => entry.feature?.trim())
          .filter((feature): feature is string => !!feature),
        categoryPath: item.categoryPath?.map((c: { name: string }) => c.name),
        imageUrls: [item.largeFrontImage, item.image, item.mediumImage, item.thumbnailImage].filter(Boolean) as string[],
        productUrl: item.url,
        price: toMoney(item.salePrice),
        listPrice: item.regularPrice > item.salePrice ? toMoney(item.regularPrice) : undefined,
        condition: 'new',
        availability: item.onlineAvailability ? 'in_stock' : 'out_of_stock',
        rating: item.customerReviewAverage,
        reviewCount: item.customerReviewCount,
        fulfillment: (() => {
          // Best Buy names its service levels ("Standard Shipping", "Two-Day
          // Shipping") and prices each one. The card's shipping cost is the
          // cheapest tier, so its speed must be that same tier's speed — not
          // the fastest paid option the shopper did not choose.
          const levels = item.shippingLevelsOfService ?? [];
          const cheapest = levels.reduce<typeof levels[number] | undefined>((best, level) => {
            if (!best) return level;
            if (level.unitShippingPrice < best.unitShippingPrice) return level;
            if (level.unitShippingPrice === best.unitShippingPrice) {
              const levelDays = parseShippingDays(level.serviceLevelName)?.maxDays ?? Number.POSITIVE_INFINITY;
              const bestDays = parseShippingDays(best.serviceLevelName)?.maxDays ?? Number.POSITIVE_INFINITY;
              return levelDays < bestDays ? level : best;
            }
            return best;
          }, undefined);
          const freeLevel = item.freeShipping
            ? levels.find(level => level.unitShippingPrice === 0)
            : undefined;
          const chosen = freeLevel ?? cheapest;
          const days = parseShippingDays(chosen?.serviceLevelName);
          const estimate = item.freeShipping
            ? (chosen?.serviceLevelName ?? 'Free shipping')
            : chosen?.serviceLevelName;
          return {
            shippingSupported: true,
            shippingCost: item.freeShipping
              ? toMoney(0)
              : chosen
                ? toMoney(chosen.unitShippingPrice)
                : undefined,
            ...(estimate ? { shippingEstimate: estimate } : {}),
            ...(days ? { shippingMinDays: days.minDays, shippingMaxDays: days.maxDays } : {}),
          };
        })(),
        rawFieldAvailability: {
          name: true, price: true, image: true, url: true,
          brand: !!item.manufacturer, rating: !!item.customerReviewAverage,
          reviews: !!item.customerReviewCount, description: !!item.shortDescription,
          upc: !!item.upc, sku: !!item.sku, modelNumber: !!item.modelNumber,
          shipping: !!item.freeShipping,
        },
        sourceSearches: [request.query],
      }));
      const products = applyProviderPostFilters(rawProducts, request);

      return {
        providerId: 'bestbuy',
        query: request.query,
        products,
        warnings: [],
        partial: false,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: products.length,
          appliedFilters: ['keyword', ...appliedPlannerFilters(request)],
          unsupportedFilters: unsupported,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return {
        providerId: 'bestbuy',
        query: request.query,
        products: [],
        warnings: [message],
        partial: true,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: 0,
          appliedFilters: [],
          unsupportedFilters: unsupported,
        },
      };
    }
  },
};

// ── Target adapter ─────────────────────────────────────────────────────

/** Map a catalog row to a provider candidate. Shared by both Target backends. */
function targetCandidate(
  tcin: string,
  title: string,
  url: string,
  sourceQuery: string
): ProviderProductCandidate {
  return {
    providerId: 'target' as ProviderId,
    providerProductId: `target-${tcin}`,
    title: title || `Target item ${tcin}`,
    productUrl: url,
    condition: 'unknown',
    availability: 'unknown',
    rawFieldAvailability: {
      name: title.length > 0,
      price: false,
      image: false,
      url: true,
      brand: false,
      rating: false,
      reviews: false,
      description: false,
      availability: false,
      shipping: false,
    },
    sourceSearches: [sourceQuery],
  };
}

const targetAdapter: RetailerSearchProvider = {
  id: 'target',
  capabilities: getCapabilities('target'),

  /**
   * Two backends, in preference order:
   *
   *  1. The local SQLite catalog (`lib/target-index.ts`) when it exists on disk
   *     — arbitrary queries, full 2.6M-product recall. Local/dev, or any host
   *     with a persistent volume.
   *  2. The precomputed artifact (`lib/target-precomputed.ts`) — an object
   *     lookup over a curated vocabulary, which is all a host without
   *     persistent disk can support.
   *
   * Neither can supply price, availability, rating, image or brand: Target's
   * storefront HTML carries none of it and Redsky is PerimeterX-guarded. That is
   * recorded in `rawFieldAvailability` rather than filled with plausible
   * defaults — the ranker penalises a missing price and the UI labels it.
   */
  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    const start = performance.now();
    const unsupported: string[] = [];
    const warnings: string[] = [];

    if (request.categoryHints) unsupported.push('categoryHints');
    if (request.preferredBrands) unsupported.push('preferredBrands');
    if (request.excludedBrands) unsupported.push('excludedBrands');
    if (request.minPrice) unsupported.push('minPrice');
    if (request.maxPrice) unsupported.push('maxPrice');
    if (request.destination) unsupported.push('destination');
    if (request.availabilityRequired) unsupported.push('availabilityRequired');
    if (request.minPrice || request.maxPrice) {
      warnings.push('Target prices are not indexed, so price filters do not apply.');
    }

    const finish = (
      products: ProviderProductCandidate[]
    ): ProviderSearchResult => ({
      providerId: 'target',
      query: request.query,
      products,
      warnings,
      partial: false,
      metadata: {
        receivedAt: nowISO(),
        latencyMs: Math.round(performance.now() - start),
        resultCount: products.length,
        appliedFilters: ['keyword'],
        unsupportedFilters: unsupported,
      },
    });

    try {
      let products: ProviderProductCandidate[];

      if (isTargetIndexAvailable()) {
        const index = await loadTargetIndex();
        const hits = index.query(request.query, Math.min(request.resultLimit, 24));
        const partialMatches = hits.filter((hit) => hit.matchMode === 'partial').length;
        if (partialMatches > 0) {
          warnings.push(`${partialMatches} Target result(s) matched only some of your terms.`);
        }
        products = hits.map((hit) =>
          targetCandidate(hit.record.tcin, hit.record.title, hit.record.url, request.query)
        );
      } else if (isPrecomputedTargetAvailable()) {
        const hits = lookupPrecomputedTarget(request.query);

        if (hits === undefined) {
          // Not a miss on Target's side — this deployment simply does not
          // precompute this query. Saying "no matches" here would be a lie.
          const stats = precomputedTargetStats();
          warnings.push(
            `Target results are precomputed for ${stats.queryCount.toLocaleString()} curated ` +
              `searches on this deployment, and this query is not one of them.`
          );
          return finish([]);
        }

        products = hits
          .slice(0, Math.min(request.resultLimit, 24))
          .map((hit) =>
            targetCandidate(
              hit.tcin,
              hit.title,
              // Bare product URLs resolve and Target canonicalises them, so the
              // artifact does not need to carry a slug.
              targetProductUrl(hit.tcin) ?? `https://www.target.com/p/-/A-${hit.tcin}`,
              request.query
            )
          );
      } else {
        throw new Error(
          'Target has neither a catalog index nor a precomputed artifact on this deployment.'
        );
      }

      return finish(products);
    } catch (error) {
      // A missing data source is a build condition, not "no matches":
      // reporting it as an empty result set would tell a shopper Target does not
      // carry the thing, which is not what we know.
      const message = error instanceof Error ? error.message : 'Unknown error';
      return {
        providerId: 'target',
        query: request.query,
        products: [],
        warnings: [...warnings, message],
        partial: true,
        unavailable: {
          kind: 'index_unavailable',
          detail:
            'Target is served from a locally built catalog index, which is not ' +
            'available on this server. Other retailers are unaffected.',
        },
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: 0,
          appliedFilters: [],
          unsupportedFilters: unsupported,
        },
      };
    }
  },
};
// ── eBay adapter ───────────────────────────────────────────────────────

const EBAY_MAX_VARIANT_GROUPS = 12;
const EBAY_GROUP_CONCURRENCY = 4;

/** `item_summary/search` returns localizedName/localizedValues; item groups return name/value. */
function ebayAspectPairs(item: EbayItemSummary): Array<{ name: string; value: string }> {
  const pairs: Array<{ name: string; value: string }> = [];
  for (const aspect of item.localizedAspects ?? []) {
    if (aspect.name && aspect.value) {
      pairs.push({ name: aspect.name, value: aspect.value });
    } else if (aspect.localizedName) {
      for (const value of aspect.localizedValues ?? []) {
        if (value.trim()) pairs.push({ name: aspect.localizedName, value });
      }
    }
  }
  return pairs;
}

/**
 * eBay reports per-item stock in `availability[]` on variation group items.
 * Search results do not carry the block, so only group items use this.
 */
function ebayItemAvailability(item: EbayItemSummary): 'in_stock' | 'out_of_stock' | 'limited' | 'unknown' {
  const statuses = (item.availability ?? []).map((entry) =>
    (entry.estimatedAvailabilityStatus ?? '').toUpperCase()
  );
  if (statuses.length === 0) return 'unknown';
  if (statuses.some((status) => status === 'IN_STOCK') && !statuses.every((s) => s === 'OUT_OF_STOCK')) {
    return 'in_stock';
  }
  if (statuses.some((status) => status === 'LIMITED_STOCK')) return 'limited';
  if (statuses.every((status) => status === 'OUT_OF_STOCK')) return 'out_of_stock';
  return 'unknown';
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function ebayGroupItemToVariant(item: EbayItemSummary) {
  const priceValue = item.price?.value !== undefined ? parseFloat(item.price.value) : undefined;
  // Keep only the colour/size option axes the UI can filter and switch on;
  // other eBay aspects (Type, Features) are specifications, not variants.
  const selectedOptions: Array<{ name: string; value: string }> = [];
  const seenOptionNames = new Set<string>();
  for (const pair of ebayAspectPairs(item)) {
    if (!axisOfOptionName(pair.name)) continue;
    const key = pair.name.toLowerCase();
    if (seenOptionNames.has(key)) continue;
    seenOptionNames.add(key);
    selectedOptions.push({ name: pair.name, value: pair.value.trim() });
  }
  return {
    providerVariantId: item.itemId,
    title: item.title,
    selectedOptions,
    price: priceValue !== undefined && Number.isFinite(priceValue) ? toMoney(priceValue) : undefined,
    availability: ebayItemAvailability(item),
    imageUrl: item.image?.imageUrl ?? item.thumbnailImages?.[0]?.imageUrl ?? item.additionalImages?.[0]?.imageUrl,
    productUrl:
      item.itemAffiliateWebUrl ||
      item.itemWebUrl ||
      `https://www.ebay.com/itm/${item.legacyItemId || item.itemId}`,
  };
}

const ebayAdapter: RetailerSearchProvider = {
  id: 'ebay',
  capabilities: getCapabilities('ebay'),

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    const start = performance.now();
    const unsupported: string[] = [];

    if (request.categoryHints) unsupported.push('categoryHints');
    if (request.preferredBrands) unsupported.push('preferredBrands');
    if (request.excludedBrands) unsupported.push('excludedBrands');
    if (request.destination) unsupported.push('destination');

    try {
      const numericIdentifier = request.identifier && /^[0-9]{8,14}$/.test(request.identifier)
        ? request.identifier
        : undefined;
      const keywordQuery = numericIdentifier
        ? [request.query, ...(request.includeTerms ?? [])].filter(Boolean).join(' ')
        : effectiveKeywordQuery(request);
      const conditionFilter = request.condition
        ? `conditions:{${EBAY_CONDITION_FILTER[request.condition]}}`
        : '';
      const response = await ebayAPI.searchProducts({
        q: keywordQuery,
        ...(numericIdentifier ? { gtin: numericIdentifier } : {}),
        limit: Math.min(request.resultLimit, 50),
        fieldgroups: 'EXTENDED',
        filter: [
          request.availabilityRequired ? 'availability:IN_STOCK' : '',
          conditionFilter,
          request.minPrice ? `price:[${request.minPrice.amount}..` : '',
          request.maxPrice ? `price:..${request.maxPrice.amount}]` : '',
        ].filter(Boolean).join(','),
      });

      const entries = (response.itemSummaries || []).map(item => {
        const priceValue = parseFloat(item.price?.value ?? '0');
        const originalPrice = item.marketingPrice?.originalPrice
          ? parseFloat(item.marketingPrice.originalPrice.value)
          : undefined;
        const hasFreeShipping = item.shippingOptions?.some(
          opt => opt.shippingCost?.value === '0' || opt.shippingCost?.value === '0.0'
        );
        const shippingCosts = (item.shippingOptions || [])
          .map(opt => (opt.shippingCost?.value !== undefined ? parseFloat(opt.shippingCost.value) : NaN))
          .filter(n => !Number.isNaN(n));
        const shippingChoices = (item.shippingOptions || []).map(opt => {
          const rawCost = opt.shippingCost?.value !== undefined ? parseFloat(opt.shippingCost.value) : NaN;
          return {
            cost: Number.isFinite(rawCost) ? rawCost : undefined,
            days: shippingDaysFromDates(opt.minEstimatedDeliveryDate, opt.maxEstimatedDeliveryDate),
            guaranteed: opt.guaranteedDelivery === true,
          };
        });
        // Tie the reported speed to the cheapest option, matching the card's
        // shipping cost; a faster paid tier does not describe the free tier.
        const chosenShipping = [...shippingChoices].sort((a, b) => {
          const costDiff = (a.cost ?? Number.POSITIVE_INFINITY) - (b.cost ?? Number.POSITIVE_INFINITY);
          if (costDiff !== 0) return costDiff;
          return (a.days?.maxDays ?? Number.POSITIVE_INFINITY) - (b.days?.maxDays ?? Number.POSITIVE_INFINITY);
        })[0];
        const ebayOrigin = normalizeCountryCode(item.itemLocation?.country);
        const aspectsByName = new Map<string, string[]>();
        for (const pair of ebayAspectPairs(item)) {
          const values = aspectsByName.get(pair.name) ?? [];
          if (!values.includes(pair.value)) values.push(pair.value);
          aspectsByName.set(pair.name, values);
        }

        const candidate: ProviderProductCandidate = {
          providerId: 'ebay' as ProviderId,
          providerProductId: item.itemId,
          title: item.title,
          description: item.shortDescription,
          // `brand` is an item aspect and `localizedAspects` is the whole table
          // ("Color: Black", "Type: Robot vacuum"), so eBay listings no longer
          // depend on the title for their properties.
          brand: item.brand,
          specifications: [...aspectsByName.entries()].map(([label, values]) => ({
            label,
            value: values.join(', '),
          })),
          categoryPath: item.categories?.map(c => c.categoryName),
          imageUrls: [
            item.image?.imageUrl,
            ...(item.thumbnailImages || []).map(i => i.imageUrl),
            ...(item.additionalImages || []).map(i => i.imageUrl),
          ].filter(Boolean) as string[],
          productUrl: item.itemAffiliateWebUrl || item.itemWebUrl || `https://www.ebay.com/itm/${item.legacyItemId || item.itemId}`,
          price: toMoney(priceValue),
          listPrice: originalPrice && originalPrice > priceValue ? toMoney(originalPrice) : undefined,
          condition: mapEbayCondition(item.condition),
          availability: 'in_stock', // eBay search results are generally available
          fulfillment: {
            shippingSupported: true,
            shippingCost: shippingCosts.length ? toMoney(Math.min(...shippingCosts)) : undefined,
            ...(chosenShipping?.days ? {
              shippingEstimate: formatShippingDays(chosenShipping.days),
              shippingMinDays: chosenShipping.days.minDays,
              shippingMaxDays: chosenShipping.days.maxDays,
            } : chosenShipping?.guaranteed ? { shippingEstimate: 'Guaranteed delivery' } : {}),
            ...(ebayOrigin ? { originCountry: ebayOrigin } : {}),
          },
          seller: item.seller ? {
            name: item.seller.username,
            type: 'marketplace_seller',
            rating: item.seller.feedbackPercentage ? parseFloat(item.seller.feedbackPercentage) : undefined,
            ratingCount: item.seller.feedbackScore,
          } : undefined,
          rawFieldAvailability: {
            name: true, price: true, image: true, url: true,
            condition: !!item.condition, seller: !!item.seller,
            shipping: hasFreeShipping || false,
          },
          sourceSearches: [request.query],
        };
        return { candidate, item };
      });

      let products = entries.map(entry => entry.candidate);
      const warnings: string[] = [];

      // eBay search returns one representative item per variation group. Fetch
      // the group so the colour/size options and each variation's stock are
      // visible to the filters and the modal. Bounded so a page of listings
      // cannot turn into dozens of extra API calls.
      const groupEntries = entries
        .filter(({ item }) => Boolean(item.itemGroupHref))
        .slice(0, EBAY_MAX_VARIANT_GROUPS);
      if (groupEntries.length > 0) {
        let failedGroups = 0;
        await mapWithConcurrency(groupEntries, EBAY_GROUP_CONCURRENCY, async ({ candidate, item }) => {
          try {
            const group = await ebayAPI.getItemGroupItems(item.itemGroupHref);
            const seen = new Set<string>();
            const variants = (group.items ?? [])
              .filter((groupItem) => Boolean(groupItem.itemId) && !seen.has(groupItem.itemId))
              .map((groupItem) => {
                seen.add(groupItem.itemId);
                return ebayGroupItemToVariant(groupItem);
              });
            if (variants.length > 0) {
              candidate.variants = variants;
              const statuses = variants.map(v => v.availability);
              if (statuses.some(status => status === 'in_stock')) {
                candidate.availability = 'in_stock';
              } else if (statuses.some(status => status === 'limited')) {
                candidate.availability = 'limited';
              } else if (statuses.every(status => status === 'out_of_stock')) {
                candidate.availability = 'out_of_stock';
              } else if (statuses.some(status => status === 'out_of_stock') && statuses.some(status => status === 'unknown')) {
                candidate.availability = 'unknown';
              }
            }
          } catch {
            failedGroups += 1;
          }
        });
        if (failedGroups > 0) {
          warnings.push(
            `${failedGroups} eBay variation group${failedGroups === 1 ? '' : 's'} could not be loaded; variant options may be incomplete.`
          );
        }
      }
      products = applyProviderPostFilters(products, request);

      return {
        providerId: 'ebay',
        query: request.query,
        products,
        warnings,
        partial: false,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: products.length,
          appliedFilters: [
            'keyword',
            ...(request.availabilityRequired ? ['availability'] : []),
            ...appliedPlannerFilters(request),
          ],
          unsupportedFilters: unsupported,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return {
        providerId: 'ebay',
        query: request.query,
        products: [],
        warnings: [message],
        partial: true,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: 0,
          appliedFilters: [],
          unsupportedFilters: unsupported,
        },
      };
    }
  },
};

// ── Shopify adapter ────────────────────────────────────────────────────

const shopifyAdapter: RetailerSearchProvider = {
  id: 'shopify',
  capabilities: getCapabilities('shopify'),

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    const start = performance.now();
    const unsupported: string[] = [];
    const applied: string[] = ['keyword'];

    // Shopify's Global Catalog is keyword-based; it has no structured
    // category filter we can populate from a free-text hint. Apply the
    // intended sub-category as a keyword so "king bed" favours bed frames
    // over the adjacent category (bedding).
    const baseQuery = effectiveKeywordQuery(request);
    const categoryHint = request.categoryHints?.find(
      (hint) => !request.query.toLowerCase().includes(hint.toLowerCase())
    );
    const effectiveQuery = categoryHint
      ? `${baseQuery} ${categoryHint}`
      : baseQuery;
    if (categoryHint) applied.push('categoryHints');

    // A shopper who narrowed to a store is asking "what does THIS store have".
    // The catalog only answers that when the store is part of the question:
    // its structured `shops` filter rejects the storefront names we hold
    // (`shops:['Wayfair']` on "coffee table" returned 0 rows, while
    // "coffee table wayfair" returned 50 of 50). Scoping the external source
    // alone keeps the Shopify-native results on the unscoped query, and it
    // cannot widen a search — a store with nothing for the query contributes
    // nothing.
    const merchantScope = request.merchantScope?.filter(Boolean) ?? [];
    const externalQuery = merchantScope.length
      ? `${effectiveQuery} ${merchantScope.join(' ')}`
      : undefined;
    if (merchantScope.length) applied.push('merchantScope');

    try {
      const response = await searchShopifyWithExternalMerchants(
        {
          query: effectiveQuery,
          // Brands that don't sell on Shopify join the same result set; their
          // offers link to the brand's own product page (no Shopify checkout —
          // see convertShopifyToUnified).
          pagination: { limit: Math.min(request.resultLimit, 50) },
          filters: {
            available: request.availabilityRequired || undefined,
            ships_to: request.destination ? {
              country: request.destination.country,
              postal_code: request.destination.postalCode,
            } : { country: 'US' },
            price: (request.minPrice || request.maxPrice) ? {
              min: request.minPrice ? request.minPrice.amount * 100 : undefined,
              max: request.maxPrice ? request.maxPrice.amount * 100 : undefined,
            } : undefined,
            condition: request.condition ? [request.condition] : undefined,
          },
        },
        { externalQuery }
      );

      if (request.preferredBrands) unsupported.push('preferredBrands');
      if (request.excludedBrands) unsupported.push('excludedBrands');
      if (request.availabilityRequired) applied.push('availability');
      if (request.destination) applied.push('destination');
      if (request.minPrice || request.maxPrice) applied.push('price');
      const shopifyDestination = normalizeCountryCode(request.destination?.country) ?? 'US';

      const mapped: ProviderProductCandidate[] = (response?.products || []).map(product => {
        const firstVariant = product.variants?.[0];
        const priceRaw = firstVariant?.price?.amount ?? product.price_range?.min?.amount ?? 0;
        const seller = firstVariant?.seller;
        const productUrl = firstVariant?.url ?? product.url;
        const sellerHost = seller?.domain ?? seller?.url ?? seller?.name;
        // The seller `domain` is often the internal `*.myshopify.com` host,
        // which hides the merchant's country. The storefront product URL is
        // the seller's own public host, so try it first.
        const sellerCountry =
          countryFromHost(productUrl) ?? countryFromHost(sellerHost);
        const shippingText = extractShippingFromText(product.description?.plain || product.description?.html);
        const currency = firstVariant?.price?.currency ?? 'USD';

        return {
          providerId: 'shopify' as ProviderId,
          providerProductId: product.id,
          providerOfferId: firstVariant?.id,
          canonicalProductHints: {
            shopifyUpid: extractUPID(product.id),
            // Shopify exposes a merchant SKU, not a product-level brand. Passing
            // the seller name as `brand` caused false brand-vetoes between two
            // merchants listing the same product, blocking cross-merchant
            // dedup. Use the SKU as an MPN hint instead and leave brand unset.
            ...(firstVariant?.sku ? { mpn: [firstVariant.sku] } : {}),
          },
          title: product.title,
          description: product.description?.plain || product.description?.html,
          brand: undefined,
          // The catalog extension marks these as inferred, but they are the
          // merchant's own feature list — the only structured feature source
          // Shopify publishes (there is no brand or spec table at all).
          features: [
            ...(product.metadata?.top_features ?? []),
            ...(product.metadata?.unique_selling_points ?? []),
          ].map(feature => feature.trim()).filter(Boolean),
          categoryPath: product.categories?.map((c: { value: string }) => c.value),
          imageUrls: product.media?.filter((m: { type: string }) => m.type === 'image').map((m: { url: string }) => m.url),
          productUrl,
          price: toMoney(priceRaw / 100, firstVariant?.price?.currency ?? 'USD'),
          listPrice: product.price_range?.max?.amount && product.price_range.max.amount > product.price_range.min.amount
            ? toMoney(product.price_range.max.amount / 100)
            : undefined,
          condition: request.condition ?? 'new',
          availability: product.variants?.some((v: { availability?: { available: boolean } }) => v.availability?.available !== false)
            ? 'in_stock' : 'unknown',
          rating: product.rating?.value,
          reviewCount: product.rating?.count,
          variants: product.variants?.map((v) => ({
            providerVariantId: v.id,
            title: v.title,
            sku: v.sku,
            selectedOptions: v.options?.map((o: { name: string; label: string }) => ({ name: o.name, value: o.label })),
            price: v.price ? toMoney(v.price.amount / 100, v.price.currency) : undefined,
            listPrice: v.list_price ? toMoney(v.list_price.amount / 100, v.list_price.currency) : undefined,
            availability: (v.availability?.available
              ? v.availability.running_low
                ? 'limited'
                : 'in_stock'
              : 'out_of_stock') as 'in_stock' | 'out_of_stock' | 'limited' | 'unknown',
            imageUrl: v.media?.find((m: { type?: string; url?: string }) => m.type === 'image' && m.url)?.url,
            productUrl: v.url,
            checkoutUrl: v.checkout_url,
          })),
          fulfillment: {
            shippingSupported: true,
            ...(shippingText?.freeShipping ? { shippingCost: toMoney(0, currency) } : {}),
            ...(sellerCountry ? { originCountry: sellerCountry } : {}),
            ...(shippingText?.minDays !== undefined && shippingText.maxDays !== undefined ? {
              shippingEstimate: shippingText.label,
              shippingMinDays: shippingText.minDays,
              shippingMaxDays: shippingText.maxDays,
            } : shippingText?.label && !(shippingText.freeShipping && shippingText.label === 'Free shipping')
              ? { shippingEstimate: shippingText.label }
              : {}),
          },
          seller: firstVariant?.seller ? {
            id: firstVariant.seller.id,
            name: firstVariant.seller.name,
            type: 'retailer',
            domain: firstVariant.seller.domain,
          } : undefined,
          rawFieldAvailability: {
            name: true, price: true, image: true, url: true,
            brand: false,
            rating: !!product.rating, reviews: !!product.rating?.count,
            description: !!product.description,
            variants: !!product.variants?.length,
            shipping: true,
          },
          sourceSearches: [request.query],
        };
      });

      // Shopify's Global Catalog is multi-currency: `ships_to: US` still returns
      // ZAR/INR/PHP/PKR/TZS/EUR listings, and we do not carry an FX table, so a
      // raw amount would rank and render as if it were the shopper's currency
      // (a R3,494.40 printer shown as "$3,494.40"). Keep the currency the
      // destination actually quotes in — the modal currency of the page — and
      // report the rest instead of inventing a rate.
      const currencyCounts = new Map<string, number>();
      for (const candidate of mapped) {
        const code = candidate.price?.currency;
        if (code) currencyCounts.set(code, (currencyCounts.get(code) ?? 0) + 1);
      }

      let products = mapped;
      const warnings: string[] = [];
      if (currencyCounts.size > 1) {
        const [modalCurrency] = [...currencyCounts.entries()].sort((a, b) => b[1] - a[1])[0];
        const dropped = new Map<string, number>();
        products = mapped.filter(candidate => {
          const code = candidate.price?.currency ?? modalCurrency;
          if (code === modalCurrency) return true;
          dropped.set(code, (dropped.get(code) ?? 0) + 1);
          return false;
        });
        const skipped = [...dropped.values()].reduce((sum, n) => sum + n, 0);
        if (skipped > 0) {
          warnings.push(
            `${skipped} offer${skipped === 1 ? '' : 's'} skipped: priced in ${[...dropped.keys()].sort().join(', ')} (no FX conversion)`
          );
        }
      }
      // Global cross-border storefronts (e.g. `indonesian.alibaba.com`) have
      // no country-code TLD and therefore no inferable origin; drop them for a
      // destination outside their home market, and drop any storefront whose
      // country TLD confidently places its origin elsewhere.
      products = products.filter(candidate => {
        if (
          isCrossBorderMarketplaceHost(candidate.seller?.domain, shopifyDestination) ||
          isCrossBorderMarketplaceHost(candidate.productUrl, shopifyDestination)
        ) {
          return false;
        }
        const origin = normalizeCountryCode(candidate.fulfillment?.originCountry);
        return !origin || origin === shopifyDestination;
      });
      products = applyProviderPostFilters(products, request);
      applied.push(...appliedPlannerFilters(request));

      return {
        providerId: 'shopify',
        query: request.query,
        products,
        warnings,
        partial: false,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: products.length,
          appliedFilters: applied,
          unsupportedFilters: unsupported,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return {
        providerId: 'shopify',
        query: request.query,
        products: [],
        warnings: [message],
        partial: true,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: 0,
          appliedFilters: [],
          unsupportedFilters: unsupported,
        },
      };
    }
  },
};

// ── Helpers ────────────────────────────────────────────────────────────

function effectiveKeywordQuery(request: ProviderSearchRequest): string {
  const base = request.identifier ? request.identifier : request.query;
  return [base, ...(request.includeTerms ?? [])].filter(Boolean).join(' ');
}

function matchesRequestedCondition(
  actual: ProviderProductCandidate['condition'],
  requested?: ProviderSearchRequest['condition']
): boolean {
  if (!requested) return true;
  return actual === requested || actual === 'unknown';
}

function applyProviderPostFilters(
  products: ProviderProductCandidate[],
  request: ProviderSearchRequest
): ProviderProductCandidate[] {
  let result = filterByExclusions(products, request.excludeTerms);
  if (request.condition) {
    result = result.filter((product) => matchesRequestedCondition(product.condition, request.condition));
  }
  return result;
}

function appliedPlannerFilters(request: ProviderSearchRequest): string[] {
  const applied: string[] = [];
  if (request.condition) applied.push('condition');
  if (request.includeTerms?.length) applied.push('include');
  if (request.excludeTerms?.length) applied.push('exclusions');
  if (request.identifier) applied.push('identifier');
  return applied;
}

const EBAY_CONDITION_FILTER = {
  new: 'NEW',
  used: 'USED',
  refurbished: 'REFURBISHED',
  open_box: 'OPEN_BOX',
} as const;

function mapEbayCondition(condition?: string): 'new' | 'used' | 'refurbished' | 'open_box' | 'unknown' {
  if (!condition) return 'unknown';
  const c = condition.toLowerCase();
  if (c.includes('new')) return 'new';
  if (c.includes('used') || c.includes('pre-owned')) return 'used';
  if (c.includes('refurbished')) return 'refurbished';
  if (c.includes('open box')) return 'open_box';
  return 'unknown';
}

function extractUPID(shopifyId: string): string {
  const match = shopifyId.match(/\/p\/([^?]+)/);
  return match ? match[1] : shopifyId;
}

// ── Etsy adapter ───────────────────────────────────────────────────────
//
// Etsy is one of the few retailers whose public API both works from a server
// and enforces price natively, so `minPrice`/`maxPrice` are reported as applied
// instead of as unsupported. Two upstream calls per search: the keyword search
// and a single batch hydration for images/shop (see lib/etsy.ts).

const etsyAdapter: RetailerSearchProvider = {
  id: 'etsy',
  capabilities: getCapabilities('etsy'),

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    const start = performance.now();
    const unsupported: string[] = [];
    const applied: string[] = ['keyword'];

    if (request.categoryHints) unsupported.push('categoryHints');
    if (request.preferredBrands) unsupported.push('preferredBrands');
    if (request.excludedBrands) unsupported.push('excludedBrands');
    if (request.availabilityRequired) unsupported.push('availabilityRequired');
    if (request.destination) unsupported.push('destination');

    const emptyResult = (warning?: string): ProviderSearchResult => ({
      providerId: 'etsy',
      query: request.query,
      products: [],
      warnings: warning ? [warning] : [],
      partial: false,
      metadata: {
        receivedAt: nowISO(),
        latencyMs: Math.round(performance.now() - start),
        resultCount: 0,
        appliedFilters: [],
        unsupportedFilters: unsupported,
      },
    });

    if (!isEtsyConfigured()) {
      // `missing_credentials` renders as "needs configuring", never as
      // "Etsy has nothing that matches".
      return {
        ...emptyResult('Etsy API key is not configured'),
        unavailable: {
          kind: 'missing_credentials',
          detail: 'Etsy needs an API key (ETSY_API_KEY) before it can be searched.',
        },
      };
    }

    try {
      const response = await etsyAPI.search({
        keywords: request.query,
        limit: Math.min(request.resultLimit, getCapabilities('etsy').maxResultsPerQuery),
        minPrice: request.minPrice?.amount,
        maxPrice: request.maxPrice?.amount,
      });

      if (request.minPrice || request.maxPrice) applied.push('price');

      const products: ProviderProductCandidate[] = response.listings.map((listing) => {
        const images = [...(listing.images ?? [])]
          .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
          .map((image) => image.url_570xN ?? image.url_fullxfull)
          .filter((url): url is string => typeof url === 'string');

        const price = etsyMoneyToNumber(listing.price);
        const quantity = listing.quantity;
        const description = etsyPlainText(listing.description);
        const shippingText = extractShippingFromText(description);

        return {
          providerId: 'etsy' as ProviderId,
          providerProductId: String(listing.listing_id),
          title: listing.title,
          description,
          // Etsy exposes no brand field. The shop is the seller, not a brand;
          // using it as `brand` caused false brand vetoes for Shopify, so it
          // stays on `seller` and the brand field stays honestly empty.
          brand: undefined,
          categoryPath: undefined,
          imageUrls: images,
          productUrl: listing.url,
          price: price !== undefined
            ? toMoney(price, listing.price?.currency_code ?? 'USD')
            : undefined,
          condition: etsyListingCondition(listing),
          // Etsy reports units, not a stock flag. Absent quantity stays
          // 'unknown' rather than being read as sold out.
          availability:
            quantity === undefined ? 'unknown' : quantity > 0 ? 'in_stock' : 'out_of_stock',
          seller: listing.shop?.shop_name
            ? {
                id: listing.shop.shop_id !== undefined ? String(listing.shop.shop_id) : undefined,
                name: listing.shop.shop_name,
                type: 'marketplace_seller',
                domain: 'etsy.com',
              }
            : undefined,
          ...(shippingText ? {
            fulfillment: {
              shippingSupported: true,
              ...(shippingText.freeShipping ? { shippingCost: toMoney(0, listing.price?.currency_code ?? 'USD') } : {}),
              ...(shippingText.minDays !== undefined && shippingText.maxDays !== undefined ? {
                shippingEstimate: shippingText.label,
                shippingMinDays: shippingText.minDays,
                shippingMaxDays: shippingText.maxDays,
              } : { shippingEstimate: shippingText.label }),
            },
          } : {}),
          rawFieldAvailability: {
            name: true,
            price: price !== undefined,
            image: images.length > 0,
            url: true,
            brand: false,
            // Listing reviews live on a separate endpoint we never call.
            rating: false,
            reviews: false,
            description: !!listing.description,
            // Structured Etsy shipping lives behind /listings/batch/shipping
            // (deliberately not fetched); merchant copy is parsed instead.
            shipping: !!shippingText,
            availability: quantity !== undefined,
          },
          sourceSearches: [request.query],
        };
      });

      return {
        providerId: 'etsy',
        query: request.query,
        products,
        warnings: response.hydrationError
          ? [`Etsy images unavailable: ${response.hydrationError}`]
          : [],
        partial: response.hydrationError !== undefined,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: products.length,
          appliedFilters: applied,
          unsupportedFilters: unsupported,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';

      // A bad/missing key is a configuration problem, not a bot wall, so it must
      // not be reported as "Etsy blocks automated requests".
      if (isEtsyAuthError(error)) {
        return {
          ...emptyResult(message),
          unavailable: {
            kind: 'missing_credentials',
            detail: 'Etsy rejected the configured API key.',
          },
        };
      }

      return {
        providerId: 'etsy',
        query: request.query,
        products: [],
        warnings: [message],
        partial: true,
        unavailable: classifyProviderError(error),
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: 0,
          appliedFilters: [],
          unsupportedFilters: unsupported,
        },
      };
    }
  },
};

// ── Amazon adapter ─────────────────────────────────────────────────────
//
// The Product Advertising API is the one retailer here with a hard cap of ten
// items per call, so `resultLimit` is clamped rather than paged: a second page
// costs a second signed request against a ~1 req/s account quota, and the
// orchestrator would rather have one honest page than a throttled failure.

/** `BrowseNodes[0]` is the leaf; walk `Ancestor` up to build the path. */
function amazonCategoryPath(item: { BrowseNodeInfo?: { BrowseNodes?: Array<{ DisplayName?: string; Ancestor?: unknown }> } }): string[] | undefined {
  const leaf = item.BrowseNodeInfo?.BrowseNodes?.[0];
  if (!leaf) return undefined;
  const names: string[] = [];
  let node: { DisplayName?: string; Ancestor?: unknown } | undefined = leaf;
  // Amazon nests at most a handful deep; the guard is for malformed cycles.
  for (let depth = 0; node && depth < 10; depth += 1) {
    if (node.DisplayName) names.unshift(node.DisplayName);
    node = node.Ancestor as { DisplayName?: string; Ancestor?: unknown } | undefined;
  }
  return names.length > 0 ? names : undefined;
}

const amazonAdapter: RetailerSearchProvider = {
  id: 'amazon',
  capabilities: getCapabilities('amazon'),

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    const start = performance.now();
    const unsupported: string[] = [];
    const applied: string[] = ['keyword'];

    if (request.categoryHints) unsupported.push('categoryHints');
    if (request.preferredBrands) unsupported.push('preferredBrands');
    if (request.excludedBrands) unsupported.push('excludedBrands');
    if (request.availabilityRequired) unsupported.push('availabilityRequired');
    if (request.destination) unsupported.push('destination');

    const emptyResult = (warning?: string): ProviderSearchResult => ({
      providerId: 'amazon',
      query: request.query,
      products: [],
      warnings: warning ? [warning] : [],
      partial: false,
      metadata: {
        receivedAt: nowISO(),
        latencyMs: Math.round(performance.now() - start),
        resultCount: 0,
        appliedFilters: [],
        unsupportedFilters: unsupported,
      },
    });

    if (!isAmazonConfigured()) {
      return {
        ...emptyResult('Amazon API credentials are not configured'),
        unavailable: {
          kind: 'missing_credentials',
          detail:
            'Amazon needs Associates API credentials (AMAZON_ACCESS_KEY, ' +
            'AMAZON_SECRET_KEY, AMAZON_PARTNER_TAG) before it can be searched.',
        },
      };
    }

    try {
      const response = await amazonAPI.searchItems({
        keywords: request.query,
        itemCount: Math.min(request.resultLimit, MAX_ITEM_COUNT),
        minPrice: request.minPrice?.amount,
        maxPrice: request.maxPrice?.amount,
        currency: request.minPrice?.currency ?? request.maxPrice?.currency ?? 'USD',
      });

      if (request.minPrice || request.maxPrice) applied.push('price');

      const products: ProviderProductCandidate[] = response.items.map((item) => {
        const listing = amazonBestListing(item);
        const amount = listing?.Price?.Amount;
        const currency = listing?.Price?.Currency ?? 'USD';
        const features = item.ItemInfo?.Features?.DisplayValues ?? [];
        const shippingCharge = listing?.DeliveryInfo?.IsFreeShippingEligible
          ? 0
          : listing?.DeliveryInfo?.ShippingCharges?.[0]?.Amount;
        const images = [
          item.Images?.Primary?.Large?.URL,
          item.Images?.Primary?.Medium?.URL,
          item.Images?.Primary?.Small?.URL,
        ].filter((url): url is string => typeof url === 'string');
        const condition = amazonListingCondition(listing?.Condition);
        const availabilityType = listing?.Availability?.Type;
        const merchant = listing?.MerchantInfo;

        return {
          providerId: 'amazon' as ProviderId,
          providerProductId: item.ASIN,
          canonicalProductHints: {
            upc: item.ItemInfo?.ExternalIds?.UPCs?.map((id) => id.DisplayValue).filter(
              (value): value is string => typeof value === 'string'
            ),
            ean: item.ItemInfo?.ExternalIds?.EANs?.map((id) => id.DisplayValue).filter(
              (value): value is string => typeof value === 'string'
            ),
            mpn: item.ItemInfo?.ManufactureInfo?.ItemPartNumber?.DisplayValue
              ? [item.ItemInfo.ManufactureInfo.ItemPartNumber.DisplayValue]
              : undefined,
            model: item.ItemInfo?.ManufactureInfo?.Model?.DisplayValue,
            brand:
              item.ItemInfo?.ByLineInfo?.Brand?.DisplayValue ??
              item.ItemInfo?.ByLineInfo?.Manufacturer?.DisplayValue,
          },
          title: item.ItemInfo?.Title?.DisplayValue ?? item.ASIN,
          // Amazon publishes bullet points, not a description paragraph. They
          // are joined rather than truncated so no seller copy is invented.
          description: features.length > 0 ? features.join(' • ') : undefined,
          brand:
            item.ItemInfo?.ByLineInfo?.Brand?.DisplayValue ??
            item.ItemInfo?.ByLineInfo?.Manufacturer?.DisplayValue,
          categoryPath: amazonCategoryPath(item),
          imageUrls: images,
          productUrl: item.DetailPageURL ?? `https://www.amazon.com/dp/${item.ASIN}`,
          price:
            typeof amount === 'number' && Number.isFinite(amount) && amount > 0
              ? toMoney(amount, currency)
              : undefined,
          listPrice:
            typeof listing?.SavingBasis?.Amount === 'number' &&
            typeof amount === 'number' &&
            listing.SavingBasis.Amount > amount
              ? toMoney(listing.SavingBasis.Amount, listing.SavingBasis.Currency ?? currency)
              : undefined,
          condition: condition ?? 'unknown',
          // 'Now' is the only documented buyable value. Anything else stays
          // 'unknown' — claiming out_of_stock would hide real offers.
          availability: availabilityType === 'Now' ? 'in_stock' : 'unknown',
          rating: item.CustomerReviews?.StarRating?.Value,
          reviewCount: item.CustomerReviews?.Count,
          fulfillment: (() => {
            const deliveryInfo = listing?.DeliveryInfo;
            const hasCharge = typeof shippingCharge === 'number' && Number.isFinite(shippingCharge);
            if (!deliveryInfo && !hasCharge) return undefined;
            const estimate = deliveryInfo?.IsPrimeEligible
              ? 'Prime delivery'
              : deliveryInfo?.IsAmazonFulfilled
                ? 'Fulfilled by Amazon'
                : undefined;
            return {
              shippingSupported: true,
              ...(hasCharge ? { shippingCost: toMoney(shippingCharge, currency) } : {}),
              ...(estimate ? { shippingEstimate: estimate } : {}),
            };
          })(),
          seller: merchant?.Name
            ? {
                id: merchant.Id,
                name: merchant.Name,
                type: merchant.Name === 'Amazon.com' ? 'retailer' : 'marketplace_seller',
                domain: 'amazon.com',
              }
            : undefined,
          rawFieldAvailability: {
            name: !!item.ItemInfo?.Title?.DisplayValue,
            price: typeof amount === 'number',
            image: images.length > 0,
            url: true,
            brand: !!item.ItemInfo?.ByLineInfo?.Brand?.DisplayValue,
            rating: typeof item.CustomerReviews?.StarRating?.Value === 'number',
            reviews: typeof item.CustomerReviews?.Count === 'number',
            description: features.length > 0,
            shipping: typeof shippingCharge === 'number',
            availability: availabilityType !== undefined,
          },
          sourceSearches: [request.query],
        };
      });

      // PA-API can answer 200 with partial errors alongside results; surfacing
      // them keeps a silently short page from looking like a small catalog.
      const warnings = response.errors.map(
        (error) => `Amazon: ${error.Code ?? 'Error'}${error.Message ? ` - ${error.Message}` : ''}`
      );

      return {
        providerId: 'amazon',
        query: request.query,
        products,
        warnings,
        partial: warnings.length > 0,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: products.length,
          appliedFilters: applied,
          unsupportedFilters: unsupported,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';

      // Rate limiting is not a bot wall and not a bad key — it is Amazon asking
      // us to slow down, and saying so is the difference between a shopper
      // retrying and a shopper thinking Amazon has nothing.
      if (isAmazonThrottled(error)) {
        return {
          ...emptyResult(message),
          unavailable: {
            kind: 'network_error',
            detail: 'Amazon rate-limited this search. Try again in a moment.',
          },
        };
      }

      if (isAmazonAuthError(error)) {
        return {
          ...emptyResult(message),
          unavailable: {
            kind: 'missing_credentials',
            detail: 'Amazon rejected the configured Associates API credentials.',
          },
        };
      }

      return {
        providerId: 'amazon',
        query: request.query,
        products: [],
        warnings: [message],
        partial: true,
        unavailable: classifyProviderError(error),
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: 0,
          appliedFilters: [],
          unsupportedFilters: unsupported,
        },
      };
    }
  },
};

// ── Lowe's adapter ─────────────────────────────────────────────────────
//
// One upstream call per search (`GET /search/items`). Lowe's publishes the
// parameter *names* but not the accepted values beyond `searchTerms`, so price,
// brand, category and availability are reported as unsupported instead of being
// sent as parameters Lowe's may silently ignore — a filter we cannot prove was
// applied is worse than one we admit we skipped.

const lowesAdapter: RetailerSearchProvider = {
  id: 'lowes',
  capabilities: getCapabilities('lowes'),

  async search(request: ProviderSearchRequest): Promise<ProviderSearchResult> {
    const start = performance.now();
    const unsupported: string[] = [];
    const applied: string[] = ['keyword'];

    if (request.minPrice || request.maxPrice) unsupported.push('price');
    if (request.categoryHints) unsupported.push('categoryHints');
    if (request.preferredBrands) unsupported.push('preferredBrands');
    if (request.excludedBrands) unsupported.push('excludedBrands');
    if (request.availabilityRequired) unsupported.push('availabilityRequired');
    if (request.destination) unsupported.push('destination');

    const emptyResult = (warning?: string): ProviderSearchResult => ({
      providerId: 'lowes',
      query: request.query,
      products: [],
      warnings: warning ? [warning] : [],
      partial: false,
      metadata: {
        receivedAt: nowISO(),
        latencyMs: Math.round(performance.now() - start),
        resultCount: 0,
        appliedFilters: [],
        unsupportedFilters: unsupported,
      },
    });

    if (!isLowesConfigured()) {
      // Pending partner approval looks exactly like this, so it must read as
      // "needs configuring" rather than "Lowe's has nothing that matches".
      return {
        ...emptyResult('Lowe\u2019s credentials are not configured'),
        unavailable: {
          kind: 'missing_credentials',
          detail: 'Lowe\u2019s needs partner credentials (LOWES_PARTNER_ID and LOWES_ACCESS_TOKEN) before it can be searched.',
        },
      };
    }

    try {
      const page = await lowesAPI.searchItems({
        searchTerms: request.query,
        maxResults: Math.min(
          request.resultLimit,
          getCapabilities('lowes').maxResultsPerQuery
        ),
        signal: request.signal,
      });

      const products: ProviderProductCandidate[] = page.items.map((item) => {
        const price = item.price;
        return {
          providerId: 'lowes' as ProviderId,
          providerProductId: item.omniItemId,
          title: item.title,
          description: item.description,
          brand: item.brand,
          categoryPath: item.categoryPath,
          imageUrls: item.imageUrls,
          productUrl: lowesProductUrl(item),
          canonicalProductHints: {
            // Lowe's feeds publish a single `gtin` (UPC-compatible) per item.
            gtin: item.gtin,
            upc: item.gtin,
            mpn: item.modelNumber ? [item.modelNumber] : undefined,
            brand: item.brand,
            model: item.modelNumber,
          },
          price: price !== undefined ? toMoney(price, 'USD') : undefined,
          listPrice:
            item.wasPrice !== undefined && price !== undefined && item.wasPrice > price
              ? toMoney(item.wasPrice, 'USD')
              : undefined,
          // The catalog response is not documented to carry condition.
          condition: undefined,
          availability: item.availability,
          rating: item.rating,
          reviewCount: item.reviewCount,
          rawFieldAvailability: {
            name: true,
            price: item.found.price,
            image: item.found.image,
            // True when the link came from the payload, not from the
            // constructed fallback path.
            url: item.found.url,
            brand: item.found.brand,
            rating: item.found.rating,
            reviews: item.found.reviews,
            description: item.found.description,
            shipping: false, // no shipping data in the catalog response
            availability: item.found.availability,
          },
          sourceSearches: [request.query],
        };
      });

      return {
        providerId: 'lowes',
        query: request.query,
        products,
        warnings: page.warnings,
        // The reader warns exactly when it had to skip items or could not read
        // the envelope, which is also when the result set is incomplete.
        partial: page.warnings.length > 0,
        metadata: {
          receivedAt: nowISO(),
          latencyMs: Math.round(performance.now() - start),
          resultCount: products.length,
          appliedFilters: applied,
          unsupportedFilters: unsupported,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';

      // Rate limiting is not a bot wall and not a bad credential; saying which
      // is the difference between a shopper retrying and giving up.
      if (isLowesThrottled(error)) {
        return {
          ...emptyResult(message),
          partial: true,
          unavailable: {
            kind: 'network_error',
            detail: 'Lowe\u2019s rate-limited this search. Try again in a moment.',
          },
        };
      }

      // An expired partner token is the expected first failure after approval,
      // so it must not be reported as "Lowe's blocks servers".
      if (isLowesAuthError(error)) {
        return {
          ...emptyResult(message),
          unavailable: {
            kind: 'missing_credentials',
            detail: 'Lowe\u2019s rejected the configured partner credentials.',
          },
        };
      }

      return {
        ...emptyResult(message),
        partial: true,
        unavailable: classifyProviderError(error),
      };
    }
  },
};

// ── Provider registry ──────────────────────────────────────────────────

/**
 * Providers callable from the server. Back Market has no server adapter: it is
 * collected in the user's browser and arrives as pre-supplied results (see
 * `search/browser-providers.ts`). Target keeps its server adapter (used as a
 * fallback and by /api/deals and /api/explore) even though the browser is now
 * its primary path. Slickdeals is excluded too: it is a deals
 * RSS feed consumed by /api/deals, and has no product-search adapter at all.
 */
export type ServerProviderId = Exclude<ProviderId, BrowserOnlyProviderId | 'slickdeals'>;

/** All provider adapters in a lookup map. */
export const providerAdapters: Record<ServerProviderId, RetailerSearchProvider> = {
  walmart: walmartAdapter,
  bestbuy: bestbuyAdapter,
  target: targetAdapter,
  ebay: ebayAdapter,
  shopify: shopifyAdapter,
  etsy: etsyAdapter,
  amazon: amazonAdapter,
  lowes: lowesAdapter,
};

/**
 * True when an id names a provider with a server-side search adapter.
 * Slickdeals is a deals-only RSS source, so it is excluded here even though it
 * shares the `ProviderId` union with real retailers.
 */
export function isServerProviderId(id: ProviderId): id is ServerProviderId {
  return Object.prototype.hasOwnProperty.call(providerAdapters, id);
}

/** Get a provider adapter by ID. */
export function getProvider(id: ServerProviderId): RetailerSearchProvider {
  const adapter = providerAdapters[id];
  if (!adapter) throw new Error(`Unknown provider: ${id}`);
  return adapter;
}

/**
 * Provider IDs that can serve this request: API-backed providers configured
 * with credentials, plus browser-collected providers the caller actually
 * supplied listings for.
 *
 * Target is edge-blocked server-side, so configuring its env vars only enables
 * the *fallback* path. When the extension supplies its listings it is available
 * regardless of env — see `search/browser-providers.ts`.
 * Target additionally has a server-side path that never touches the retailer's
 * edge: the locally built catalog index (`lib/target-index.ts`).
 */
export function getAvailableProviders(
  browserProviders: readonly BrowserProviderId[] = []
): ProviderId[] {
  const available: ProviderId[] = [];

  if (process.env.WALMART_CONSUMER_ID || process.env.WALMART_PRIVATE_KEY_BASE64) {
    available.push('walmart');
  }
  if (process.env.BESTBUY_API_KEY) {
    available.push('bestbuy');
  }
  // Target is served from data we build ourselves, so the artifact — not
  // credentials — decides availability. Two shapes exist: the local SQLite
  // catalog (arbitrary queries, needs a filesystem) and the precomputed map
  // (curated vocabulary, bundled into the deployment). When neither is present
  // the adapter still answers, but with `index_unavailable`, so the retailer is
  // only offered when it can actually produce something.
  if (isTargetIndexAvailable() || isPrecomputedTargetAvailable()) {
    available.push('target');
  }
  if (process.env.EBAY_CLIENT_ID && process.env.EBAY_CLIENT_SECRET) {
    available.push('ebay');
  }
  // Etsy is a plain credentialed API: having the key is the whole condition.
  if (isEtsyConfigured()) {
    available.push('etsy');
  }
  // Amazon is likewise credential-only: no key set means no search.
  if (isAmazonConfigured()) {
    available.push('amazon');
  }
  // Lowe's needs both halves of its partner handshake (token + partner id);
  // having only one is a guaranteed 401, so it stays unavailable.
  if (isLowesConfigured()) {
    available.push('lowes');
  }
  // Shopify always available (uses agent profile without auth)
  if (process.env.SHOPIFY_AGENT_PROFILE || process.env.SHOPIFY_CLIENT_ID) {
    available.push('shopify');
  }

  // A browser-collected provider is only "available" when this request
  // actually carries its listings.
  for (const id of browserProviders) {
    if (!available.includes(id)) available.push(id);
  }

  // Deliberately disabled retailers are never eligible, regardless of
  // credentials or browser results. See `./availability.ts`.
  return withoutDisabledProviders(available);
}
