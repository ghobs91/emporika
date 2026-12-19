// ── Search URL contract ────────────────────────────────────────────────
//
// Search state is addressable: `/search/results` carries the query, the
// active result filters and the sort order in the query string, so a link
// reproduces exactly what the sender was looking at:
//
//   /search/results?query=mac%20mini&inStock=true&maxPrice=990
//
// Parsing is defensive — this is a user-editable boundary, so unknown keys,
// malformed numbers and stale enum values are dropped rather than trusted.

import { z } from 'zod';
import type { ProductFilters } from '@/lib/filters';
import type { SpecRange } from '@/lib/spec-facets';
import type { RetailerSource } from '@/types/unified';
import { withoutDisabledProviders } from '@/search/providers/availability';

export const SEARCH_RESULTS_PATH = '/search/results';

/** Retailers selectable in the results sidebar, in display order. */
export const RETAILER_SOURCES = [
  'walmart',
  'bestbuy',
  'target',
  'ebay',
  'shopify',
  'etsy',
  'amazon',
  'lowes',
  'backmarket',
] as const satisfies readonly RetailerSource[];

/**
 * Result orderings. `relevance` is the default and the label shoppers expect
 * from a shopping search ("Best Match" at Best Buy/Walmart): it is the
 * server's own ranking, which includes query-relevance tiers, and re-sorts
 * nothing on the client.
 */
export const SORT_OPTIONS = [
  'relevance',
  'most-popular',
  'price-asc',
  'price-desc',
  'rating-desc',
] as const;

export type SearchSortOption = (typeof SORT_OPTIONS)[number];

/**
 * Default ordering. `relevance` (shown as "Best Match") is the server's
 * deterministic ranking, so the first page shows the products the query
 * actually names rather than the most-reviewed relative.
 */
export const DEFAULT_SORT: SearchSortOption = 'relevance';

const sourceSchema = z.enum(RETAILER_SOURCES);
const sortSchema = z.enum(SORT_OPTIONS);
const shippingSpeedSchema = z.enum(['free', 'twoDay', 'twoThreeDay']);
const conditionSchema = z.enum(['new', 'used', 'refurbished', 'open_box']);

/** Keeps one hand-edited URL from producing an unbounded client-side filter. */
const MAX_LIST_VALUES = 20;

/**
 * Specification facets ride in per-key parameters (`spec.shape=Round|Square`,
 * `specRange.height=in|12..36`) instead of one packed string: the slug is the
 * key the filter matches, and a value can contain a pipe-safe comma, a space or
 * a quote without needing an escape scheme.
 */
const SPEC_PARAM_PREFIX = 'spec.';
const SPEC_RANGE_PARAM_PREFIX = 'specRange.';
/** The panel offers five; a few extra let a shared link survive its own state. */
const MAX_SPEC_KEYS = 8;
const SPEC_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SPEC_MAX_KEY_LENGTH = 40;
const SPEC_MAX_VALUE_LENGTH = 60;
// The unit is written as the listings state it ("Pa", "kPa", "mAh", "sq ft"),
// so it is not lowercased and may contain a space, a slash or a degree sign.
const SPEC_RANGE_PATTERN = /^(?:([A-Za-z\u00b0\u00b5%][A-Za-z0-9\u00b0\u00b5%/ .-]{0,11})\|)?(-?\d+(?:\.\d+)?)?\.\.(-?\d+(?:\.\d+)?)?$/;

export interface SearchUrlState {
  query: string;
  filters: ProductFilters;
  /**
   * Selected retailers. Every retailer is the default, so `sources` is only
   * written to the URL when the set has actually been narrowed.
   */
  sources: RetailerSource[];
  sort: SearchSortOption;
}

/** Query-string keys, in the order they are written. */
export const SEARCH_URL_KEYS = {
  query: 'query',
  availableOnline: 'inStock',
  onSale: 'onSale',
  freeShipping: 'freeShipping',
  hasReviews: 'hasReviews',
  minPrice: 'minPrice',
  maxPrice: 'maxPrice',
  minRating: 'minRating',
  shippingSpeed: 'shippingSpeed',
  categories: 'categories',
  brands: 'brands',
  conditions: 'conditions',
  colors: 'colors',
  sizes: 'sizes',
  features: 'features',
  merchants: 'merchants',
  sources: 'sources',
  sort: 'sort',
} as const;

// ── Parsing helpers ────────────────────────────────────────────────────

/** Only `true` / `1` turn a switch on; anything else leaves it off. */
function parseFlag(value: string | null): boolean | undefined {
  if (value === null) return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' ? true : undefined;
}

/**
 * Non-negative finite numbers only. Currency formatting is tolerated so a
 * hand-edited `?maxPrice=$990` still works, but signs and junk are rejected
 * rather than silently re-interpreted.
 */
function parseAmount(value: string | null): number | undefined {
  if (value === null) return undefined;
  const cleaned = value.replace(/[$,\s]/g, '');
  if (!/^\d*\.?\d+$/.test(cleaned)) return undefined;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseList(value: string | null): string[] | undefined {
  if (value === null) return undefined;
  const values = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const unique = Array.from(new Set(values)).slice(0, MAX_LIST_VALUES);
  return unique.length > 0 ? unique : undefined;
}

/**
 * Feature tags are free text from the payloads and routinely contain commas
 * ("20,000 Pa"), so this list is pipe-separated: a comma-joined list would read
 * that one tag back as two.
 */
function parsePipeList(value: string | null): string[] | undefined {
  if (value === null) return undefined;
  const values = value
    .split('|')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.length <= 80);
  const unique = Array.from(new Set(values)).slice(0, MAX_LIST_VALUES);
  return unique.length > 0 ? unique : undefined;
}

function parseEnumList<T extends string>(
  value: string | null,
  schema: z.ZodType<T>
): T[] | undefined {
  const values = parseList(value);
  if (!values) return undefined;
  const parsed = values
    .map((entry) => schema.safeParse(entry))
    .flatMap((result) => (result.success ? [result.data] : []));
  return parsed.length > 0 ? parsed : undefined;
}

function parseEnum<T extends string>(
  value: string | null,
  schema: z.ZodType<T>
): T | undefined {
  if (value === null) return undefined;
  const result = schema.safeParse(value.trim());
  return result.success ? result.data : undefined;
}

/**
 * Values selected in the specification facets, keyed by spec slug. Keys are
 * taken from the URL itself (unlike the fixed `SEARCH_URL_KEYS`), so they are
 * validated as slugs and capped at the number of facets the panel can show.
 */
function parseSpecSelections(params: URLSearchParams): Record<string, string[]> | undefined {
  const specs: Record<string, string[]> = {};
  for (const [rawKey, rawValue] of params) {
    if (Object.keys(specs).length >= MAX_SPEC_KEYS) break;
    if (!rawKey.startsWith(SPEC_PARAM_PREFIX)) continue;
    const key = rawKey.slice(SPEC_PARAM_PREFIX.length);
    if (key.length > SPEC_MAX_KEY_LENGTH || !SPEC_KEY_PATTERN.test(key)) continue;
    const values = rawValue
      .split('|')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && entry.length <= SPEC_MAX_VALUE_LENGTH);
    const unique = Array.from(new Set(values)).slice(0, MAX_LIST_VALUES);
    if (unique.length > 0) specs[key] = unique;
  }
  return Object.keys(specs).length > 0 ? specs : undefined;
}

/**
 * Numeric spec bounds, written as `unit|min..max` (either bound may be empty).
 * The unit is carried so a chip can say "12–36 in" without the result set.
 */
function parseSpecRanges(params: URLSearchParams): Record<string, SpecRange> | undefined {
  const ranges: Record<string, SpecRange> = {};
  for (const [rawKey, rawValue] of params) {
    if (Object.keys(ranges).length >= MAX_SPEC_KEYS) break;
    if (!rawKey.startsWith(SPEC_RANGE_PARAM_PREFIX)) continue;
    const key = rawKey.slice(SPEC_RANGE_PARAM_PREFIX.length);
    if (key.length > SPEC_MAX_KEY_LENGTH || !SPEC_KEY_PATTERN.test(key)) continue;
    const match = SPEC_RANGE_PATTERN.exec(rawValue.trim());
    if (!match) continue;
    const unit = match[1] || undefined;
    const min = match[2] !== undefined ? Number(match[2]) : undefined;
    const max = match[3] !== undefined ? Number(match[3]) : undefined;
    if (min === undefined && max === undefined) continue;
    if (min !== undefined && !Number.isFinite(min)) continue;
    if (max !== undefined && !Number.isFinite(max)) continue;
    if (min !== undefined && max !== undefined && min > max) continue;
    ranges[key] = { min, max, unit };
  }
  return Object.keys(ranges).length > 0 ? ranges : undefined;
}

/**
 * `sources` narrows the result set. Unknown and disabled ids are dropped; an
 * empty result falls back to every *enabled* retailer, so a shared link that
 * names only an unavailable retailer still shows results instead of an empty
 * page.
 */
function parseSources(value: string | null): RetailerSource[] {
  const parsed = parseEnumList(value, sourceSchema);
  const enabled = withoutDisabledProviders(parsed ?? []);
  return enabled.length > 0 ? enabled : withoutDisabledProviders([...RETAILER_SOURCES]);
}

// ── Public API ─────────────────────────────────────────────────────────

export function parseSearchParams(params: URLSearchParams): SearchUrlState {
  const get = (key: keyof typeof SEARCH_URL_KEYS) =>
    params.get(SEARCH_URL_KEYS[key]);

  const minRating = parseAmount(get('minRating'));
  const minPrice = parseAmount(get('minPrice'));
  const maxPrice = parseAmount(get('maxPrice'));

  const filters: ProductFilters = {
    availableOnline: parseFlag(get('availableOnline')),
    onSale: parseFlag(get('onSale')),
    freeShipping: parseFlag(get('freeShipping')),
    hasReviews: parseFlag(get('hasReviews')),
    minPrice,
    maxPrice,
    // Ratings live on a 0–5 scale; anything outside it is ignored.
    minRating:
      minRating !== undefined && minRating <= 5 ? minRating : undefined,
    shippingSpeed: parseEnum(get('shippingSpeed'), shippingSpeedSchema),
    categories: parseList(get('categories')),
    brands: parseList(get('brands')),
    conditions: parseEnumList(get('conditions'), conditionSchema),
    // Colour and size values are free text ("Heather Grey", "XX-Large"),
    // pipe-separated like features so values containing commas stay intact.
    colors: parsePipeList(get('colors')),
    sizes: parsePipeList(get('sizes')),
    // Feature tags and merchant store names are free text from the payloads,
    // so they are read back verbatim rather than coerced into an enum.
    features: parsePipeList(get('features')),
    merchants: parsePipeList(get('merchants')),
    specs: parseSpecSelections(params),
    specRanges: parseSpecRanges(params),
  };

  // Drop the keys that resolved to undefined so callers can compare cleanly.
  for (const key of Object.keys(filters) as Array<keyof ProductFilters>) {
    if (filters[key] === undefined) delete filters[key];
  }

  return {
    query: (get('query') ?? '').trim(),
    filters,
    sources: parseSources(get('sources')),
    sort: parseEnum(get('sort'), sortSchema) ?? DEFAULT_SORT,
  };
}

/**
 * Serialize search state to the canonical query string. Defaults are omitted
 * so the URL stays as short as the state allows, and the order mirrors
 * `SEARCH_URL_KEYS` (query first, then filters, then sort).
 */
export function buildSearchParams(state: SearchUrlState): URLSearchParams {
  const params = new URLSearchParams();
  const { filters } = state;

  if (state.query.trim()) params.set(SEARCH_URL_KEYS.query, state.query.trim());

  if (filters.availableOnline) params.set(SEARCH_URL_KEYS.availableOnline, 'true');
  if (filters.onSale) params.set(SEARCH_URL_KEYS.onSale, 'true');
  if (filters.freeShipping) params.set(SEARCH_URL_KEYS.freeShipping, 'true');
  if (filters.hasReviews) params.set(SEARCH_URL_KEYS.hasReviews, 'true');

  if (filters.minPrice !== undefined) {
    params.set(SEARCH_URL_KEYS.minPrice, String(filters.minPrice));
  }
  if (filters.maxPrice !== undefined) {
    params.set(SEARCH_URL_KEYS.maxPrice, String(filters.maxPrice));
  }
  if (filters.minRating !== undefined) {
    params.set(SEARCH_URL_KEYS.minRating, String(filters.minRating));
  }
  if (filters.shippingSpeed) {
    params.set(SEARCH_URL_KEYS.shippingSpeed, filters.shippingSpeed);
  }
  if (filters.categories?.length) {
    params.set(SEARCH_URL_KEYS.categories, filters.categories.join(','));
  }
  if (filters.brands?.length) {
    params.set(SEARCH_URL_KEYS.brands, filters.brands.join(','));
  }
  if (filters.conditions?.length) {
    params.set(SEARCH_URL_KEYS.conditions, filters.conditions.join(','));
  }
  if (filters.colors?.length) {
    params.set(SEARCH_URL_KEYS.colors, filters.colors.join('|'));
  }
  if (filters.sizes?.length) {
    params.set(SEARCH_URL_KEYS.sizes, filters.sizes.join('|'));
  }
  if (filters.features?.length) {
    params.set(SEARCH_URL_KEYS.features, filters.features.join('|'));
  }
  if (filters.merchants?.length) {
    params.set(SEARCH_URL_KEYS.merchants, filters.merchants.join('|'));
  }
  // Spec facets are written key by key, sorted, so the same filter state always
  // produces the same URL (tracked-search identity depends on it).
  for (const key of Object.keys(filters.specs ?? {}).sort()) {
    const values = (filters.specs ?? {})[key];
    if (!values?.length) continue;
    params.set(`${SPEC_PARAM_PREFIX}${key}`, values.join('|'));
  }
  for (const key of Object.keys(filters.specRanges ?? {}).sort()) {
    const range = (filters.specRanges ?? {})[key];
    if (!range || (range.min === undefined && range.max === undefined)) continue;
    const bounds = `${range.min ?? ''}..${range.max ?? ''}`;
    params.set(
      `${SPEC_RANGE_PARAM_PREFIX}${key}`,
      range.unit ? `${range.unit}|${bounds}` : bounds
    );
  }

  // Retailers are written in canonical order, and only when narrowed.
  const sources = withoutDisabledProviders(state.sources)
    .filter((source): source is (typeof RETAILER_SOURCES)[number] =>
      (RETAILER_SOURCES as readonly RetailerSource[]).includes(source)
    )
    .sort(
      (a, b) => RETAILER_SOURCES.indexOf(a) - RETAILER_SOURCES.indexOf(b)
    );
  // Compare against the *enabled* set, so "all retailers" stays implicit even
  // while some are disabled.
  const enabledSources = withoutDisabledProviders([...RETAILER_SOURCES]);
  if (sources.length > 0 && sources.length < enabledSources.length) {
    params.set(SEARCH_URL_KEYS.sources, sources.join(','));
  }

  if (state.sort !== DEFAULT_SORT) {
    params.set(SEARCH_URL_KEYS.sort, state.sort);
  }

  return params;
}

/**
 * Canonical query string. Spaces are written as `%20` (rather than the
 * `URLSearchParams` default of `+`) and list separators stay as literal
 * commas, so shared links read the way they were typed.
 *
 * Comma is a list separator here, so `categories` and `brands` values
 * cannot themselves contain one — a value with a comma would split on the
 * way back in. Retailer ids, conditions and shipping speeds are unaffected.
 */
export function buildSearchQueryString(state: SearchUrlState): string {
  return buildSearchParams(state)
    .toString()
    .replace(/\+/g, '%20')
    .replace(/%2C/gi, ',');
}

/** Full href for a search state. */
export function buildSearchUrl(state: SearchUrlState): string {
  const queryString = buildSearchQueryString(state);
  return queryString ? `${SEARCH_RESULTS_PATH}?${queryString}` : SEARCH_RESULTS_PATH;
}
