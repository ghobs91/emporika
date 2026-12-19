// ── Resolve model facet hints against discovered result facets ──────────
//
// The local planner produces free-text hints ("Nespresso", "Vertuo decaf")
// before any retailer payload exists, while ProductFilters.brands/features/
// colors/sizes are exact values mined from those payloads. Copying the hint
// straight into a filter (e.g. brands:["Nespresso Vertuo"]) empties the grid
// because no product is branded that exact phrase. This module maps each hint
// to the facet values the results actually offer, so the matching options are
// switched on in the sidebar instead of guessed.

import type { ProductFilters } from '@/lib/filters';
import {
  getBrandFacets,
  getColorFacets,
  getFeatureFacets,
  getSizeFacets,
} from '@/lib/filters';
import type { UnifiedProduct } from '@/types/unified';
import { normalizeAxisValue } from '@/lib/variant-options';

export interface FacetHints {
  brands?: string[];
  requiredFeatures?: string[];
  color?: string;
  size?: string;
}

export type ResolvedFacetFilters = Pick<
  ProductFilters,
  'brands' | 'features' | 'colors' | 'sizes'
>;

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokens(value: string): string[] {
  const normalized = normalize(value);
  return normalized ? normalized.split(' ') : [];
}

/** Token equality with a conservative prefix rule ("decaf" → "Decaffeinato"). */
function tokenMatches(hint: string, candidate: string): boolean {
  if (hint === candidate) return true;
  const shorter = hint.length <= candidate.length ? hint : candidate;
  const longer = hint.length <= candidate.length ? candidate : hint;
  return shorter.length >= 4 && longer.startsWith(shorter);
}

function phraseMatchesTokens(hintTokens: string[], candidateTokens: string[]): boolean {
  if (hintTokens.length === 0 || candidateTokens.length === 0) return false;
  return hintTokens.every((hint) =>
    candidateTokens.some((candidate) => tokenMatches(hint, candidate))
  );
}

/** Brand facets whose name is stated by (or starts) the model's brand hint. */
function matchBrandHint(hint: string, brandFacets: string[]): string[] {
  const hintTokens = tokens(hint);
  if (hintTokens.length === 0) return [];
  const hintNormalized = hintTokens.join(' ');
  return brandFacets.filter((brand) => {
    const brandTokens = tokens(brand);
    if (brandTokens.length === 0) return false;
    if (brandTokens.join(' ') === hintNormalized) return true;
    // "Nespresso Vertuo" is a brand + product-line phrase; the brand facet is
    // "Nespresso". Require the candidate brand to be the leading tokens of the
    // hint rather than matching any incidental word.
    if (brandTokens.length <= hintTokens.length) {
      return brandTokens.every((token, index) =>
        tokenMatches(token, hintTokens[index])
      );
    }
    return false;
  });
}

function matchFeatureHint(hint: string, featureFacets: string[]): string[] {
  const hintTokens = tokens(hint);
  if (hintTokens.length === 0) return [];
  return featureFacets.filter((feature) =>
    phraseMatchesTokens(hintTokens, tokens(feature))
  );
}

/** Match colour tokens inside composite variants such as "Black/White". */
function matchColorHint(hint: string, colorFacets: string[]): string[] {
  const hintTokens = tokens(hint);
  if (hintTokens.length === 0) return [];
  return colorFacets.filter((color) =>
    phraseMatchesTokens(hintTokens, tokens(color))
  );
}

function matchSizeHint(hint: string, sizeFacets: string[]): string[] {
  const normalizedHint = normalizeAxisValue(hint);
  if (!normalizedHint) return [];
  return sizeFacets.filter(
    (size) => normalizeAxisValue(size) === normalizedHint
  );
}

// Keep resolved selections inside the search-URL contract so a reload
// reproduces exactly the same filters (parsePipeList caps length at 80 and
// list size at 20).
const MAX_URL_FILTER_VALUES = 20;
const MAX_URL_FILTER_VALUE_LENGTH = 80;

function unique(values: string[]): string[] {
  return Array.from(new Set(values));
}

function urlSafe(values: string[]): string[] {
  return values
    .filter((value) => value.length > 0 && value.length <= MAX_URL_FILTER_VALUE_LENGTH)
    .slice(0, MAX_URL_FILTER_VALUES);
}

export function facetHintsFromArguments(
  args: Record<string, unknown>
): FacetHints {
  const stringList = (value: unknown): string[] =>
    Array.isArray(value)
      ? value
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
  const brands = stringList(args.brands);
  const requiredFeatures = stringList(args.required_features);
  const color =
    typeof args.color === 'string' && args.color.trim()
      ? args.color.trim()
      : undefined;
  const size =
    typeof args.size === 'string' && args.size.trim()
      ? args.size.trim()
      : undefined;
  return {
    ...(brands.length ? { brands } : {}),
    ...(requiredFeatures.length ? { requiredFeatures } : {}),
    ...(color ? { color } : {}),
    ...(size ? { size } : {}),
  };
}

/**
 * Turn the planner's free-text hints into the exact facet values offered by
 * `products`. Unmatched hints are dropped rather than turned into a filter that
 * would exclude every result.
 */
export function resolveFacetHints(
  products: UnifiedProduct[],
  hints: FacetHints
): ResolvedFacetFilters {
  const resolved: ResolvedFacetFilters = {};
  if (!products.length) return resolved;

  const brandFacets = getBrandFacets(products).map((facet) => facet.value);
  const brands = urlSafe(
    unique((hints.brands ?? []).flatMap((hint) => matchBrandHint(hint, brandFacets)))
  );
  if (brands.length) resolved.brands = brands;

  const featureFacets = getFeatureFacets(products).map((facet) => facet.value);
  const features = urlSafe(
    unique(
      (hints.requiredFeatures ?? []).flatMap((hint) =>
        matchFeatureHint(hint, featureFacets)
      )
    )
  );
  if (features.length) resolved.features = features;

  if (hints.color) {
    const colors = urlSafe(
      unique(
        matchColorHint(
          hints.color,
          getColorFacets(products).map((facet) => facet.value)
        )
      )
    );
    if (colors.length) resolved.colors = colors;
  }

  if (hints.size) {
    const sizes = urlSafe(
      unique(
        matchSizeHint(
          hints.size,
          getSizeFacets(products).map((facet) => facet.value)
        )
      )
    );
    if (sizes.length) resolved.sizes = sizes;
  }

  return resolved;
}

/**
 * Add resolved facet values to the shopper's current filters without
 * discarding any narrowing they already made. Values are unioned and
 * de-duplicated; empty groups stay absent.
 */
export function mergeResolvedFacetFilters(
  current: ProductFilters,
  resolved: ResolvedFacetFilters
): ProductFilters {
  const mergeValues = (
    existing: string[] | undefined,
    incoming: string[] | undefined,
    caseInsensitive = false
  ): string[] | undefined => {
    if (!incoming?.length) return existing;
    const base = existing ?? [];
    const seen = new Set(
      base.map((value) => (caseInsensitive ? normalizeAxisValue(value) : value))
    );
    const merged = [...base];
    for (const value of incoming) {
      const key = caseInsensitive ? normalizeAxisValue(value) : value;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(value);
      }
    }
    return urlSafe(merged);
  };

  const next: ProductFilters = { ...current };
  const brands = mergeValues(current.brands, resolved.brands);
  if (brands?.length) next.brands = brands;
  const features = mergeValues(current.features, resolved.features);
  if (features?.length) next.features = features;
  const colors = mergeValues(current.colors, resolved.colors, true);
  if (colors?.length) next.colors = colors;
  const sizes = mergeValues(current.sizes, resolved.sizes, true);
  if (sizes?.length) next.sizes = sizes;
  return next;
}
