// ── Resolve model facet hints against discovered result facets ──────────
//
// The local planner produces free-text hints ("Nespresso", "Vertuo decaf")
// before any retailer payload exists, while ProductFilters.brands/features/
// colors/sizes are exact values mined from those payloads. Copying the hint
// straight into a filter (e.g. brands:["Nespresso Vertuo"]) empties the grid
// because no product is branded that exact phrase. This module maps each hint
// — and the shopper's own query — to the facet values the results actually
// offer, so only matching options are switched on in the sidebar instead of
// guessed.
//
// Feature matching is deliberately one-directional: a facet is selected only
// when the whole facet label appears as a phrase inside the hint/query ("Two-
// stage" in "two stage electric snowblower"), never because one query word
// happens to occur inside a longer facet ("Electric start"). The latter is how
// a query for an electric snowblower ended up highlighting gas machines with
// electric starters, and hundreds of pasted title fragments filled the chips.

import type { ProductFilters } from '@/lib/filters';
import {
  applyProductFilters,
  getBrandFacets,
  getColorFacets,
  getFeatureFacets,
  getSizeFacets,
} from '@/lib/filters';
import {
  getSpecFacets,
  parseSpecNumber,
  type SpecRange,
} from '@/lib/spec-facets';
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
  'brands' | 'features' | 'colors' | 'sizes' | 'specRanges'
>;

export interface SpecRangeHint {
  label?: string;
  min?: number;
  max?: number;
  unit: string;
}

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

const NUMBER_WORDS: Record<string, string> = {
  one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
};

/** Tokens with number words folded to digits ("two-stage" == "2-stage"). */
function facetTokens(value: string): string[] {
  return tokens(value).map((token) => NUMBER_WORDS[token] ?? token);
}

function tokenEquals(a: string, b: string): boolean {
  if (a === b) return true;
  // Singular/plural only: "snowblowers" == "snowblower". Deliberately not a
  // general prefix match, so "snow" does not equal "snowblower" and a query
  // does not select an unrelated composite facet such as "Electric Snow".
  const strip = (value: string) =>
    value.length > 3 && value.endsWith('s') ? value.slice(0, -1) : value;
  return strip(a) === strip(b);
}

/** Exact phrase match used when reading facets straight from the query. */
function containsExactPhrase(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let start = 0; start <= haystack.length - needle.length; start++) {
    let matched = true;
    for (let offset = 0; offset < needle.length; offset++) {
      if (!tokenEquals(needle[offset], haystack[start + offset])) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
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
  const hintTokens = facetTokens(hint);
  if (hintTokens.length === 0) return [];
  return featureFacets.filter((feature) => {
    const featureTokens = facetTokens(feature);
    return (
      featureTokens.length > 0 &&
      containsExactPhrase(hintTokens, featureTokens)
    );
  });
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

const HINT_NUMBER = String.raw`(\d[\d,]*(?:\.\d+)?)`;
const HINT_UNIT = String.raw`([a-zA-Zµ°"'][a-zA-Z0-9µ°"\'%/.]*)`;
const HINT_COMPARATOR =
  String.raw`(under|below|less\s+than|at\s+most|up\s+to|max(?:imum)?|over|above|more\s+than|at\s+least|min(?:imum)?)`;
const SINGLE_BOUND_HINT = new RegExp(
  `^(.*?)\\s*${HINT_COMPARATOR}\\s*${HINT_NUMBER}\\s*${HINT_UNIT}\\s*$`,
  'i'
);
const RANGE_BOUND_HINT = new RegExp(
  `^(.*?)\\s*(?:between|from)\\s*${HINT_NUMBER}\\s*(?:and|to|-|–|—)\\s*${HINT_NUMBER}\\s*${HINT_UNIT}\\s*$`,
  'i'
);

function hintLabel(raw: string | undefined): string | undefined {
  const label = normalize(
    (raw ?? '')
      .replace(/\b(?:with|having|and|of|that|is|are)\b/gi, ' ')
  );
  return label || undefined;
}

/**
 * Parse a free-text numeric constraint ("less than 10000 BTU", "20–25 in",
 * "at least 8000 Pa") into a range hint in the facet's canonical unit.
 */
export function parseSpecRangeHint(raw: string): SpecRangeHint | null {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const range = RANGE_BOUND_HINT.exec(text);
  if (range) {
    const [, rawLabel, lowNumber, highNumber, rawUnit] = range;
    const unitToken = rawUnit.replace(/[.,;:]+$/, '');
    const low = parseSpecNumber(`${lowNumber} ${unitToken}`);
    const high = parseSpecNumber(`${highNumber} ${unitToken}`);
    if (
      !low?.unit ||
      !high?.unit ||
      low.family !== high.family ||
      low.unit.toLowerCase() !== high.unit.toLowerCase()
    ) {
      return null;
    }
    const label = hintLabel(rawLabel);
    return {
      ...(label ? { label } : {}),
      min: Math.min(low.canonical, high.canonical),
      max: Math.max(low.canonical, high.canonical),
      unit: low.unit,
    };
  }

  const single = SINGLE_BOUND_HINT.exec(text);
  if (!single) return null;
  const [, rawLabel, comparator, number, rawUnit] = single;
  const unitToken = rawUnit.replace(/[.,;:]+$/, '');
  const measurement = parseSpecNumber(`${number} ${unitToken}`);
  if (!measurement?.unit) return null;
  const label = hintLabel(rawLabel);
  const lower = comparator.toLowerCase().replace(/\s+/g, ' ');
  const isMax = /^(?:under|below|less than|at most|up to|max|maximum)$/.test(lower);
  const isMin = /^(?:over|above|more than|at least|min|minimum)$/.test(lower);
  if (!isMax && !isMin) return null;
  return {
    ...(label ? { label } : {}),
    ...(isMin ? { min: measurement.canonical } : { max: measurement.canonical }),
    unit: measurement.unit,
  };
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
 * Automatic query/hint selection may not collapse the result grid to a tiny
 * remnant. A query noun often coincides with a mined tag ("Roof" in "Roof Leak
 * Repair Sealant" matches the facet "Roofs"), and applying it leaves only the
 * few listings that spell the property out. The shopper can still choose that
 * facet by hand; automatic selection keeps the result set populated.
 */
const MIN_RESOLVED_COVERAGE = 0.05;

/**
 * Turn the planner's free-text hints into the exact facet values offered by
 * `products`. Unmatched hints are dropped rather than turned into a filter that
 * would exclude every result.
 */
export function resolveFacetHints(
  products: UnifiedProduct[],
  hints: FacetHints,
  query?: string
): ResolvedFacetFilters {
  const resolved: ResolvedFacetFilters = {};
  if (!products.length) return resolved;

  // A facet present on every result cannot narrow anything; selecting it would
  // only add a redundant pill. Facets that do split the set are the honest
  // filters the shopper can act on.
  const narrowing = <T extends { value: string; count: number }>(facets: T[]): T[] =>
    facets.filter((facet) => facet.count > 0 && facet.count < products.length);
  const queryTokens = query ? facetTokens(query) : [];

  const brandFacets = narrowing(getBrandFacets(products)).map((facet) => facet.value);
  const matchedBrands = new Set<string>(
    (hints.brands ?? []).flatMap((hint) => matchBrandHint(hint, brandFacets))
  );
  if (queryTokens.length) {
    for (const brand of brandFacets) {
      if (containsExactPhrase(queryTokens, facetTokens(brand))) matchedBrands.add(brand);
    }
  }
  const brands = urlSafe(brandFacets.filter((brand) => matchedBrands.has(brand)));
  if (brands.length) resolved.brands = brands;

  const specRangeHints: SpecRangeHint[] = [];
  const featureHints: string[] = [];
  for (const hint of hints.requiredFeatures ?? []) {
    const rangeHint = parseSpecRangeHint(hint);
    if (rangeHint) specRangeHints.push(rangeHint);
    else featureHints.push(hint);
  }

  const featureFacets = narrowing(getFeatureFacets(products)).map((facet) => facet.value);
  const matchedFeatures = new Set<string>(
    featureHints.flatMap((hint) => matchFeatureHint(hint, featureFacets))
  );
  if (queryTokens.length) {
    for (const feature of featureFacets) {
      const featureTokens = facetTokens(feature);
      if (featureTokens.length > 0 && containsExactPhrase(queryTokens, featureTokens)) {
        matchedFeatures.add(feature);
      }
    }
  }
  const features = urlSafe(
    featureFacets.filter((feature) => matchedFeatures.has(feature))
  );
  if (features.length) resolved.features = features;

  if (specRangeHints.length) {
    const rangeFacets = getSpecFacets(products).filter(
      (facet) => facet.kind === 'range' && facet.range
    );
    const specRanges: Record<string, SpecRange> = {};
    for (const hint of specRangeHints) {
      const hintUnit = hint.unit.toLowerCase();
      const candidates = rangeFacets.filter(
        (facet) => (facet.range?.unit ?? '').toLowerCase() === hintUnit
      );
      if (candidates.length === 0) continue;
      let chosen = candidates;
      if (candidates.length > 1) {
        const labelTokens = tokens(hint.label ?? '');
        const labelMatches = labelTokens.length
          ? candidates.filter((facet) => {
              const facetTokens = tokens(`${facet.label} ${facet.key}`);
              return labelTokens.some((token) =>
                facetTokens.some((candidate) => tokenMatches(token, candidate))
              );
            })
          : [];
        // "under 20 inches" with no named axis is too ambiguous to apply to
        // Height, Width and Depth all at once.
        if (labelMatches.length === 0) continue;
        chosen = labelMatches;
      }
      for (const facet of chosen) {
        const existing = specRanges[facet.key];
        const minValues = [existing?.min, hint.min].filter(
          (value): value is number => value !== undefined
        );
        const maxValues = [existing?.max, hint.max].filter(
          (value): value is number => value !== undefined
        );
        const min = minValues.length ? Math.max(...minValues) : undefined;
        const max = maxValues.length ? Math.min(...maxValues) : undefined;
        if (min !== undefined && max !== undefined && min > max) continue;
        if (min === undefined && max === undefined) continue;
        specRanges[facet.key] = {
          ...(min !== undefined ? { min } : {}),
          ...(max !== undefined ? { max } : {}),
          unit: existing?.unit ?? facet.range?.unit ?? hint.unit,
        };
      }
    }
    if (Object.keys(specRanges).length) resolved.specRanges = specRanges;
  }

  const colorFacets = narrowing(getColorFacets(products)).map((facet) => facet.value);
  const matchedColors = new Set<string>(
    hints.color ? matchColorHint(hints.color, colorFacets) : []
  );
  if (queryTokens.length) {
    for (const color of colorFacets) {
      const colorTokens = facetTokens(color);
      if (
        colorTokens.some((colorToken) =>
          queryTokens.some((queryToken) => tokenEquals(queryToken, colorToken))
        )
      ) {
        matchedColors.add(color);
      }
    }
  }
  const colors = urlSafe(colorFacets.filter((color) => matchedColors.has(color)));
  if (colors.length) resolved.colors = colors;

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

  const hasResolvedFilters =
    Boolean(resolved.brands?.length) ||
    Boolean(resolved.features?.length) ||
    Boolean(resolved.colors?.length) ||
    Boolean(resolved.sizes?.length) ||
    Boolean(resolved.specRanges && Object.keys(resolved.specRanges).length);
  if (hasResolvedFilters) {
    const remaining = applyProductFilters(products, resolved).length;
    if (remaining < Math.ceil(products.length * MIN_RESOLVED_COVERAGE)) {
      return {};
    }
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

  if (resolved.specRanges && Object.keys(resolved.specRanges).length) {
    const merged: Record<string, SpecRange> = { ...(current.specRanges ?? {}) };
    for (const [key, incoming] of Object.entries(resolved.specRanges)) {
      const existing = merged[key];
      if (!existing) {
        merged[key] = incoming;
        continue;
      }
      const minValues = [existing.min, incoming.min].filter(
        (value): value is number => value !== undefined
      );
      const maxValues = [existing.max, incoming.max].filter(
        (value): value is number => value !== undefined
      );
      const min = minValues.length ? Math.max(...minValues) : undefined;
      const max = maxValues.length ? Math.min(...maxValues) : undefined;
      // A conflicting hint must not widen or empty a bound the shopper set.
      if (min !== undefined && max !== undefined && min > max) continue;
      if (min === undefined && max === undefined) continue;
      merged[key] = {
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        unit: existing.unit ?? incoming.unit,
      };
    }
    next.specRanges = merged;
  }
  return next;
}
