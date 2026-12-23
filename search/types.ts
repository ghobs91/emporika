// ── Core domain types for federated shopping search ─────────────────────

import { RetailerSource } from '@/types/unified';
import type { ProviderUnavailability, ProviderUnavailabilityKind } from '@/types/unified';
import type { BrowserResults } from './browser-providers';
import type { TasteVector } from '@/lib/taste/ledger';
import type { ProductAttributes, ProductSpec } from './attributes';

// ── Provider identity ──────────────────────────────────────────────────

/** Providers that participate in federated search. Mirrors RetailerSource. */
export type ProviderId = RetailerSource; // 'walmart' | 'bestbuy' | 'target' | 'ebay' | 'shopify'

export type ProviderIdShopify = 'shopify_global_catalog';
export type AllProviderId = ProviderId | ProviderIdShopify;

// ── Money ──────────────────────────────────────────────────────────────

export interface Money {
  amount: number; // in major units (dollars, not cents)
  currency: string;
}

// ── Provider capabilities ──────────────────────────────────────────────

export interface ProviderCapabilities {
  providerId: ProviderId;
  supportsKeywordSearch: boolean;
  supportsCategorySearch: boolean;
  supportsBrandFilters: boolean;
  supportsPriceFilters: boolean;
  supportsAvailabilityFilters: boolean;
  supportsDestinationFiltering: boolean;
  supportsVariantLookup: boolean;
  supportsProductDetailLookup: boolean;
  supportsGTINLookup: boolean;
  supportsShippingData: boolean;
  supportsPickupData: boolean;
  supportsReturnPolicyData: boolean;
  maxQueriesPerRequest: number;
  maxResultsPerQuery: number;
  maxConcurrentRequests: number;
  supportedCountries?: string[];
  notes?: string[];
}

// ── Provider search request / response ─────────────────────────────────

export interface ProviderSearchRequest {
  requestId: string;
  query: string;
  categoryHints?: string[];
  preferredBrands?: string[];
  excludedBrands?: string[];
  minPrice?: Money;
  maxPrice?: Money;
  destination?: {
    country: string;
    postalCode?: string;
  };
  availabilityRequired?: boolean;
  /** Planner-requested item condition (unknown/any is represented by absence). */
  condition?: 'new' | 'used' | 'refurbished' | 'open_box';
  /** Required attributes/materials/specs from the planner's `include` list. */
  includeTerms?: string[];
  /** Terms the merged result must not match (`exclude` list). */
  excludeTerms?: string[];
  /** Exact UPC/GTIN/ISBN/SKU/model number requested by the shopper. */
  identifier?: string;
  resultLimit: number;
  /**
   * Stores the shopper narrowed to (Stores filter). Only a provider whose
   * catalog can be asked a store-scoped question acts on it — today that is
   * Shopify's external-brand source; everything else ignores it and the narrow
   * is applied client-side as before.
   */
  merchantScope?: string[];
  signal?: AbortSignal;
}

export type VariantAvailability = 'in_stock' | 'out_of_stock' | 'limited' | 'unknown';

export interface ProviderVariantCandidate {
  providerVariantId?: string;
  title?: string;
  selectedOptions?: Array<{ name: string; value: string }>;
  price?: Money;
  listPrice?: Money;
  availability?: VariantAvailability;
  /** Variant-specific image (Shopify per-colour media, eBay variation image). */
  imageUrl?: string;
  /** Variant-specific product page / checkout permalink. */
  productUrl?: string;
  checkoutUrl?: string;
  sku?: string;
  /** Retailer that reported this variant once offers are merged into one product. */
  source?: ProviderId;
}

export interface ProviderProductCandidate {
  providerId: ProviderId;
  providerProductId: string;
  providerOfferId?: string;
  canonicalProductHints?: {
    shopifyUpid?: string;
    gtin?: string[];
    upc?: string[];
    ean?: string[];
    mpn?: string[];
    brand?: string;
    model?: string;
  };
  title: string;
  /** Plain-text description, HTML stripped (see `search/attributes.ts`). */
  description?: string;
  brand?: string;
  /** Label/value properties parsed from the description (e.g. Mop Type: Roller). */
  specifications?: ProductSpec[];
  /** Slug-keyed view of `specifications`, plus the resolved brand. */
  attributes?: ProductAttributes;
  /** Feature tags derived from the specs (e.g. "Roller Mop"). */
  features?: string[];
  categoryPath?: string[];
  imageUrls?: string[];
  productUrl?: string;
  price?: Money;
  listPrice?: Money;
  condition?: 'new' | 'used' | 'refurbished' | 'open_box' | 'unknown';
  availability?: 'in_stock' | 'out_of_stock' | 'limited' | 'unknown';
  /** Average product rating as reported by the provider (typically 0–5). */
  rating?: number;
  /** Number of product reviews. */
  reviewCount?: number;
  variants?: ProviderVariantCandidate[];
  fulfillment?: {
    shippingSupported?: boolean;
    shippingEstimate?: string;
    /** Merchant-stated delivery window in days, when the provider exposes one. */
    shippingMinDays?: number;
    shippingMaxDays?: number;
    /** Country the item ships from (ISO alpha-2), when the merchant states it. */
    originCountry?: string;
    /** Cheapest known shipping option in major units (0 = free). Absent when the provider reports no usable rate. */
    shippingCost?: Money;
    pickupSupported?: boolean;
    pickupLocation?: string;
  };
  seller?: {
    id?: string;
    name?: string;
    type?: 'retailer' | 'marketplace_seller' | 'unknown';
    rating?: number;
    ratingCount?: number;
    /** Merchant storefront domain (e.g. "shop.myshopify.com"), when known. */
    domain?: string;
  };
  returnPolicy?: {
    summary?: string;
    returnWindowDays?: number;
  };
  rawFieldAvailability: Record<string, boolean>;
  sourceSearches: string[];
}

export interface ProviderSearchResult {
  providerId: ProviderId;
  query: string;
  products: ProviderProductCandidate[];
  warnings: string[];
  partial: boolean;
  /**
   * Set when the retailer could not be reached at all, as opposed to being
   * reached and returning no matches. Reported to the shopper rather than
   * silently dropping the retailer from the result set.
   */
  unavailable?: ProviderUnavailability;
  metadata: {
    receivedAt: string;
    latencyMs: number;
    resultCount: number;
    appliedFilters: string[];
    unsupportedFilters: string[];
  };
}

/** Why a retailer produced no candidates this request. */
export type { ProviderUnavailabilityKind };

// ── Retailer search provider interface ────────────────────────────────

export interface RetailerSearchProvider {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  search(request: ProviderSearchRequest): Promise<ProviderSearchResult>;
  getProductDetails?(input: {
    requestId: string;
    providerProductId: string;
    providerOfferId?: string;
    destination?: { country: string; postalCode?: string };
    signal?: AbortSignal;
  }): Promise<ProviderProductCandidate | null>;
  lookupByIdentifiers?(input: {
    requestId: string;
    identifiers: { gtin?: string; upc?: string; ean?: string; mpn?: string; brand?: string; model?: string };
    signal?: AbortSignal;
  }): Promise<ProviderProductCandidate[]>;
}

// ── Search plan (model-generated or fallback) ──────────────────────────

export interface SearchPlan {
  version: '1';
  canonicalIntent: string;
  searches: Array<{
    query: string;
    purpose: 'broad' | 'feature' | 'alternative' | 'brand';
  }>;
  sourceStrategy: {
    preferredProviders?: ProviderId[];
    excludedProviders?: ProviderId[];
    searchMode: 'all_eligible' | 'preferred_only';
  };
  hardFilters: {
    maxPrice?: number;
    minPrice?: number;
    currency?: string;
    shipsTo?: { country: string; postalCode?: string };
    categoryHints?: string[];
    requiredFeatures?: string[];
    exclusions?: string[];
    excludedBrands?: string[];
    preferredBrands?: string[];
    availabilityRequired?: boolean;
    allowedConditions?: Array<'new' | 'used' | 'refurbished' | 'open_box'>;
    /** Exact identifier (UPC/GTIN/ISBN/SKU/model) requested by the shopper. */
    identifier?: string;
  };
  ranking: Array<{
    criterion:
      | 'price'
      | 'featureMatch'
      | 'availability'
      | 'shipping'
      | 'pickup'
      | 'seller'
      | 'retailer'
      | 'brandPreference'
      | 'variantFit'
      | 'condition'
      | 'preferenceFit';
    weight: number;
  }>;
  clarification?: {
    required: boolean;
    field:
      | 'budget'
      | 'destination'
      | 'category'
      | 'useCase'
      | 'size'
      | 'compatibility'
      | 'condition'
      | 'other';
    question: string;
    reason: string;
  };
  confidence: number;
}

// ── Shopper preferences (passed from frontend) ─────────────────────────

export interface ShopperPreferences {
  budget?: { max?: number; min?: number; currency?: string };
  priorities?: string[];
  excludedBrands?: string[];
  preferredBrands?: string[];
  includedProviders?: ProviderId[];
  excludedProviders?: ProviderId[];
  allowedConditions?: Array<'new' | 'used' | 'refurbished' | 'open_box'>;
  maxResults?: number;
  strictness?: 'strict' | 'balanced';
  /**
   * Minimum number of results to reserve for each retailer that returned a
   * matching product.
   *
   * Ranking is price-led, so a marketplace with a deep catalogue of cheap
   * listings can fill the whole result window while a retailer whose products
   * are a few cents dearer never appears at all — measured: Best Buy supplied
   * 27 matching products for "gaming headset microphone" and none of them made
   * the first 48. Reserving slots keeps a federated search federated: each
   * retailer's best match is promoted into the window, and the remaining slots
   * stay in rank order. 0 (the default) leaves ranking untouched.
   */
  providerCoverage?: number;
  /**
   * Learned product types (taxonomy ids from search/product-type.ts) and price
   * bands, derived on-device by lib/learning.ts. They are a bounded additive
   * nudge in the ranker, never a filter: an unfamiliar type is not hidden, it
   * just does not get the bonus.
   */
  preferredProductTypes?: string[];
  preferredPriceBands?: string[];
  /**
   * Signed shopper taste vector (see lib/taste/ledger.ts). Explicit thumbs up /
   * down plus the on-device profile, already folded and saturated on the client.
   * Same contract as the preferred lists: a bounded additive nudge, never a
   * filter — except that a downvoted product loses its place entirely, because
   * that is the one thing a shopper explicitly asked for.
   */
  taste?: TasteVector;
}

// ── Canonical product (cross-retailer entity-resolved) ─────────────────

export interface NormalizedOffer {
  offerId: string;
  providerId: ProviderId;
  providerProductId: string;
  providerOfferId?: string;
  productUrl?: string;
  title: string;
  /** Plain-text description carried from the provider (HTML stripped). */
  description?: string;
  /** Label/value properties parsed from the description or published by the provider. */
  specifications?: ProductSpec[];
  /** Slug-keyed view of `specifications`, plus the resolved brand. */
  attributes?: ProductAttributes;
  /** Feature tags derived from the specs (e.g. "Roller Mop"). */
  features?: string[];
  condition: 'new' | 'used' | 'refurbished' | 'open_box' | 'unknown';
  /** Category path as reported by the provider (leaf last). Drives the category facet. */
  categoryPath?: string[];
  /** Normalized identity hints carried over from the provider candidate (first values only). Drives entity resolution. */
  identityHints?: {
    shopifyUpid?: string;
    gtin?: string;
    upc?: string;
    ean?: string;
    mpn?: string;
    brand?: string;
    model?: string;
  };
  comparableVariant?: {
    id?: string;
    selectedOptions: Array<{ name: string; value: string }>;
    comparability: 'equivalent' | 'different_variant' | 'unknown';
  };

  imageUrls?: string[];

  /** Distinct buyable variations (colour, size, …) when the provider reports them. */
  variants?: ProviderVariantCandidate[];

  price?: Money;
  listPrice?: Money;
  availability?: 'in_stock' | 'out_of_stock' | 'limited' | 'unknown';
  /** Average product rating as reported by the provider (typically 0–5). */
  rating?: number;
  /** Number of product reviews. */
  reviewCount?: number;
  fulfillment?: {
    shippingSupported?: boolean;
    shippingEstimate?: string;
    /** Merchant-stated delivery window in days, when the provider exposes one. */
    shippingMinDays?: number;
    shippingMaxDays?: number;
    /** Country the item ships from (ISO alpha-2), when the merchant states it. */
    originCountry?: string;
    /** Cheapest known shipping option in major units (0 = free). Absent when the provider reports no usable rate. */
    shippingCost?: Money;
    pickupSupported?: boolean;
    pickupLocation?: string;
  };
  seller?: {
    id?: string;
    name?: string;
    type?: 'retailer' | 'marketplace_seller' | 'unknown';
    rating?: number;
    ratingCount?: number;
    /** Merchant storefront domain (e.g. "shop.myshopify.com"), when known. */
    domain?: string;
  };
  returnPolicy?: {
    summary?: string;
    returnWindowDays?: number;
  };
  evidence: {
    fieldsProvided: string[];
    sourceSearches: string[];
  };
  uncertaintyFlags: string[];
}

export interface CanonicalProduct {
  canonicalId: string;
  identity: {
    gtin?: string;
    upc?: string;
    ean?: string;
    mpn?: string;
    brand?: string;
    model?: string;
    title: string;
    confidence: 'high' | 'medium' | 'low';
    matchMethod:
      | 'shopify_upid'
      | 'gtin'
      | 'upc'
      | 'ean'
      | 'mpn_brand_model'
      | 'normalized_title'
      | 'unmatched';
  };
  title: string;
  description?: string;
  brand?: string;
  category?: string;
  /** Merged label/value properties across offers, primary offer first. */
  specifications?: ProductSpec[];
  /** Slug-keyed view of `specifications`, plus the resolved brand. */
  attributes?: ProductAttributes;
  /** Feature tags across offers, deduplicated in offer order. */
  features?: string[];
  /** Best available product rating across offers (from the most-reviewed offer). */
  rating?: number;
  /** Highest review count across offers. */
  reviewCount?: number;
  imageUrls?: string[];
  /** Merged variants across offers, primary offer first, deduped per provider. */
  variants?: ProviderVariantCandidate[];
  offers: NormalizedOffer[];
  sourceProviders: ProviderId[];
  sourceSearches: string[];
  matchedFeatures: string[];
  missingData: string[];
  warnings: string[];
}

// ── Ranking types ──────────────────────────────────────────────────────

export interface RankedOffer {
  offer: NormalizedOffer;
  offerScore: number;
  /** Omitted from API responses to keep payloads lean — internal to ranking. */
  scoreBreakdown?: Array<{
    criterion: string;
    rawValue?: number | string | boolean;
    weightedContribution: number;
    reason: string;
  }>;
  reasonsToChoose: string[];
  tradeoffs: string[];
  uncertaintyFlags: string[];
}

export interface RankedProduct {
  product: CanonicalProduct;
  rank: number;
  productScore: number;
  /**
   * 0..1 relevance of the product to the shopper's query (see
   * `search/relevance.ts`). 1 when the query carries no identity signal.
   * The UI sorts on it before the shopper's chosen ordering so an exact model
   * match cannot be buried under a high-review-count relative.
   */
  relevanceScore?: number;
  bestOffer?: RankedOffer;
  alternateOffers: RankedOffer[];
  /** Omitted from API responses to keep payloads lean — internal to ranking. */
  scoreBreakdown?: Array<{
    criterion: string;
    rawValue?: number | string | boolean;
    weightedContribution: number;
    reason: string;
  }>;
  reasonsToChoose: string[];
  tradeoffs: string[];
  uncertaintyFlags: string[];
}

// ── API request / response ─────────────────────────────────────────────

/** Client-selected ordering, applied server-side before the result cap. */
export type SearchSort =
  | 'relevance'
  | 'most-popular'
  | 'price-asc'
  | 'price-desc'
  | 'rating-desc';

export interface SearchRequest {
  query: string;
  destination?: { country: string; postalCode?: string };
  preferences?: ShopperPreferences;
  candidatePlan?: SearchPlan;
  /**
   * Who produced `candidatePlan`. Server-internal: the gift feature builds
   * plans deterministically and must not be reported as model-planned.
   * Defaults to 'webllm' for backward compatibility with the browser client.
   */
  candidatePlanSource?: 'webllm' | 'gift';
  /**
   * Listings collected in the user's own browser (Back Market) and
   * uploaded for this request. Merged as pre-supplied provider results and
   * then ranked by the same server-side pipeline as every other provider.
   */
  browserResults?: BrowserResults;
  /**
   * Ordering for the returned result set. Applied before `maxResults` is
   * sliced so the requested order determines which items survive the cap.
   * Defaults to the server's relevance ranking.
   */
  sort?: SearchSort;
  /**
   * Stores the shopper narrowed to in the Stores filter (see
   * `searchRequestSchema.merchantScope`). A retailer that can scope its own
   * catalog uses it to ask for that store's listings instead of filtering a
   * page that never contained them; every other provider ignores it.
   */
  merchantScope?: string[];
}

export interface SearchMetadata {
  plannerSource: 'webllm' | 'fallback' | 'none' | 'gift';
  plannerModelId?: string;
  planConfidence?: number;
  /** True when this response was served from the result cache (timingMs reflects the original computation). */
  cacheHit?: boolean;
  providersSearched: ProviderId[];
  providersFailed: Array<{ providerId: ProviderId; errorType: string }>;
  /**
   * Retailers that could not be searched at all this request, with a
   * shopper-facing reason. Lets the UI explain a missing retailer instead of
   * silently returning a shorter list.
   */
  providersUnavailable: Array<{
    providerId: ProviderId;
    kind: ProviderUnavailabilityKind;
    detail: string;
  }>;
  totalCandidates: number;
  entityResolutionCounts: {
    highConfidence: number;
    mediumConfidence: number;
    lowConfidence: number;
    unmatched: number;
  };
  filtersApplied: string[];
  timingMs: {
    planning: number;
    search: number;
    entityResolution: number;
    ranking: number;
    total: number;
  };
}

export type SearchStatus =
  | 'clarification_required'
  | 'results'
  | 'partial_results'
  | 'no_results'
  | 'error';

export interface SearchApiResponse {
  status: SearchStatus;
  query: string;
  results?: RankedProduct[];
  clarification?: {
    field: string;
    question: string;
    reason: string;
  };
  suggestionForNoResults?: string[];
  metadata: SearchMetadata;
  error?: string;
}

// ── WebLLM types (for browser-side integration) ────────────────────────

export interface LocalPlannerInput {
  query: string;
  preferences?: ShopperPreferences;
  availableProviders: ProviderId[];
}

export interface ResultExplanationInput {
  canonicalIntent: string;
  products: RankedProduct[];
  metadata: SearchMetadata;
}

export interface SearchExplanation {
  summary: string;
  perProduct: string[];
  caveats: string[];
}
