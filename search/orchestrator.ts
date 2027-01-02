// ── Search orchestrator ─────────────────────────────────────────────────
//
// Coordinates the full search pipeline:
//   plan → provider search → normalize → entity resolve → filter → rank
//
// Two entry points share the pipeline stages:
// - executeSearch: single final response (checks the result cache first).
// - executeSearchStream: emits per-provider progress + partial ranked
//   snapshots, then the same final response a batched call would return.

import type {
  SearchPlan,
  SearchRequest,
  SearchApiResponse,
  SearchMetadata,
  SearchStatus,
  SearchSort,
  ShopperPreferences,
  ProviderId,
  RankedProduct,
  CanonicalProduct,
  NormalizedOffer,
  ProviderSearchResult,
} from './types';
import { validatePlan } from './schemas';
import { providerConstraintsFromPlan } from '@/lib/queryPlanner/adapter';
import { createFallbackPlan, resolveEligibleProviders, withCategoryIntent } from './planner';
import { getProvider, getAvailableProviders, isServerProviderId } from './providers/adapter';
import {
  BROWSER_PROVIDER_IDS,
  isBrowserOnlyProvider,
  isBrowserProvider,
  toProviderSearchResults,
} from './browser-providers';
import type { BrowserProviderId } from './browser-providers';
import { getCapabilities } from './providers/capabilities';
import { normalizeProviderResults } from './normalize';
import { resolveEntities } from './entity-resolution';
import { computeOfferComparability } from './offer-normalize';
import { filterImplausibleOffers } from './price-plausibility';
import { applyHardFilters } from './filter';
import { normalizeCountryCode } from './shipping';
import { rankProducts, toWireResults } from './ranker';
import { createTelemetry } from './telemetry';
import { buildSearchCacheKey, defaultSearchCache } from './cache';
import { mapWithConcurrency } from './concurrency';
import { enrichRankedProductImages } from './image-enrichment';
import { ClarificationRequiredError, AllProvidersFailedError } from './errors';
import { orderByPopularity } from '@/lib/popularity';

// ── Configuration ──────────────────────────────────────────────────────

const CONFIG = {
  maxProviderQueries: parseInt(process.env.SEARCH_MAX_PROVIDER_QUERIES || '5', 10),
  maxConcurrency: parseInt(process.env.SEARCH_MAX_CONCURRENCY || '4', 10),
  maxEnrichmentProducts: parseInt(process.env.SEARCH_MAX_ENRICHMENT_PRODUCTS || '40', 10),
  imageEnrichmentConcurrency: 8,
  imageFetchTimeoutMs: 2000,
  imageEnrichmentBudgetMs: 3500,
  searchTimeoutMs: parseInt(process.env.SEARCH_TIMEOUT_MS || '20000', 10),
  providerTimeoutMs: parseInt(process.env.PROVIDER_TOOL_TIMEOUT_MS || '8000', 10),
  clarificationThreshold: parseFloat(process.env.PLANNER_CLARIFICATION_THRESHOLD || '0.55'),
  partialSnapshotSize: parseInt(process.env.SEARCH_PARTIAL_SNAPSHOT_SIZE || '12', 10),
};

// ── Shared pipeline stages ─────────────────────────────────────────────

type Telemetry = ReturnType<typeof createTelemetry>;

interface PreparedSearch {
  plan: SearchPlan;
  plannerSource: 'webllm' | 'fallback' | 'none' | 'gift';
  eligibleProviders: ProviderId[];
  queryVariants: SearchPlan['searches'];
}

type PrepareOutcome = { early: SearchApiResponse } | ({ early?: undefined } & PreparedSearch);

/**
 * Steps 1–4: provider availability → planning → clarification gate →
 * eligible providers. Returns either an early response or the prepared plan.
 */
function prepareSearch(
  request: SearchRequest,
  telemetry: Telemetry,
  timing: SearchMetadata['timingMs']
): PrepareOutcome {
  const availableProviders = getAvailableProviders(
    BROWSER_PROVIDER_IDS.filter(
      (id) => request.browserResults?.providers[id] !== undefined
    )
  );
  if (availableProviders.length === 0) {
    return {
      early: {
        status: 'error',
        query: request.query,
        metadata: buildMetadata(telemetry, timing, [], [], 0, { highConfidence: 0, mediumConfidence: 0, lowConfidence: 0, unmatched: 0 }, []),
        error: 'No retailer providers are configured. Set up API credentials in environment variables.',
      },
    };
  }

  const planStart = performance.now();
  let plan: SearchPlan;
  let plannerSource: 'webllm' | 'fallback' | 'none' | 'gift' = 'fallback';

  if (request.candidatePlan) {
    const validation = validatePlan(request.candidatePlan);
    if (validation.valid) {
      // A model-generated plan has no knowledge of the deterministic category
      // disambiguation rules; merge them in (existing values win).
      plan = withCategoryIntent(validation.plan, request.query);
      plannerSource = request.candidatePlanSource ?? 'webllm';
    } else {
      // Candidate plan failed validation — use fallback
      telemetry.log('plan_validation_failed', {
        errors: validation.errors,
        query: request.query.slice(0, 100),
      });
      plan = createFallbackPlan(request.query, availableProviders, request.preferences);
      plannerSource = 'fallback';
    }
  } else {
    // No candidate plan — use deterministic fallback
    plan = createFallbackPlan(request.query, availableProviders, request.preferences);
    plannerSource = 'none';
  }
  timing.planning = Math.round(performance.now() - planStart);

  // The destination travels in the request, not in the model-generated plan.
  // Pin it onto the hard filters so both provider queries (Shopify's
  // `ships_to`) and the origin check in `applyHardFilters` see the same
  // locality.
  if (request.destination) {
    const country =
      normalizeCountryCode(request.destination.country) ??
      request.destination.country.toUpperCase();
    plan = {
      ...plan,
      hardFilters: {
        ...plan.hardFilters,
        shipsTo: { ...request.destination, country },
      },
    };
  }

  if (
    plan.clarification?.required &&
    plan.confidence < CONFIG.clarificationThreshold
  ) {
    return {
      early: {
        status: 'clarification_required',
        query: request.query,
        clarification: {
          field: plan.clarification.field,
          question: plan.clarification.question,
          reason: plan.clarification.reason,
        },
        metadata: buildMetadata(telemetry, timing, [], [], timing.planning, { highConfidence: 0, mediumConfidence: 0, lowConfidence: 0, unmatched: 0 }, []),
      },
    };
  }

  const eligibleProviders = resolveEligibleProviders(
    plan,
    request.preferences,
    availableProviders
  );

  if (eligibleProviders.length === 0) {
    return {
      early: {
        status: 'error',
        query: request.query,
        metadata: buildMetadata(telemetry, timing, [], [], timing.planning, { highConfidence: 0, mediumConfidence: 0, lowConfidence: 0, unmatched: 0 }, []),
        error: 'No eligible providers available after filtering.',
      },
    };
  }

  return {
    plan,
    plannerSource,
    eligibleProviders,
    queryVariants: plan.searches.slice(0, CONFIG.maxProviderQueries),
  };
}

export type ProviderOutcome =
  | { ok: true; providerId: ProviderId; results: ProviderSearchResult[] }
  | { ok: false; providerId: ProviderId; error: unknown };

function partialResult(
  providerId: ProviderId,
  query: string,
  error: unknown
): ProviderSearchResult {
  return {
    providerId,
    query,
    products: [],
    warnings: [error instanceof Error ? error.message : 'Unknown error'],
    partial: true,
    unavailable: {
      kind: 'network_error',
      detail: 'This retailer did not respond in time. Try again in a moment.',
    },
    metadata: {
      receivedAt: new Date().toISOString(),
      latencyMs: 0,
      resultCount: 0,
      appliedFilters: [],
      unsupportedFilters: [],
    },
  };
}

/**
 * Step 5: fan out to providers with bounded concurrency — outer limit over
 * providers (SEARCH_MAX_CONCURRENCY), inner limit per provider from its
 * declared maxConcurrentRequests capability. Variant-level failures become
 * partial results; a provider-level throw becomes a failed outcome.
 */
async function searchProviders(
  eligibleProviders: ProviderId[],
  queryVariants: SearchPlan['searches'],
  plan: SearchPlan,
  telemetry: Telemetry,
  browserResults?: Partial<Record<BrowserProviderId, ProviderSearchResult>>,
  onProviderDone?: (outcome: ProviderOutcome) => void,
  /** Stores the shopper narrowed to; only a store-scoped catalog uses it. */
  merchantScope?: string[]
): Promise<ProviderOutcome[]> {
  return mapWithConcurrency(
    eligibleProviders,
    CONFIG.maxConcurrency,
    async (providerId) => {
      let outcome: ProviderOutcome;

      // Browser-collected listings arrive pre-fetched. When present they are
      // authoritative — never re-fetch them server-side.
      const supplied = isBrowserProvider(providerId)
        ? browserResults?.[providerId]
        : undefined;
      if (supplied) {
        outcome = { ok: true, providerId, results: [supplied] };
        onProviderDone?.(outcome);
        return outcome;
      }

      // Deals-only sources (Slickdeals) are never queried for products: they
      // belong to /api/deals, and have no search adapter to call.
      if (!isServerProviderId(providerId)) {
        outcome = {
          ok: false,
          providerId,
          error: new Error(`${providerId} has no product-search adapter`),
        };
        onProviderDone?.(outcome);
        return outcome;
      }

      // Back Market has no server adapter at all.
      if (isBrowserOnlyProvider(providerId)) {
        outcome = {
          ok: false,
          providerId,
          error: new Error('No browser results were supplied for this provider'),
        };
        onProviderDone?.(outcome);
        return outcome;
      }

      try {
        const provider = getProvider(providerId);
        const results = await mapWithConcurrency(
          queryVariants,
          provider.capabilities.maxConcurrentRequests,
          async (search) => {
            try {
              const constraints = providerConstraintsFromPlan(plan);
              return await withTimeout(
                provider.search({
                  requestId: telemetry.requestId,
                  query: search.query,
                  categoryHints: plan.hardFilters.categoryHints,
                  preferredBrands: plan.hardFilters.preferredBrands,
                  excludedBrands: plan.hardFilters.excludedBrands,
                  minPrice: plan.hardFilters.minPrice !== undefined
                    ? { amount: plan.hardFilters.minPrice, currency: plan.hardFilters.currency || 'USD' }
                    : undefined,
                  maxPrice: plan.hardFilters.maxPrice !== undefined
                    ? { amount: plan.hardFilters.maxPrice, currency: plan.hardFilters.currency || 'USD' }
                    : undefined,
                  destination: plan.hardFilters.shipsTo,
                  availabilityRequired: plan.hardFilters.availabilityRequired,
                  ...constraints,
                  resultLimit: Math.min(50, provider.capabilities.maxResultsPerQuery),
                  ...(merchantScope?.length ? { merchantScope } : {}),
                }),
                CONFIG.providerTimeoutMs
              );
            } catch (error) {
              telemetry.error(providerId, error);
              return partialResult(providerId, search.query, error);
            }
          }
        );
        outcome = { ok: true, providerId, results };
      } catch (error) {
        outcome = { ok: false, providerId, error };
      }
      onProviderDone?.(outcome);
      return outcome;
    }
  );
}

interface AggregatedOutcomes {
  providerSearched: ProviderId[];
  providerFailed: Array<{ providerId: ProviderId; errorType: string }>;
  providersUnavailable: SearchMetadata['providersUnavailable'];
  allOffers: NormalizedOffer[];
  allWarnings: string[];
  hasPartial: boolean;
}

/** Step 6: normalize provider results into a flat offer list. */
function aggregateOutcomes(
  outcomes: ProviderOutcome[],
  eligibleProviders: ProviderId[],
  telemetry: Telemetry
): AggregatedOutcomes {
  const providerSearched: ProviderId[] = [];
  const providerFailed: Array<{ providerId: ProviderId; errorType: string }> = [];
  const providersUnavailable: SearchMetadata['providersUnavailable'] = [];
  const allOffers: NormalizedOffer[] = [];
  const allWarnings: string[] = [];
  let hasPartial = false;

  for (let i = 0; i < eligibleProviders.length; i++) {
    const providerId = eligibleProviders[i];
    const outcome = outcomes[i];

    if (outcome.ok) {
      providerSearched.push(providerId);
      for (const searchResult of outcome.results) {
        const normalized = normalizeProviderResults(
          searchResult.products,
          searchResult.query
        );
        allOffers.push(...normalized);

        // A retailer that could not be reached at all is reported separately
        // from one that was reached and simply had no matches.
        if (searchResult.unavailable) {
          providersUnavailable.push({
            providerId,
            kind: searchResult.unavailable.kind,
            detail: searchResult.unavailable.detail,
          });
          hasPartial = true;
        }

        if (searchResult.partial) {
          hasPartial = true;
          allWarnings.push(...searchResult.warnings);
        }
      }
    } else {
      hasPartial = true;
      providerFailed.push({
        providerId,
        errorType: (outcome.error as Error | undefined)?.name || 'UnknownError',
      });
      telemetry.error(providerId, outcome.error);
    }
  }

  return { providerSearched, providerFailed, providersUnavailable, allOffers, allWarnings, hasPartial };
}

export interface AssembledRanking {
  ranked: RankedProduct[];
  canonicalProducts: CanonicalProduct[];
  filteredCount: number;
  filterReasons: string[];
  entityCounts: SearchMetadata['entityResolutionCounts'];
  timingER: number;
  timingRank: number;
}

/**
 * Apply the client-requested ordering to the ranked list and renumber ranks
 * to match display position. `relevance`/undefined keeps the server ranking.
 * Applied BEFORE the result cap so the requested order decides which items
 * survive truncation (otherwise a relevance-ranked, price-heavy top slice can
 * drop an entire provider before the client ever sees it).
 */
/**
 * Relevance tiers used to keep a shopper's chosen ordering honest.
 *
 * "Most Popular" means "most popular among the products I asked for", not
 * "most reviewed of whatever the retailers returned": sorting 5,900-review
 * accessories to the top of a specific-model query is exactly the failure this
 * tier prevents. Within a tier the requested ordering is honoured untouched.
 */
function relevanceTier(product: RankedProduct): number {
  const score = product.relevanceScore ?? 1;
  if (score >= 0.999) return 2;
  if (score >= 0.5) return 1;
  return 0;
}

function sortRanked(ranked: RankedProduct[], sort: SearchSort | undefined): RankedProduct[] {
  if (!sort || sort === 'relevance') return ranked;

  const price = (r: RankedProduct) => r.bestOffer?.offer.price?.amount;
  const reviews = (r: RankedProduct) => r.product.reviewCount ?? -1;
  const rating = (r: RankedProduct) => r.product.rating ?? -1;

  // Most-popular keeps the relevance tiers, but inside a tier it cannot treat
  // a missing review count as "fewer reviews than everything else": external
  // merchant offers rarely publish one and would all land below the last
  // reviewed accessory. Weave them through the reviewed ordering instead.
  if (sort === 'most-popular') {
    const byTier = new Map<number, RankedProduct[]>();
    for (const product of ranked) {
      const tier = relevanceTier(product);
      const group = byTier.get(tier);
      if (group) group.push(product);
      else byTier.set(tier, [product]);
    }

    const sorted: RankedProduct[] = [];
    for (const tier of [2, 1, 0]) {
      const group = byTier.get(tier);
      if (!group) continue;
      sorted.push(
        ...orderByPopularity(group, (product) => ({
          reviewCount: product.product.reviewCount,
          rating: product.product.rating,
        }))
      );
    }
    return sorted.map((r, index) => ({ ...r, rank: index + 1 }));
  }

  // An explicit price/rating order is global: the shopper asked for "cheapest
  // first", so a low-relevance cheap listing must not stay pinned below a
  // higher-relevance dearer one. Relevance tiers are only for most-popular
  // (handled above), where "the products I asked for" still bounds the sort.
  const comparePrice = (a: RankedProduct, b: RankedProduct, descending: boolean) => {
    const pa = price(a);
    const pb = price(b);
    // A listing with no published price goes to the end in both directions —
    // never treated as $0 or as infinitely expensive.
    if (pa === undefined && pb === undefined) return 0;
    if (pa === undefined) return 1;
    if (pb === undefined) return -1;
    return descending ? pb - pa : pa - pb;
  };

  const sorted = [...ranked].sort((a, b) => {
    switch (sort) {
      case 'price-asc':
        return comparePrice(a, b, false);
      case 'price-desc':
        return comparePrice(a, b, true);
      case 'rating-desc': {
        const byRating = rating(b) - rating(a);
        return byRating !== 0 ? byRating : reviews(b) - reviews(a);
      }
      default:
        return 0;
    }
  });

  return sorted.map((r, index) => ({ ...r, rank: index + 1 }));
}

/**
 * Steps 7–9: comparability → entity resolution → hard filtering → ranking.
 * Pure over its inputs (does not mutate allOffers), so it serves both the
 * final assembly and streaming partial snapshots.
 */
export function assembleRanked(
  allOffers: NormalizedOffer[],
  plan: SearchPlan,
  preferences: ShopperPreferences | undefined,
  maxResults: number,
  sort?: SearchSort
): AssembledRanking {
  const erStart = performance.now();

  // Compute offer comparability first
  const comparable = computeOfferComparability(allOffers);

  // Resolve entities, then drop external Shopify asks that look like a
  // monthly financing payment rather than the product's total price.
  const resolvedProducts = resolveEntities(comparable);
  const canonicalProducts = filterImplausibleOffers(resolvedProducts);
  const entityCounts = countEntityConfidence(canonicalProducts);
  const timingER = Math.round(performance.now() - erStart);

  // Hard filtering
  const filteredProducts: CanonicalProduct[] = [];
  const filterReasons: string[] = [];

  for (const product of canonicalProducts) {
    const filterResult = applyHardFilters(product, plan, preferences);
    if (filterResult.passed) {
      filteredProducts.push(product);
    } else if (filterResult.reason) {
      filterReasons.push(filterResult.reason);
    }
  }

  // Ranking
  const rankStart = performance.now();
  const ranked = rankProducts(filteredProducts, plan, preferences);
  const timingRank = Math.round(performance.now() - rankStart);

  // Apply the requested ordering, then reserve retailer coverage, then limit
  // (client paginates locally).
  const ordered = sortRanked(ranked, sort);
  // Retailer coverage reshuffles the window to make room for a store the
  // relevance order cut off. Under an explicit ordering that would break the
  // promise ("price: low to high" with a promoted expensive tail), so coverage
  // only applies when the caller kept relevance.
  const coverageOrdering =
    sort === undefined || sort === 'relevance' ? (preferences?.providerCoverage ?? 0) : 0;
  const windowed = ensureProviderCoverage(ordered, maxResults, coverageOrdering);
  const topResults = toWireResults(windowed);

  return {
    ranked: topResults,
    canonicalProducts,
    filteredCount: filteredProducts.length,
    filterReasons,
    entityCounts,
    timingER,
    timingRank,
  };
}

// ── Main orchestrator (batched) ──────────────────────────────────────────

/** Provider that would be shown for a ranked result. */
function resultProvider(result: RankedProduct): string | undefined {
  return result.bestOffer?.offer.providerId;
}

/**
 * Keep every retailer that matched inside the result window.
 *
 * Ranking is price-led, so marketplaces with deep catalogues of cheap
 * listings fill the window and a retailer whose products are marginally
 * dearer disappears. Measured: for "gaming headset microphone" Best Buy had
 * 27 ranked products and none of them reached the first 48; raising the window
 * to 200 surfaced 21 of them.
 *
 * This promotes each retailer's best `perProvider` results into the window by
 * replacing tail items belonging to retailers that are already over their
 * quota, so the ordering stays otherwise untouched and the window keeps its
 * size. It never fabricates a result: only products the search already ranked
 * can be promoted.
 */
export function ensureProviderCoverage(
  results: RankedProduct[],
  limit: number,
  perProvider: number
): RankedProduct[] {
  if (perProvider <= 0 || limit <= 0) return results.slice(0, limit);

  const window = results.slice(0, limit);
  if (window.length < limit) return window;

  const used = new Set(window.map(result => result.product.canonicalId));
  const counts = new Map<string, number>();
  for (const result of window) {
    const provider = resultProvider(result);
    if (!provider) continue;
    counts.set(provider, (counts.get(provider) ?? 0) + 1);
  }

  // Retailers in the order they first appear in the ranking.
  const providers: string[] = [];
  for (const result of results) {
    const provider = resultProvider(result);
    if (provider && !providers.includes(provider)) providers.push(provider);
  }

  for (const provider of providers) {
    const own = results.filter(result => resultProvider(result) === provider);
    for (const candidate of own.slice(0, perProvider)) {
      if (used.has(candidate.product.canonicalId)) continue;

      let victimIndex = -1;
      for (let index = window.length - 1; index >= 0; index -= 1) {
        const victim = window[index]!;
        const victimProvider = resultProvider(victim);
        if (!victimProvider) continue;
        if ((counts.get(victimProvider) ?? 0) <= perProvider) continue;
        victimIndex = index;
        break;
      }
      if (victimIndex < 0) break;

      const victim = window[victimIndex]!;
      const victimProvider = resultProvider(victim)!;
      counts.set(victimProvider, (counts.get(victimProvider) ?? 1) - 1);
      used.delete(victim.product.canonicalId);

      window[victimIndex] = candidate;
      used.add(candidate.product.canonicalId);
      counts.set(provider, (counts.get(provider) ?? 0) + 1);
    }
  }

  return window;
}

function emptyTiming(): SearchMetadata['timingMs'] {
  return {
    planning: 0,
    search: 0,
    entityResolution: 0,
    ranking: 0,
    total: 0,
  };
}

export async function executeSearch(request: SearchRequest): Promise<SearchApiResponse> {
  const telemetry = createTelemetry();
  const timing = emptyTiming();
  const overallStart = performance.now();

  // Result cache fast-path (only cacheable statuses are ever stored).
  const cacheKey = buildSearchCacheKey(request);
  const cached = defaultSearchCache.get(cacheKey);
  if (cached) {
    return { ...cached, metadata: { ...cached.metadata, cacheHit: true } };
  }

  const prepared = prepareSearch(request, telemetry, timing);
  if ('early' in prepared && prepared.early) return prepared.early;
  const { plan, eligibleProviders, queryVariants } = prepared as PreparedSearch;

  const searchStart = performance.now();
  const browserResults = request.browserResults
    ? toProviderSearchResults(request.browserResults)
    : undefined;
  const outcomes = await searchProviders(
    eligibleProviders,
    queryVariants,
    plan,
    telemetry,
    browserResults,
    undefined,
    request.merchantScope
  );
  timing.search = Math.round(performance.now() - searchStart);

  const { providerSearched, providerFailed, providersUnavailable, allOffers } = aggregateOutcomes(
    outcomes,
    eligibleProviders,
    telemetry
  );

  // If EVERY provider failed, return error
  if (allOffers.length === 0 && providerFailed.length === eligibleProviders.length) {
    return {
      status: 'error',
      query: request.query,
      metadata: buildMetadata(telemetry, timing, providerSearched, providerFailed, allOffers.length, { highConfidence: 0, mediumConfidence: 0, lowConfidence: 0, unmatched: 0 }, [], providersUnavailable),
      error: 'All retailer providers failed to return results. Please try again later.',
    };
  }

  const assembled = assembleRanked(
    allOffers,
    plan,
    request.preferences,
    request.preferences?.maxResults || 50,
    request.sort
  );
  timing.entityResolution = assembled.timingER;
  timing.ranking = assembled.timingRank;

  // Some external-brand catalog rows arrive with no media; fill the visible
  // window from the merchant's own page before caching and returning it.
  await enrichRankedProductImages(assembled.ranked, {
    limit: CONFIG.maxEnrichmentProducts,
    concurrency: CONFIG.imageEnrichmentConcurrency,
    timeoutMs: CONFIG.imageFetchTimeoutMs,
    budgetMs: CONFIG.imageEnrichmentBudgetMs,
  });

  // If every product was filtered out
  if (assembled.filteredCount === 0 && assembled.canonicalProducts.length > 0) {
    const response: SearchApiResponse = {
      status: 'no_results',
      query: request.query,
      suggestionForNoResults: generateRelaxationSuggestions(plan, assembled.filterReasons),
      metadata: buildMetadata(telemetry, timing, providerSearched, providerFailed, allOffers.length, assembled.entityCounts, ['price', 'condition', 'availability', 'brand'], providersUnavailable),
    };
    defaultSearchCache.set(cacheKey, response);
    return response;
  }

  timing.total = Math.round(performance.now() - overallStart);

  let status: SearchStatus = 'results';
  if (aggregateHasPartial(outcomes)) status = 'partial_results';

  const response: SearchApiResponse = {
    status,
    query: request.query,
    results: assembled.ranked,
    metadata: buildMetadata(
      telemetry,
      timing,
      providerSearched,
      providerFailed,
      allOffers.length,
      assembled.entityCounts,
      ['price', 'condition', 'availability', 'brand'],
      providersUnavailable
    ),
  };
  defaultSearchCache.set(cacheKey, response);
  return response;
}

function aggregateHasPartial(outcomes: ProviderOutcome[]): boolean {
  return outcomes.some((o) => !o.ok || o.results.some((r) => r.partial));
}

// ── Streaming orchestrator ───────────────────────────────────────────────

export type StreamEvent =
  | {
      type: 'provider';
      providerId: ProviderId;
      resultCount: number;
      partial: boolean;
    }
  | {
      type: 'partial';
      results: RankedProduct[];
      providersDone: ProviderId[];
      providersPending: ProviderId[];
      totalCandidates: number;
    }
  | { type: 'final'; response: SearchApiResponse };

/**
 * Same pipeline as executeSearch, but emits progress as providers finish:
 * a `provider` event per completion, a ranked `partial` snapshot (top
 * SEARCH_PARTIAL_SNAPSHOT_SIZE, display-only — replaced by `final`), and
 * finally the identical `final` response a batched call would return
 * (which is also stored in the result cache).
 */
export async function executeSearchStream(
  request: SearchRequest,
  onEvent: (event: StreamEvent) => void
): Promise<SearchApiResponse> {
  const telemetry = createTelemetry();
  const timing = emptyTiming();
  const overallStart = performance.now();

  // Result cache fast-path: emit final immediately, skip providers.
  const cacheKey = buildSearchCacheKey(request);
  const cached = defaultSearchCache.get(cacheKey);
  if (cached) {
    const hit = { ...cached, metadata: { ...cached.metadata, cacheHit: true } };
    onEvent({ type: 'final', response: hit });
    return hit;
  }

  const prepared = prepareSearch(request, telemetry, timing);
  if ('early' in prepared && prepared.early) {
    onEvent({ type: 'final', response: prepared.early });
    return prepared.early;
  }
  const { plan, eligibleProviders, queryVariants } = prepared as PreparedSearch;

  const searchStart = performance.now();
  const pending = new Set<ProviderId>(eligibleProviders);
  const done: ProviderId[] = [];
  const outcomes: (ProviderOutcome | null)[] = new Array(eligibleProviders.length).fill(null);

  const emitPartial = () => {
    const settled = outcomes.filter((o): o is ProviderOutcome => o !== null);
    if (settled.length === 0) return;
    // Aggregate in eligible order for determinism.
    const ordered = eligibleProviders
      .map((id) => settled.find((o) => o.providerId === id))
      .filter((o): o is ProviderOutcome => o !== undefined);
    const { allOffers } = aggregateOutcomes(ordered, ordered.map((o) => o.providerId), telemetry);
    if (allOffers.length === 0) return;
    const snapshot = assembleRanked(
      allOffers,
      plan,
      request.preferences,
      CONFIG.partialSnapshotSize,
      request.sort
    );
    onEvent({
      type: 'partial',
      results: snapshot.ranked,
      providersDone: [...done],
      providersPending: eligibleProviders.filter((id) => pending.has(id)),
      totalCandidates: allOffers.length,
    });
  };

  const browserResults = request.browserResults
    ? toProviderSearchResults(request.browserResults)
    : undefined;
  await searchProviders(eligibleProviders, queryVariants, plan, telemetry, browserResults, (outcome) => {
    const index = eligibleProviders.indexOf(outcome.providerId);
    outcomes[index] = outcome;
    pending.delete(outcome.providerId);
    done.push(outcome.providerId);
    onEvent({
      type: 'provider',
      providerId: outcome.providerId,
      resultCount: outcome.ok
        ? outcome.results.reduce((sum, r) => sum + r.products.length, 0)
        : 0,
      partial: !outcome.ok || outcome.results.some((r) => r.partial),
    });
    emitPartial();
  }, request.merchantScope);
  timing.search = Math.round(performance.now() - searchStart);

  const settled = outcomes.filter((o): o is ProviderOutcome => o !== null);
  const { providerSearched, providerFailed, providersUnavailable, allOffers } = aggregateOutcomes(
    settled,
    eligibleProviders,
    telemetry
  );

  if (allOffers.length === 0 && providerFailed.length === eligibleProviders.length) {
    const response: SearchApiResponse = {
      status: 'error',
      query: request.query,
      metadata: buildMetadata(telemetry, timing, providerSearched, providerFailed, allOffers.length, { highConfidence: 0, mediumConfidence: 0, lowConfidence: 0, unmatched: 0 }, [], providersUnavailable),
      error: 'All retailer providers failed to return results. Please try again later.',
    };
    onEvent({ type: 'final', response });
    return response;
  }

  const assembled = assembleRanked(
    allOffers,
    plan,
    request.preferences,
    request.preferences?.maxResults || 50,
    request.sort
  );
  timing.entityResolution = assembled.timingER;
  timing.ranking = assembled.timingRank;

  await enrichRankedProductImages(assembled.ranked, {
    limit: CONFIG.maxEnrichmentProducts,
    concurrency: CONFIG.imageEnrichmentConcurrency,
    timeoutMs: CONFIG.imageFetchTimeoutMs,
    budgetMs: CONFIG.imageEnrichmentBudgetMs,
  });

  if (assembled.filteredCount === 0 && assembled.canonicalProducts.length > 0) {
    const response: SearchApiResponse = {
      status: 'no_results',
      query: request.query,
      suggestionForNoResults: generateRelaxationSuggestions(plan, assembled.filterReasons),
      metadata: buildMetadata(telemetry, timing, providerSearched, providerFailed, allOffers.length, assembled.entityCounts, ['price', 'condition', 'availability', 'brand'], providersUnavailable),
    };
    defaultSearchCache.set(cacheKey, response);
    onEvent({ type: 'final', response });
    return response;
  }

  timing.total = Math.round(performance.now() - overallStart);

  let status: SearchStatus = 'results';
  if (aggregateHasPartial(settled)) status = 'partial_results';

  const response: SearchApiResponse = {
    status,
    query: request.query,
    results: assembled.ranked,
    metadata: buildMetadata(
      telemetry,
      timing,
      providerSearched,
      providerFailed,
      allOffers.length,
      assembled.entityCounts,
      ['price', 'condition', 'availability', 'brand'],
      providersUnavailable
    ),
  };
  defaultSearchCache.set(cacheKey, response);
  onEvent({ type: 'final', response });
  return response;
}

// ── Helpers ────────────────────────────────────────────────────────────

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Operation timed out after ${ms}ms`)), ms)
    ),
  ]);
}

function buildMetadata(
  telemetry: ReturnType<typeof createTelemetry>,
  timing: SearchMetadata['timingMs'],
  providersSearched: ProviderId[],
  providersFailed: Array<{ providerId: ProviderId; errorType: string }>,
  totalCandidates: number,
  erCounts: SearchMetadata['entityResolutionCounts'],
  filtersApplied: string[],
  providersUnavailable: SearchMetadata['providersUnavailable'] = []
): SearchMetadata {
  // Track timing for remaining phases
  const summary = telemetry.finish();

  return {
    plannerSource: 'fallback',
    providersSearched,
    providersFailed,
    providersUnavailable,
    totalCandidates,
    entityResolutionCounts: erCounts,
    filtersApplied,
    timingMs: {
      ...timing,
      total: summary.totalMs,
    },
  };
}

function countEntityConfidence(
  products: CanonicalProduct[]
): SearchMetadata['entityResolutionCounts'] {
  const counts = {
    highConfidence: 0,
    mediumConfidence: 0,
    lowConfidence: 0,
    unmatched: 0,
  };

  for (const p of products) {
    switch (p.identity.confidence) {
      case 'high': counts.highConfidence++; break;
      case 'medium': counts.mediumConfidence++; break;
      case 'low': counts.lowConfidence++; break;
      default: counts.unmatched++; break;
    }
  }

  return counts;
}

function generateRelaxationSuggestions(
  plan: SearchPlan,
  filterReasons: string[]
): string[] {
  const suggestions: string[] = [];

  if (filterReasons.some(r => r.includes('Price'))) {
    suggestions.push('Try increasing your maximum budget');
  }
  if (filterReasons.some(r => r.includes('condition'))) {
    suggestions.push('Try allowing additional conditions (used, refurbished)');
  }
  if (filterReasons.some(r => r.includes('brand'))) {
    suggestions.push('Try removing brand exclusions');
  }
  if (filterReasons.some(r => r.includes('availability'))) {
    suggestions.push('Some results may be temporarily out of stock — try again later');
  }
  if (suggestions.length === 0) {
    suggestions.push('Try broader search terms');
    suggestions.push('Try selecting fewer specific features');
  }

  return suggestions.slice(0, 4);
}
