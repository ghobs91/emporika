// ── Ground model arguments in the shopper's actual words ────────────────
//
// A small on-device model occasionally invents plausible-sounding parameters
// that the shopper never stated (e.g. "robot vacuum with roller mop" →
// color:white, size:small, limit:1). Those invented values become real
// filters and empty the grid, so every optional argument is checked against
// the original query before it reaches the plan, preferences or facets.
//
// This is validation, not rewriting: an argument that cannot be traced to the
// shopper's text is dropped, and the deterministic planner/ranker answers the
// query without it.

import type { SearchProductsArgs } from '@/lib/webllm/functiongemma';

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function queryTokens(query: string): string[] {
  const normalized = normalizeText(query);
  return normalized ? normalized.split(' ') : [];
}

/** Token equality with the same conservative prefix rule used by facets. */
function tokenMatches(hint: string, candidate: string): boolean {
  if (hint === candidate) return true;
  const shorter = hint.length <= candidate.length ? hint : candidate;
  const longer = hint.length <= candidate.length ? candidate : hint;
  return shorter.length >= 4 && longer.startsWith(shorter);
}

/** True when every meaningful token of `phrase` appears in the query. */
function phraseSupported(phrase: string, tokens: string[]): boolean {
  const phraseTokens = queryTokens(phrase);
  if (phraseTokens.length === 0) return false;
  return phraseTokens.every((token) =>
    tokens.some((candidate) => tokenMatches(token, candidate))
  );
}

function numbersIn(query: string): number[] {
  return Array.from(query.matchAll(/\d+(?:\.\d+)?/g), (match) => Number(match[0]));
}

function hasNumber(query: string, value: number): boolean {
  return numbersIn(query).some((candidate) => Math.abs(candidate - value) < 1e-9);
}

function normalizeSize(value: string): string {
  return normalizeText(value);
}

const COLOR_ALIASES: Record<string, string[]> = {
  gray: ['gray', 'grey'],
  gold: ['gold', 'golden'],
};

function colorSupported(color: string, tokens: string[]): boolean {
  const aliases = COLOR_ALIASES[color] ?? [color];
  return aliases.some((alias) => phraseSupported(alias, tokens));
}

function sizeSupported(size: string, query: string, tokens: string[]): boolean {
  if (!phraseSupported(size, tokens)) return false;
  const normalized = normalizeSize(size);
  if (/\d/.test(normalized)) {
    return /\b(?:size|fit|length|width|height|inch(?:es)?|in|cm|mm|ft|feet|oz|lb|kg|g)\b/i.test(
      query
    );
  }
  return true;
}

const PRICE_CUE =
  /\b(?:under|below|less\s+than|at\s+most|up\s+to|max(?:imum)?|within|over|above|more\s+than|at\s+least|from|between|price|cost|budget|cheap(?:est)?|afford(?:able)?|spend|around|about)\b|[$€£]|\b(?:usd|eur|gbp|cad|aud|jpy)\b/i;

function priceSupported(value: number, query: string): boolean {
  return PRICE_CUE.test(query) && hasNumber(query, value);
}

const USD_SYMBOL = /\$|\busd\b/i;
const EUR_SYMBOL = /€|\beur\b/i;
const GBP_SYMBOL = /£|\bgbp\b/i;
const CAD_SYMBOL = /\bcad\b/i;
const AUD_SYMBOL = /\baud\b/i;
const JPY_SYMBOL = /¥|\bjpy\b/i;

function currencySupported(currency: string, query: string): boolean {
  switch (currency) {
    case 'USD':
      return USD_SYMBOL.test(query);
    case 'EUR':
      return EUR_SYMBOL.test(query);
    case 'GBP':
      return GBP_SYMBOL.test(query);
    case 'CAD':
      return CAD_SYMBOL.test(query);
    case 'AUD':
      return AUD_SYMBOL.test(query);
    case 'JPY':
      return JPY_SYMBOL.test(query);
    default:
      return false;
  }
}

function requestedLimits(query: string): number[] {
  const limits: number[] = [];
  const patterns = [
    /\b(?:top|first|best|only|show(?:\s+me)?|limit(?:\s+to)?|give(?:\s+me)?|list)\s+(\d+)\b/gi,
    /\b(\d+)\s+(?:results?|items?|products?|options?|matches?)\b/gi,
  ];
  for (const pattern of patterns) {
    for (const match of query.matchAll(pattern)) {
      const value = Number(match[1]);
      if (Number.isFinite(value)) limits.push(value);
    }
  }
  return limits;
}

function limitSupported(limit: number, query: string): boolean {
  return requestedLimits(query).includes(limit);
}

function sortSupported(sort: string, query: string): boolean {
  if (sort === 'relevance') return false;
  if (sort === 'price_low_to_high') {
    return /\b(?:cheapest|lowest(?:\s+price)?|best\s+price|price\s+low(?:\s+to\s+high)?|least\s+expensive|budget)\b/i.test(
      query
    );
  }
  if (sort === 'price_high_to_low') {
    return /\b(?:most\s+expensive|highest\s+price|price\s+high(?:\s+to\s+low)?|premium|priciest)\b/i.test(
      query
    );
  }
  if (sort === 'rating') {
    return /\b(?:best\s+rated|top\s+rated|highest\s+rated|best\s+reviews?|by\s+rating|rating)\b/i.test(
      query
    );
  }
  return false;
}

const SHIPPING_CUE =
  /\b(?:free\s+(?:shipping|delivery)|ships?\s+free|no\s+shipping\s+(?:cost|fee)|shipping\s+included)\b/i;

function shippingSupported(query: string): boolean {
  return SHIPPING_CUE.test(query);
}

function ratingSupported(value: number, query: string): boolean {
  if (!/\b(?:rating|rated|stars?|reviews?)\b/i.test(query)) return false;
  return hasNumber(query, value);
}

const EXCLUSION_CUE =
  /\b(?:without|no|not|exclude|excluding|except|avoid|free\s+of|non|minus)\b|[^\w]non-/i;

function exclusionSupported(hint: string, tokens: string[], query: string): boolean {
  return phraseSupported(hint, tokens) && EXCLUSION_CUE.test(query);
}

const COUNTRY_ALIASES: Record<string, string[]> = {
  US: ['us', 'usa', 'united states'],
  CA: ['ca', 'canada'],
  GB: ['gb', 'uk', 'united kingdom', 'britain'],
  AU: ['au', 'australia'],
  DE: ['de', 'germany'],
  JP: ['jp', 'japan'],
  FR: ['fr', 'france'],
};

function countrySupported(country: string, tokens: string[]): boolean {
  const aliases = COUNTRY_ALIASES[country] ?? [country.toLowerCase()];
  return aliases.some((alias) => phraseSupported(alias, tokens));
}

function postalSupported(postalCode: string, query: string): boolean {
  const normalizedQuery = normalizeText(query);
  const normalizedCode = normalizeText(postalCode);
  return Boolean(normalizedCode) && ` ${normalizedQuery} `.includes(` ${normalizedCode} `);
}

/**
 * Drop any optional model argument that is not grounded in the shopper's
 * original text. Legacy retailer/condition fields are always removed too.
 */
export function groundSearchArgs(
  args: SearchProductsArgs,
  originalQuery: string
): SearchProductsArgs {
  const tokens = queryTokens(originalQuery);
  const { query } = args;
  const grounded: SearchProductsArgs = { query };

  const assign = (key: keyof SearchProductsArgs, value: unknown) => {
    if (value !== undefined) {
      (grounded as unknown as Record<string, unknown>)[key] = value;
    }
  };

  const maxPrice = args.max_price;
  const maxPriceOk = maxPrice === undefined ? undefined : priceSupported(maxPrice, originalQuery);
  if (maxPrice !== undefined && maxPriceOk) assign('max_price', maxPrice);

  const minPrice = args.min_price;
  const minPriceOk = minPrice === undefined ? undefined : priceSupported(minPrice, originalQuery);
  if (minPrice !== undefined && minPriceOk) assign('min_price', minPrice);

  const hasGroundedPrice =
    grounded.min_price !== undefined || grounded.max_price !== undefined;
  if (args.currency && hasGroundedPrice && currencySupported(args.currency, originalQuery)) {
    assign('currency', args.currency);
  }

  if (args.sort && sortSupported(args.sort, originalQuery)) {
    assign('sort', args.sort);
  }

  if (args.limit !== undefined && limitSupported(args.limit, originalQuery)) {
    assign('limit', args.limit);
  }

  if (args.country && countrySupported(args.country, tokens)) {
    assign('country', args.country);
  }
  if (
    grounded.country &&
    args.postal_code &&
    postalSupported(args.postal_code, originalQuery)
  ) {
    assign('postal_code', args.postal_code);
  }

  if (args.details === true && /\bdetails?\b/i.test(originalQuery)) {
    assign('details', true);
  }

  const groundedBrands = args.brands?.filter((brand) =>
    phraseSupported(brand, tokens)
  );
  if (groundedBrands?.length) assign('brands', groundedBrands);

  const groundedExcludedBrands = args.exclude_brands?.filter((brand) =>
    exclusionSupported(brand, tokens, originalQuery)
  );
  if (groundedExcludedBrands?.length) assign('exclude_brands', groundedExcludedBrands);

  const groundedFeatures = args.required_features?.filter((feature) =>
    phraseSupported(feature, tokens)
  );
  if (groundedFeatures?.length) assign('required_features', groundedFeatures);

  const groundedExclusions = args.exclusions?.filter((exclusion) =>
    exclusionSupported(exclusion, tokens, originalQuery)
  );
  if (groundedExclusions?.length) assign('exclusions', groundedExclusions);

  if (args.color && colorSupported(args.color, tokens)) {
    assign('color', args.color);
  }

  if (args.size && sizeSupported(args.size, originalQuery, tokens)) {
    assign('size', args.size);
  }

  if (args.free_shipping === true && shippingSupported(originalQuery)) {
    assign('free_shipping', true);
  }

  if (args.min_rating !== undefined && ratingSupported(args.min_rating, originalQuery)) {
    assign('min_rating', args.min_rating);
  }

  return grounded;
}
