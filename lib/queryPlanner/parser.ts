// ── Deterministic FunctionGemma plan parser + regex fallback ───────────
//
// FunctionGemma emits calls in the form:
//
//   <start_function_call>call:plan_shopping_search{brand:<escape>sony<escape>,clean_query:<escape>headphones<escape>,condition:<escape>used<escape>,sort:<escape>relevance<escape>}<end_function_call>
//
// Strings are delimited by `<escape>`, nested objects/arrays have no quote
// characters, and numbers/booleans are bare literals. The shared FunctionGemma
// extractor parses that grammar; this module validates against the planner
// schema and provides a deterministic regex/keyword fallback for when WebGPU
// or the model weights are unavailable.

import { extractFunctionCalls } from '@/lib/webllm/functiongemma';
import { KNOWN_BRANDS } from '@/search/planner';
import {
  PLAN_SHOPPING_SEARCH_FUNCTION,
  shoppingSearchPlanSchema,
  type ShoppingCondition,
  type ShoppingSearchPlan,
  type ShoppingSort,
} from './types';

function normalizeTerm(value: string): string {
  return value
    .replace(/^[\s"'`]+|[\s"'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueTerms(values: unknown): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const term = normalizeTerm(value);
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(term);
  }
  return result.length ? result : undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const cleaned = value.replace(/[$,\s]/g, '');
    if (/^\d+(?:\.\d+)?$/.test(cleaned)) return Number(cleaned);
  }
  return undefined;
}

/** Normalize raw parsed arguments before Zod validation. */
function normalizeParsedArgs(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const source = raw as Record<string, unknown>;
  const include = uniqueTerms(source.include);
  const exclude = uniqueTerms(source.exclude);
  const excluded = new Set((exclude ?? []).map((term) => term.toLowerCase()));
  const includeFiltered = include?.filter((term) => !excluded.has(term.toLowerCase()));

  const cleanQuery =
    typeof source.clean_query === 'string'
      ? normalizeTerm(source.clean_query)
      : typeof source.query === 'string'
        ? normalizeTerm(source.query)
        : '';

  const condition =
    typeof source.condition === 'string'
      ? source.condition.trim().toLowerCase().replace(/[\s-]+/g, '_')
      : 'any';
  const sort =
    typeof source.sort === 'string'
      ? source.sort.trim().toLowerCase().replace(/[\s-]+/g, '_')
      : 'relevance';

  const normalized: Record<string, unknown> = {
    clean_query: cleanQuery,
    condition: condition === 'openbox' ? 'open_box' : condition,
    sort,
  };
  if (includeFiltered?.length) normalized.include = includeFiltered;
  if (exclude?.length) normalized.exclude = exclude;
  if (typeof source.brand === 'string' && normalizeTerm(source.brand)) {
    normalized.brand = normalizeTerm(source.brand);
  }
  if (typeof source.identifier === 'string' && normalizeTerm(source.identifier)) {
    normalized.identifier = normalizeTerm(source.identifier);
  }
  const min = numberOrUndefined(source.price_min ?? source.min_price);
  const max = numberOrUndefined(source.price_max ?? source.max_price);
  if (min !== undefined) normalized.price_min = min;
  if (max !== undefined) normalized.price_max = max;
  return normalized;
}

/** Validate raw plan arguments; returns null when the call is malformed. */
export function validateShoppingPlanArgs(raw: unknown): ShoppingSearchPlan | null {
  const result = shoppingSearchPlanSchema.safeParse(normalizeParsedArgs(raw));
  return result.success ? result.data : null;
}

/** Parse the first valid `plan_shopping_search` call from raw model output. */
export function parseShoppingSearchPlan(raw: string): ShoppingSearchPlan | null {
  for (const call of extractFunctionCalls(raw)) {
    if (call.name !== PLAN_SHOPPING_SEARCH_FUNCTION) continue;
    const plan = validateShoppingPlanArgs(call.arguments);
    if (plan) return plan;
  }
  return null;
}

/** Aliases for callers/tests that name the parser after the model. */
/**
 * A sorted request is an explicit promise, so deterministic sort keywords in
 * the shopper's wording win over a default 'relevance' returned by the small
 * model (a 270M model can miss "cheapest" when the query is long).
 */
export function applyExplicitSortCue(
  query: string,
  plan: ShoppingSearchPlan
): ShoppingSearchPlan {
  if (plan.sort !== 'relevance') return plan;
  for (const { pattern, sort } of SORT_PATTERNS) {
    if (pattern.test(query)) return { ...plan, sort };
  }
  return plan;
}

export const parsePlanCall = parseShoppingSearchPlan;
export const parseFunctionGemmaPlan = parseShoppingSearchPlan;

function parsePriceValue(raw: string): number | undefined {
  const cleaned = raw.trim().toLowerCase().replace(/[$,\s]/g, '');
  const match = cleaned.match(/^(\d+(?:\.\d+)?)(k)?$/);
  if (!match) return undefined;
  const value = Number(match[1]) * (match[2] ? 1000 : 1);
  return Number.isFinite(value) ? value : undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SORT_PATTERNS: Array<{ pattern: RegExp; sort: ShoppingSort }> = [
  {
    pattern:
      /\b(?:cheapest(?:\s+first)?|lowest\s+price(?:\s+first)?|lowest\s+first|price\s*(?:low(?:est)?\s+to\s+high|ascending)|sort\s+by\s+price\s+low\s+to\s+high)\b/i,
    sort: 'price_asc',
  },
  {
    pattern:
      /\b(?:most\s+expensive(?:\s+first)?|highest\s+price(?:\s+first)?|price\s*(?:high(?:est)?\s+to\s+low|descending)|sort\s+by\s+price\s+high\s+to\s+low)\b/i,
    sort: 'price_desc',
  },
  {
    pattern:
      /\b(?:best[\s-]rated|highest[\s-]rated|top[\s-]rated|top\s+rating|best\s+rated|sort\s+by\s+rating)\b/i,
    sort: 'rating',
  },
];

const CONDITION_PATTERNS: Array<{ pattern: RegExp; condition: ShoppingCondition }> = [
  {
    pattern: /\b(?:open[\s-]*box|opened\s+box|ob)\b/i,
    condition: 'open_box',
  },
  {
    pattern:
      /\b(?:certified\s+refurbished|manufacturer\s+refurbished|refurbished|renewed|refurb)\b/i,
    condition: 'refurbished',
  },
  {
    pattern:
      /\b(?:pre[\s-]*owned|second[\s-]*hand|secondhand|used|gently\s+used)\b/i,
    condition: 'used',
  },
  {
    // "New Balance" is a brand, not a condition; avoid eating it.
    pattern: /\b(?:brand[\s-]*new|sealed(?:\s+new)?|bnib|new(?!\s+balance))\b/i,
    condition: 'new',
  },
];

function stripMatch(text: string, pattern: RegExp): string {
  return text.replace(pattern, ' ');
}

function extractExclusions(original: string): {
  terms: string[];
  cleaned: string;
} {
  const terms: string[] = [];
  let cleaned = original;

  const pushTerm = (raw: string) => {
    const term = normalizeTerm(
      raw
        .replace(/^(?:any|the|a|an)\s+/i, '')
        .replace(/\b(?:please|thanks)\b.*$/i, '')
    );
    if (!term || term.length > 80) return;
    const lower = term.toLowerCase();
    if (!terms.some((existing) => existing.toLowerCase() === lower)) {
      terms.push(term);
    }
  };

  const clausePattern =
    /\b(?:no|not|without|skip)\s+([^,.;]+?)(?=\s+(?:and|but|with|under|over|below|above|for|in|on|from|to)\b|[,.;]|$)/gi;
  for (const match of [...original.matchAll(clausePattern)]) {
    pushTerm(match[1]);
  }

  const nonPattern = /\bnon[-\s]?([a-z][a-z0-9\s]*?)(?=\s+(?:and|but|with|under|over|below|above|for|in|on|from|to)\b|[,.;]|$)/gi;
  for (const match of [...original.matchAll(nonPattern)]) {
    pushTerm(match[1]);
  }

  cleaned = cleaned
    .replace(clausePattern, ' ')
    .replace(nonPattern, ' ');

  return { terms, cleaned };
}

/**
 * Units that mark a number as a measurement, not a price. Without this
 * "less than 10000 BTU" is parsed as `price_max: 10000` and "BTU" is left
 * dangling in the query.
 */
const NON_PRICE_UNIT_PATTERN =
  /^\s*(?:btu(?:s)?|watts?|kw|kwh|wh|mah|pa|kpa|psi|cfm|gpm|rpm|hz|khz|mhz|ghz|volts?|amps?|db|decibels?|inches?|in\.|cm|mm|feet|foot|ft|lbs?|pounds?|kg|grams?|oz|gallons?|gal|liters?|ml|sq\.?\s*ft|square\s+feet|cu\.?\s*ft|cubic\s+feet|gb|tb|mb|mp|megapixels?|pieces?|pcs|pack|count)\b/i;

function parsePriceMatch(
  source: string,
  match: RegExpMatchArray,
  rawValue: string
): number | undefined {
  const end = (match.index ?? 0) + match[0].length;
  // A bare "$100" is a price even if a unit word follows; "10000 BTU" is not.
  if (!match[0].includes('$') && NON_PRICE_UNIT_PATTERN.test(source.slice(end))) {
    return undefined;
  }
  return parsePriceValue(rawValue);
}

function extractPrice(original: string): {
  min?: number;
  max?: number;
  cleaned: string;
} {
  let cleaned = original;
  let min: number | undefined;
  let max: number | undefined;

  const rangePattern =
    /\b(?:between|from)\s+\$?(\d+(?:\.\d+)?k?)\s*(?:and|to|-|–|—)\s*\$?(\d+(?:\.\d+)?k?)\b/i;
  const range = original.match(rangePattern);
  if (range) {
    const a = parsePriceMatch(original, range, range[1]);
    const b = parsePriceMatch(original, range, range[2]);
    if (a === undefined || b === undefined) {
      // "between 8000 and 12000 BTU" is a measurement range, not money.
      return { min, max, cleaned };
    }
    min = Math.min(a, b);
    max = Math.max(a, b);
    cleaned = stripMatch(cleaned, rangePattern);
  } else {
    const maxPattern =
      /\b(?:under|below|less\s+than|at\s+most|up\s+to|max(?:imum)?|within|budget(?:\s+of)?)\s*\$?(\d+(?:\.\d+)?k?)\b/i;
    const maxMatch = original.match(maxPattern);
    if (maxMatch) {
      max = parsePriceMatch(original, maxMatch, maxMatch[1]);
      if (max !== undefined) cleaned = stripMatch(cleaned, maxPattern);
    }
    const minPattern =
      /\b(?:over|above|more\s+than|at\s+least|min(?:imum)?|starting\s+at|from)\s*\$?(\d+(?:\.\d+)?k?)\b/i;
    const minMatch = original.match(minPattern);
    if (minMatch) {
      min = parsePriceMatch(original, minMatch, minMatch[1]);
      if (min !== undefined) cleaned = stripMatch(cleaned, minPattern);
    }
  }

  // "$30-$60" / "$30 - $60"
  const dashPattern = /\$(\d+(?:\.\d+)?k?)\s*(?:-|–|—|to)\s*\$?(\d+(?:\.\d+)?k?)/i;
  const dash = cleaned.match(dashPattern);
  if (dash && min === undefined && max === undefined) {
    const a = parsePriceValue(dash[1]);
    const b = parsePriceValue(dash[2]);
    if (a !== undefined && b !== undefined) {
      min = Math.min(a, b);
      max = Math.max(a, b);
    }
    cleaned = stripMatch(cleaned, dashPattern);
  }

  return { min, max, cleaned };
}

function extractCondition(original: string): {
  condition: ShoppingCondition;
  cleaned: string;
} {
  let condition: ShoppingCondition = 'any';
  let cleaned = original;
  for (const { pattern, condition: candidate } of CONDITION_PATTERNS) {
    if (pattern.test(cleaned)) {
      if (condition === 'any') condition = candidate;
      cleaned = stripMatch(cleaned, pattern);
    }
  }
  return { condition, cleaned };
}

function extractBrand(original: string): string | undefined {
  const lower = original.toLowerCase();
  const brands = [...KNOWN_BRANDS]
    .map((brand) => ({ brand, lower: brand.toLowerCase() }))
    .sort((a, b) => b.lower.length - a.lower.length);
  for (const { brand, lower: candidate } of brands) {
    const pattern = new RegExp(`(?:^|\\b)${escapeRegExp(candidate)}(?:\\b|$)`, 'i');
    if (pattern.test(lower)) return brand;
  }
  return undefined;
}

function extractIdentifier(original: string): string | undefined {
  // UPC/EAN/GTIN (12–14 digits) or ISBN-10/13.
  const numeric = original.match(/\b(?:97[89]\d{10}|\d{12,14})\b/);
  if (numeric) return numeric[0];
  const isbn = original.match(/\bISBN(?:-1[03])?:?\s*((?:97[89])?\d[\d-]{8,15}[\dXx])\b/i);
  if (isbn) return isbn[1].replace(/-/g, '');
  // Manufacturer model numbers such as WH1000XM5 or RTX4070.
  const model = original.match(/\b(?=[A-Z0-9-]*[A-Z])(?=[A-Z0-9-]*\d)[A-Z]{1,6}-?\d{2,}[A-Z0-9-]*\b/);
  return model?.[0];
}

function extractInclude(original: string): string[] | undefined {
  const include: string[] = [];
  const withPattern =
    /\b(?:with|having|includes?|featuring|must\s+have)\s+([^,.;]+?)(?=\s+(?:under|over|below|above|for|from|in|on|not|without|no)\b|[,.;]|$)/gi;
  for (const match of [...original.matchAll(withPattern)]) {
    const phrase = normalizeTerm(match[1]);
    if (!phrase) continue;
    for (const part of phrase.split(/\s+(?:and|&)\s+/i)) {
      const term = normalizeTerm(part);
      if (term && term.length <= 80) include.push(term);
    }
  }
  const unique = [...new Set(include.map((term) => term.toLowerCase()))].map(
    (lower) => include.find((term) => term.toLowerCase() === lower)!
  );
  return unique.length ? unique : undefined;
}

/**
 * Numeric measurement constraints ("less than 10000 BTU", "under 20 inches")
 * stay as include hints rather than prices, so the facet resolver can turn
 * them into a range on the discovered specification facet.
 */
const MEASUREMENT_CONSTRAINT_PATTERN =
  /\b(?:under|below|less\s+than|at\s+most|up\s+to|over|above|more\s+than|at\s+least)\s+\d[\d,]*(?:\.\d+)?\s*(?:btu(?:s)?|watts?|kw|kwh|wh|mah|pa|kpa|psi|cfm|gpm|rpm|hz|khz|mhz|ghz|volts?|amps?|db|decibels?|inches?|in\.|cm|mm|feet|foot|ft|lbs?|pounds?|kg|grams?|oz|gallons?|gal|liters?|ml|sq\.?\s*ft|square\s+feet|cu\.?\s*ft|cubic\s+feet|gb|tb|mb|mp|megapixels?|pieces?|pcs|pack)\b/gi;

function extractMeasurementInclude(original: string): string[] {
  return [...original.matchAll(MEASUREMENT_CONSTRAINT_PATTERN)]
    .map((match) => normalizeTerm(match[0]))
    .filter((term) => term.length > 0 && term.length <= 80);
}

function cleanQueryText(text: string): string {
  return normalizeTerm(
    text
      .replace(/\b(?:please|thanks|thank you)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[,.;:\-\s]+|[,.;:\-\s]+$/g, '')
  );
}

/**
 * Deterministic regex/keyword fallback planner. Used while WebGPU weights
 * download, when WebGPU is unavailable, or when a model call fails validation.
 */
export function fallbackParseShoppingPlan(query: string): ShoppingSearchPlan {
  const original = query.trim();
  if (!original) {
    return {
      clean_query: '',
      condition: 'any',
      sort: 'relevance',
    };
  }

  let working = original;

  let sort: ShoppingSort = 'relevance';
  for (const { pattern, sort: candidate } of SORT_PATTERNS) {
    if (pattern.test(working)) {
      sort = candidate;
      working = stripMatch(working, pattern);
      break;
    }
  }

  const exclusion = extractExclusions(working);
  working = exclusion.cleaned;

  const conditionResult = extractCondition(working);
  working = conditionResult.cleaned;

  const price = extractPrice(working);
  working = price.cleaned;

  const include = uniqueTerms([
    ...(extractInclude(original) ?? []),
    ...extractMeasurementInclude(original),
  ]);
  const brand = extractBrand(original);
  const identifier = extractIdentifier(original);

  const cleanQuery = cleanQueryText(working) || original;

  const plan: ShoppingSearchPlan = {
    clean_query: cleanQuery,
    condition: conditionResult.condition,
    sort,
  };
  if (include?.length) plan.include = include;
  if (exclusion.terms.length) plan.exclude = exclusion.terms;
  if (brand) plan.brand = brand;
  if (identifier) plan.identifier = identifier;
  if (price.min !== undefined) plan.price_min = price.min;
  if (price.max !== undefined) plan.price_max = price.max;
  return plan;
}

export type PlanParseSource = 'functiongemma' | 'fallback';

/**
 * Prefer a valid FunctionGemma call; otherwise use the deterministic fallback.
 * `raw` may be null when the model is unavailable/not ready.
 */
export function parsePlanWithFallback(
  query: string,
  raw?: string | null
): { plan: ShoppingSearchPlan; source: PlanParseSource } {
  if (raw) {
    const parsed = parseShoppingSearchPlan(raw);
    if (parsed) {
      return { plan: applyExplicitSortCue(query, parsed), source: 'functiongemma' };
    }
  }
  return { plan: fallbackParseShoppingPlan(query), source: 'fallback' };
}

export const parseShoppingPlanWithFallback = parsePlanWithFallback;
