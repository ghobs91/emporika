// ── Shopping plan → Emporika search pipeline adapter ────────────────────
//
// Maps the retailer-agnostic `ShoppingSearchPlan` onto Emporika's existing
// SearchRequest/SearchPlan/ProductFilters contracts. The model only plans;
// provider federation, deterministic filtering and ranking stay server-side
// and the shopper's own store selection remains authoritative.

import type {
  ProviderId,
  ProviderSearchRequest,
  SearchPlan,
  SearchRequest,
  SearchSort,
  ShopperPreferences,
} from '@/search/types';
import type { ProductFilters } from '@/lib/filters';
import { parseSpecRangeHint, type FacetHints } from '@/lib/webllm/facet-hints';
import type { ShoppingSearchPlan, ShoppingSort } from './types';

export function mapShoppingSort(sort: ShoppingSort): SearchSort {
  switch (sort) {
    case 'price_asc':
      return 'price-asc';
    case 'price_desc':
      return 'price-desc';
    case 'rating':
      return 'rating-desc';
    case 'relevance':
    default:
      return 'relevance';
  }
}

/** Build the strict SearchPlan the server consumes. */
function featureIncludeTerms(plan: ShoppingSearchPlan): string[] {
  return (plan.include ?? []).filter((term) => !parseSpecRangeHint(term));
}

export function shoppingPlanToSearchPlan(
  plan: ShoppingSearchPlan,
  options?: { query?: string; hardFeatureFilters?: boolean }
): SearchPlan {
  const searchQuery =
    options?.query?.trim() || plan.clean_query.trim() || plan.identifier || '';
  // Feature hints drive relevance; they only become provider include terms when
  // a caller explicitly asks for the old hard-filtered plan. The search path
  // asks for `hardFeatureFilters: false` so the providers return their full,
  // unfiltered shelf and the discovered facets do the narrowing afterwards.
  const requiredFeatures =
    options?.hardFeatureFilters === false ? [] : featureIncludeTerms(plan);
  const hardFilters: SearchPlan['hardFilters'] = {
    ...(plan.price_max !== undefined ? { maxPrice: plan.price_max } : {}),
    ...(plan.price_min !== undefined ? { minPrice: plan.price_min } : {}),
    currency: 'USD',
    ...(plan.brand ? { preferredBrands: [plan.brand] } : {}),
    ...(requiredFeatures.length ? { requiredFeatures } : {}),
    ...(plan.exclude?.length ? { exclusions: plan.exclude } : {}),
    ...(plan.identifier ? { identifier: plan.identifier } : {}),
  };

  const ranking: SearchPlan['ranking'] = (() => {
    if (plan.sort === 'price_asc' || plan.sort === 'price_desc') {
      return [
        { criterion: 'price', weight: 0.6 },
        { criterion: 'featureMatch', weight: 0.25 },
        { criterion: 'availability', weight: 0.15 },
      ];
    }
    if (plan.sort === 'rating') {
      return [
        { criterion: 'featureMatch', weight: 0.4 },
        { criterion: 'seller', weight: 0.25 },
        { criterion: 'availability', weight: 0.2 },
        { criterion: 'price', weight: 0.15 },
      ];
    }
    return [
      { criterion: 'featureMatch', weight: 0.45 },
      { criterion: 'price', weight: 0.25 },
      { criterion: 'availability', weight: 0.15 },
      { criterion: 'shipping', weight: 0.15 },
    ];
  })();

  return {
    version: '1',
    canonicalIntent: searchQuery,
    searches: [{ query: searchQuery, purpose: 'broad' }],
    sourceStrategy: { searchMode: 'all_eligible' },
    hardFilters,
    ranking,
    confidence: 0.95,
  };
}

/** Shopper preferences derived from the plan (budget/brand/sort). */
export function shoppingPlanToPreferences(
  plan: ShoppingSearchPlan,
  options?: { maxResults?: number; providerCoverage?: number }
): ShopperPreferences {
  const budget = {
    ...(plan.price_min !== undefined ? { min: plan.price_min } : {}),
    ...(plan.price_max !== undefined ? { max: plan.price_max } : {}),
    currency: 'USD',
  };
  const hasBudget =
    plan.price_min !== undefined || plan.price_max !== undefined;

  return {
    ...(hasBudget ? { budget } : {}),
    ...(plan.brand ? { preferredBrands: [plan.brand] } : {}),
    ...(options?.maxResults !== undefined ? { maxResults: options.maxResults } : {}),
    providerCoverage:
      options?.providerCoverage ??
      (plan.sort !== 'relevance' ? 0 : 1),
  };
}

/**
 * Sidebar filters derived from the plan. Brand/include hints are resolved
 * against discovered facets once results arrive via `facetHintsFromArguments`;
 * only price reaches ProductFilters directly. Condition is intentionally left
 * to the shopper's own sidebar choice: the model misreads product names like
 * "New Balance" as condition "new".
 */
export function shoppingPlanToProductFilters(
  plan: ShoppingSearchPlan
): ProductFilters {
  const filters: ProductFilters = {};
  if (plan.price_min !== undefined) filters.minPrice = plan.price_min;
  if (plan.price_max !== undefined) filters.maxPrice = plan.price_max;
  return filters;
}

/** Free-text hints resolved against the discovered product facets. */
export function shoppingPlanToFacetHints(plan: ShoppingSearchPlan): FacetHints {
  const hints: FacetHints = {};
  if (plan.brand) hints.brands = [plan.brand];
  if (plan.include?.length) hints.requiredFeatures = plan.include;
  return hints;
}

/** Full SearchRequest for `/api/search`. */
export function shoppingPlanToSearchRequest(
  plan: ShoppingSearchPlan,
  options?: {
    destination?: { country: string; postalCode?: string };
    sort?: SearchSort;
    includedProviders?: ProviderId[];
    maxResults?: number;
    originalQuery?: string;
  }
): SearchRequest {
  // Search the shopper's own words, not the model's rewritten query: the
  // model's clean_query drops qualifiers ("two stage") and its include list
  // was being sent to providers as a hard term, so an "electric snowblower"
  // query only returned listings that literally said "electric snowblower".
  const query =
    options?.originalQuery?.trim() ||
    plan.clean_query.trim() ||
    plan.identifier ||
    '';
  const priorities = featureIncludeTerms(plan);
  const modelSort = mapShoppingSort(plan.sort);
  // An explicit UI dropdown sort wins over the plan's (often default
  // "relevance") sort, while a model-detected sort still applies when the
  // dropdown is on relevance.
  const optionSort =
    options?.sort && options.sort !== 'relevance' ? options.sort : undefined;
  const sort =
    optionSort ?? (modelSort !== 'relevance' ? modelSort : undefined) ?? options?.sort;
  // An explicit sort — including one chosen in the UI dropdown rather than
  // parsed from the query — forbids retailer coverage from reordering the list.
  const preferences: ShopperPreferences = {
    ...shoppingPlanToPreferences(plan, {
      maxResults: options?.maxResults,
      ...(sort && sort !== 'relevance' ? { providerCoverage: 0 } : {}),
    }),
    ...(priorities.length ? { priorities } : {}),
    ...(options?.includedProviders
      ? { includedProviders: options.includedProviders }
      : {}),
  };
  return {
    query,
    ...(options?.destination ? { destination: options.destination } : {}),
    preferences,
    candidatePlan: shoppingPlanToSearchPlan(plan, {
      query,
      hardFeatureFilters: false,
    }),
    ...(sort ? { sort } : {}),
  };
}

/**
 * Provider-level constraints derived from a SearchPlan. The orchestrator
 * passes these into every adapter so native filters can be used and
 * unsupported/negative ones can be applied post-fetch.
 */
export function providerConstraintsFromPlan(plan: SearchPlan): Pick<
  ProviderSearchRequest,
  'condition' | 'includeTerms' | 'excludeTerms' | 'identifier'
> {
  const condition = plan.hardFilters.allowedConditions?.length === 1
    ? plan.hardFilters.allowedConditions[0]
    : undefined;
  return {
    ...(condition ? { condition } : {}),
    ...(plan.hardFilters.requiredFeatures?.length
      ? { includeTerms: plan.hardFilters.requiredFeatures }
      : {}),
    ...(plan.hardFilters.exclusions?.length
      ? { excludeTerms: plan.hardFilters.exclusions }
      : {}),
    ...(plan.hardFilters.identifier
      ? { identifier: plan.hardFilters.identifier }
      : {}),
  };
}
