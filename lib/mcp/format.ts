// ── MCP projection of a search response ────────────────────────────────
//
// The search pipeline returns a payload built for this app's own UI: every
// offer carries evidence, uncertainty flags, ranking internals and a
// description. That is the right shape for a React card and the wrong shape
// for a model's context window, which pays for every token of every listing it
// reads.
//
// So this module is the one place that decides what a local LLM sees. The
// rules it follows:
//
//   • One entry per *product*, not per offer. Entity resolution already merged
//     the retailers that sell the same thing, so an LLM asking "what is the
//     best price" must not be handed the same product seven times and left to
//     work out that it is one product.
//   • The headline price is the offer the ranker chose (`bestOffer`), and the
//     other stores go in `alsoAt` so "cheapest elsewhere" is answerable
//     without a second call.
//   • A listing whose retailer publishes no price is reported with no price,
//     never with a fabricated 0 — the same rule the UI follows for Target.
//   • Nothing is invented. A field is present only when the payload stated it;
//     absence means "not known", which the tool description spells out.
//   • Retailer ids are rendered as the names a shopper would say ("Best Buy"),
//     because the model repeats these strings back to the user.

import type { NormalizedOffer, RankedProduct, SearchApiResponse } from '@/search/types';
import { getRetailerInfo } from '@/lib/retailer';
import { DEFAULT_LIMIT, MAX_LIMIT } from './search-tool';

// The cap lives in one place: the tool schema and the projection must agree on
// how many products a model can see, so `format` imports the builder's limit
// rather than restating it (two 30s drift).
/** Hard ceiling on products per response, whatever the caller asks for. */
export const MCP_MAX_RESULTS = MAX_LIMIT;

/** Products returned when the caller does not say. */
export const MCP_DEFAULT_RESULTS = DEFAULT_LIMIT;

/** Specification pairs included per product (the rest stay in the retailer). */
const MAX_SPECS = 6;

/** Feature tags included per product when the caller asked for details. */
const MAX_FEATURES = 8;

/** Other stores listed per product, cheapest first. */
const MAX_ALTERNATES = 3;

/** Description characters included when the caller asked for details. */
const MAX_DESCRIPTION = 400;

export interface McpOfferSummary {
  retailer: string;
  /** Marketplace seller, when it is not the retailer itself (eBay, Shopify). */
  seller?: string;
  price?: number;
  currency?: string;
  condition?: string;
  url?: string;
  /** Present and `true` only when known to be purchasable right now. */
  inStock?: boolean;
  shipping?: string;
}

export interface McpProduct {
  title: string;
  brand?: string;
  category?: string;
  price?: number;
  currency?: string;
  listPrice?: number;
  retailer: string;
  seller?: string;
  url?: string;
  condition?: string;
  inStock?: boolean;
  rating?: number;
  reviews?: number;
  shipping?: string;
  delivery?: string;
  /** True when the cheapest known offer for this product is from another store. */
  cheapestElsewhere?: boolean;
  specs?: Record<string, string>;
  features?: string[];
  matchedFeatures?: string[];
  reasons?: string[];
  alsoAt?: McpOfferSummary[];
  description?: string;
}

export interface McpRetailerIssue {
  retailer: string;
  reason: string;
}

export interface McpSearchPayload {
  status: SearchApiResponse['status'];
  query: string;
  returned: number;
  /** Span of the prices actually returned, so "cheapest" can be stated safely. */
  priceRange?: {
    min: number;
    max: number;
    median: number;
    currency: string;
    /** Currencies left out of the span, so a mixed result set is not hidden. */
    otherCurrencies?: string[];
  };
  retailers: {
    searched: string[];
    failed: McpRetailerIssue[];
    unavailable: McpRetailerIssue[];
  };
  products: McpProduct[];
  /**
   * True when the pipeline served this result from its search cache
   * (`SEARCH_CACHE_TTL_MS`, five minutes by default). Prices are then up to
   * that old, so the model must not present them as live.
   */
  cached?: true;
  filtersApplied?: string[];
  /** Present when the planner needs one more fact before it can search well. */
  clarification?: { question: string; field: string; reason: string };
  suggestions?: string[];
  /** One line the model should act on (retry, ask the user, report a gap). */
  note?: string;
  error?: string;
}

export interface FormatOptions {
  /** Cap on products, already clamped by the caller. */
  limit: number;
  /** Include description, feature tags and every spec the product states. */
  details: boolean;
}

/** Shopper-facing retailer name for an id, falling back to the raw id. */
export function retailerName(id: string): string {
  // `getRetailerInfo` is typed against RetailerSource; unknown ids must not
  // throw here — an MCP response is not worth failing over a label.
  try {
    return getRetailerInfo(id as Parameters<typeof getRetailerInfo>[0]).label;
  } catch {
    return id;
  }
}

/**
 * Money as a shopper's locale would write it, in the amount's own currency.
 * Falls back to `<amount> <CODE>` when `Intl` does not know the code — never to
 * a `$` that may belong to a different currency entirely.
 */
function formatMoney(amount: number, currency: string | undefined): string {
  if (!currency) return amount.toFixed(2);
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

function moneyText(offer: NormalizedOffer): {
  price?: number;
  currency?: string;
  shipping?: string;
  delivery?: string;
  inStock?: boolean;
} {
  const price = offer.price?.amount;
  const currency = offer.price?.currency;

  // `fulfillment.shippingCost` is in major units, 0 meaning free. Absent means
  // the retailer reported no usable rate — which is not "free shipping".
  // The symbol comes from the amount's *own* currency: a hardcoded `$` printed
  // "$9.99 shipping" beside a £9.99 CAD/GBP offer from a Shopify storefront.
  const shippingMoney = offer.fulfillment?.shippingCost;
  const shippingCost = shippingMoney?.amount;
  const shipping =
    typeof shippingCost === 'number'
      ? shippingCost === 0
        ? 'free'
        : formatMoney(shippingCost, shippingMoney?.currency ?? currency)
      : undefined;

  const delivery = offer.fulfillment?.shippingEstimate;
  const inStock =
    offer.availability === 'out_of_stock'
      ? false
      : offer.availability === 'in_stock' || offer.availability === 'limited'
        ? true
        : undefined;

  return {
    price: typeof price === 'number' && Number.isFinite(price) ? price : undefined,
    currency,
    shipping,
    delivery: delivery?.trim() || undefined,
    inStock,
  };
}

function offerSummary(offer: NormalizedOffer): McpOfferSummary {
  const { price, currency, shipping, inStock } = moneyText(offer);
  const sellerName = offer.seller?.name?.trim();
  const summary: McpOfferSummary = {
    retailer: retailerName(offer.providerId),
    price,
    currency,
    condition: offer.condition === 'unknown' ? undefined : offer.condition,
    url: offer.productUrl,
    inStock,
    shipping,
  };
  // A marketplace seller is worth naming only when it is not the retailer.
  if (sellerName && sellerName.toLowerCase() !== summary.retailer.toLowerCase()) {
    summary.seller = sellerName;
  }
  return summary;
}

function specsToRecord(ranked: RankedProduct, limit: number): Record<string, string> | undefined {
  const pairs = ranked.product.specifications ?? [];
  if (pairs.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const pair of pairs.slice(0, limit)) {
    const label = pair.label?.trim();
    const value = pair.value?.trim();
    if (label && value && !(label in out)) out[label] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function productEntry(ranked: RankedProduct, options: FormatOptions): McpProduct {
  const best = ranked.bestOffer?.offer;
  const bestPriced =
    best && typeof best.price?.amount === 'number' ? best : undefined;
  // Fall back to the cheapest *priced* offer when the ranked best offer states
  // no price (or when ranking left `bestOffer` empty — it is optional in the
  // contract). A retailer that publishes no price must not hide a sibling store
  // that does: the shopper asked for a price, and the product it belongs to is
  // the same one. Nothing is invented — the headline becomes the offer whose
  // price is actually stated.
  const cheapest = [best, ...ranked.alternateOffers.map((a) => a.offer)]
    .filter((offer): offer is NormalizedOffer => Boolean(offer))
    .filter((offer) => typeof offer.price?.amount === 'number')
    .sort((a, b) => (a.price?.amount ?? 0) - (b.price?.amount ?? 0))[0];
  const headline = bestPriced ?? cheapest ?? best;

  const entry: McpProduct = {
    title: ranked.product.title || headline?.title || 'Untitled listing',
    // Every product came from somewhere, even when no usable offer survived:
    // name the matching stores rather than omitting the product.
    retailer: headline
      ? retailerName(headline.providerId)
      : ranked.product.sourceProviders.map(retailerName).join(', '),
  };

  const brand = ranked.product.brand ?? headline?.identityHints?.brand;
  if (brand) entry.brand = brand;
  const category = ranked.product.category ?? headline?.categoryPath?.at(-1);
  if (category) entry.category = category;

  if (headline) {
    const { price, currency, shipping, delivery, inStock } = moneyText(headline);
    if (price !== undefined) {
      entry.price = price;
      entry.currency = currency;
    }
    if (headline.productUrl) entry.url = headline.productUrl;
    const sellerName = headline.seller?.name?.trim();
    if (sellerName && sellerName.toLowerCase() !== entry.retailer.toLowerCase()) {
      entry.seller = sellerName;
    }
    // `unknown` is the provider saying nothing, not a claim about the goods.
    if (headline.condition !== 'unknown') entry.condition = headline.condition;
    if (inStock !== undefined) entry.inStock = inStock;
    if (shipping) entry.shipping = shipping;
    if (delivery) entry.delivery = delivery;
    const listPrice = headline.listPrice?.amount;
    if (typeof listPrice === 'number' && price !== undefined && listPrice > price) {
      entry.listPrice = listPrice;
    }
  }

  const rating = ranked.product.rating ?? headline?.rating;
  if (typeof rating === 'number') entry.rating = rating;
  const reviews = ranked.product.reviewCount ?? headline?.reviewCount;
  if (typeof reviews === 'number') entry.reviews = reviews;

  const specs = specsToRecord(ranked, options.details ? MAX_SPECS * 3 : MAX_SPECS);
  if (specs) entry.specs = specs;

  if (options.details && ranked.product.features?.length) {
    entry.features = ranked.product.features.slice(0, MAX_FEATURES);
  }
  if (ranked.product.matchedFeatures?.length) {
    entry.matchedFeatures = ranked.product.matchedFeatures.slice(0, MAX_FEATURES);
  }
  if (ranked.reasonsToChoose?.length) {
    entry.reasons = ranked.reasonsToChoose.slice(0, 3);
  }

  const headlinePrice = entry.price;
  // "Other stores" means exactly that: an offer from the *same* retailer is
  // another listing the ranker already chose between, not a second price to
  // compare. Measured on live eBay data, including them filled `alsoAt` with
  // three identical "eBay / 6.78" rows for one product, which reads to a model
  // as three competing stores and is simply false. One row per other store,
  // always its cheapest surviving offer, so "eBay also lists it at 30.99" is
  // the whole truth a shopper can act on.
  const cheapestByRetailer = new Map<string, McpOfferSummary>();
  for (const offer of ranked.alternateOffers.map((a) => a.offer)) {
    if (headline && offer.providerId === headline.providerId) continue;
    const summary = offerSummary(offer);
    if (summary.price === undefined) continue;
    const current = cheapestByRetailer.get(summary.retailer);
    if (!current || (current.price ?? Infinity) > summary.price) {
      cheapestByRetailer.set(summary.retailer, summary);
    }
  }
  const alternates = [...cheapestByRetailer.values()]
    .sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity))
    .slice(0, MAX_ALTERNATES);
  if (alternates.length > 0) {
    entry.alsoAt = alternates;
    const cheapestAlternate = alternates[0].price;
    if (
      headlinePrice !== undefined &&
      cheapestAlternate !== undefined &&
      cheapestAlternate < headlinePrice
    ) {
      // Worth flagging: the card's chosen offer is not the cheapest one found.
      entry.cheapestElsewhere = true;
    }
  }

  if (options.details && ranked.product.description) {
    const text = ranked.product.description.trim();
    if (text) {
      entry.description =
        text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 1).trimEnd()}…` : text;
    }
  }

  return entry;
}

/**
 * Human-readable reason for a retailer that answered with an error.
 *
 * `providersFailed[].errorType` is a diagnostic code, not a sentence; a model
 * repeating "missing credentials" to a shopper is worse than saying nothing.
 * The wording matches what the UI shows for the same condition.
 */
function failureReason(errorType: string): string {
  switch (errorType) {
    case 'missing_credentials':
      return 'credentials are missing, so it was not searched';
    case 'blocked_by_edge':
      return 'blocks automated requests from servers';
    case 'network_error':
      return 'did not respond';
    case 'rate_limited':
      return 'rate-limited this search; retry in a moment';
    case 'index_unavailable':
      return 'its local catalog is not available here';
    default:
      return errorType.replace(/_/g, ' ') || 'did not respond';
  }
}

function priceRangeOf(products: McpProduct[]): McpSearchPayload['priceRange'] {
  const priced = products.filter(
    (p): p is McpProduct & { price: number; currency: string } =>
      typeof p.price === 'number' && Boolean(p.currency)
  );
  if (priced.length === 0) return undefined;

  // Shopify storefronts can span currencies (a UK store quotes GBP, a Canadian
  // one CAD). Sorting those numbers together produces a span that is
  // arithmetically meaningless in whichever currency it gets labelled with, so
  // the range is computed in the currency most products were priced in and the
  // others are named rather than silently merged.
  const counts = new Map<string, number>();
  for (const p of priced) counts.set(p.currency, (counts.get(p.currency) ?? 0) + 1);
  const [currency] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  const inCurrency = priced.filter((p) => p.currency === currency);
  const otherCurrencies = [...counts.keys()].filter((c) => c !== currency).sort();

  const values = inCurrency.map((p) => p.price).sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  const median =
    values.length % 2 === 0 ? (values[middle - 1] + values[middle]) / 2 : values[middle];
  return {
    min: values[0],
    max: values[values.length - 1],
    median: Math.round(median * 100) / 100,
    currency,
    ...(otherCurrencies.length ? { otherCurrencies } : {}),
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * One line per retailer.
 *
 * `metadata.providersUnavailable` can name the same retailer twice — the
 * planner's availability probe and the fetch stage both record a rejected
 * credential — and a model reading `["Etsy — key rejected", "Etsy — key
 * rejected"]` cannot tell whether one store was skipped or two were.
 */
function uniqueByRetailer<T extends { providerId: string }>(entries: readonly T[]): T[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.providerId)) return false;
    seen.add(entry.providerId);
    return true;
  });
}

/**
 * Project a search response into the payload a model reads.
 *
 * The product cap is applied *after* ranking (the pipeline already sorted and
 * capped at `preferences.maxResults`), so this only ever shortens an ordered
 * list — it never reorders results.
 */
export function formatSearchForMcp(
  response: SearchApiResponse,
  options: FormatOptions
): McpSearchPayload {
  const limit = Math.max(1, Math.min(options.limit, MCP_MAX_RESULTS));
  const ranked = (response.results ?? []).slice(0, limit);
  const products = ranked.map((r) => productEntry(r, options));

  // Prices in the projection can carry float noise from tax/shipping splits;
  // round for readability without changing what was reported.
  for (const product of products) {
    if (product.price !== undefined) product.price = round2(product.price);
    if (product.listPrice !== undefined) product.listPrice = round2(product.listPrice);
    for (const alternate of product.alsoAt ?? []) {
      if (alternate.price !== undefined) alternate.price = round2(alternate.price);
    }
  }

  const metadata = response.metadata;
  const payload: McpSearchPayload = {
    status: response.status,
    query: response.query,
    returned: products.length,
    retailers: {
      searched: [...new Set(metadata.providersSearched.map(retailerName))],
      failed: uniqueByRetailer(metadata.providersFailed).map((p) => ({
        retailer: retailerName(p.providerId),
        reason: failureReason(p.errorType),
      })),
      unavailable: uniqueByRetailer(metadata.providersUnavailable).map((p) => ({
        retailer: retailerName(p.providerId),
        reason: p.detail,
      })),
    },
    products,
  };

  if (metadata.cacheHit) payload.cached = true;

  const priceRange = priceRangeOf(products);
  if (priceRange) payload.priceRange = priceRange;
  if (metadata.filtersApplied?.length) payload.filtersApplied = metadata.filtersApplied;

  if (response.clarification) {
    payload.clarification = {
      question: response.clarification.question,
      field: response.clarification.field,
      reason: response.clarification.reason,
    };
  }
  if (response.suggestionForNoResults?.length) {
    payload.suggestions = response.suggestionForNoResults;
  }
  if (response.error) payload.error = response.error;

  // One instruction the model can act on, derived from what actually happened
  // rather than from the status alone.
  if (response.status === 'clarification_required' && response.clarification) {
    payload.note = `Ask the shopper: ${response.clarification.question} Then search again with the answer included in the query.`;
  } else if (response.status === 'no_results') {
    payload.note =
      'No listings matched. Retry with a broader query or fewer filters' +
      (payload.suggestions?.length ? ` (suggestions: ${payload.suggestions.join('; ')})` : '') +
      '.';
  } else if (payload.retailers.failed.length > 0) {
    payload.note = `Partial coverage: ${payload.retailers.failed.length} retailer(s) did not answer for this query. The prices shown are real, but this is not a complete sweep of every store — say so if the shopper is comparing.`;
  }

  if (response.status === 'error') {
    payload.note = response.error
      ? `Search failed: ${response.error}`
      : 'Search failed. Retry once, then report the failure.';
  }

  return payload;
}
