import { UnifiedProduct } from '@/types/unified';
import {
  matchesSpecRange,
  matchesSpecValues,
  type SpecRange,
} from '@/lib/spec-facets';
import {
  getProductColorValues,
  getProductSizeValues,
  matchesVariantFilters,
  normalizeAxisValue,
  sortSizeValues,
} from '@/lib/variant-options';

export interface ProductFilters {
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
  onSale?: boolean;
  freeShipping?: boolean;
  availableOnline?: boolean;
  hasReviews?: boolean;
  shippingSpeed?: 'free' | 'twoDay' | 'twoThreeDay';
  categories?: string[];
  brands?: string[];
  conditions?: string[];
  /** Colour values selected from variant options or stated colour specs. */
  colors?: string[];
  /** Size values selected from variant options or stated size specs. */
  sizes?: string[];
  /** Feature tags mined from the retailer payloads ("Roller Mop"). */
  features?: string[];
  /** Merchants selling through Shopify's catalog ("target", "Lowe's"). */
  merchants?: string[];
  /**
   * Specification facets selected by value, keyed by the spec slug
   * (`{ shape: ['Round'] }`). Values OR together inside one key and keys AND
   * together, because two shapes are alternatives while two dimensions are
   * constraints.
   */
  specs?: Record<string, string[]>;
  /**
   * Numeric specification bounds, keyed by spec slug and expressed in the
   * facet's canonical unit (inches for length, pounds for weight).
   */
  specRanges?: Record<string, SpecRange>;
}

export interface PriceBucket {
  label: string;
  min: number;
  max?: number;
}

export const PRICE_BUCKETS: PriceBucket[] = [
  { label: 'Under $25', min: 0, max: 25 },
  { label: '$25 - $49.99', min: 25, max: 50 },
  { label: '$50 - $99.99', min: 50, max: 100 },
  { label: '$100 - $249.99', min: 100, max: 250 },
  { label: '$250 - $499.99', min: 250, max: 500 },
  { label: 'Over $500', min: 500 },
];

export const RATING_OPTIONS: { label: string; value: number | undefined }[] = [
  { label: '4★ & up', value: 4 },
  { label: '3★ & up', value: 3 },
  { label: '2★ & up', value: 2 },
  { label: '1★ & up', value: 1 },
  { label: 'Any rating', value: undefined },
];

/**
 * Minimum-rating choices offered as segmented pills, highest first. The
 * `undefined` entry is the reset option and always leads the list.
 */
export const RATING_PILLS: { label: string; value: number | undefined }[] = [
  { label: 'All', value: undefined },
  { label: '4+', value: 4 },
  { label: '3+', value: 3 },
  { label: '2+', value: 2 },
  { label: '1+', value: 1 },
];

export const SHIPPING_SPEED_OPTIONS: { label: string; value: ProductFilters['shippingSpeed'] }[] = [
  { label: 'Free shipping', value: 'free' },
  { label: '2-day shipping', value: 'twoDay' },
  { label: '2-3 day shipping', value: 'twoThreeDay' },
];

/**
 * Whether a single product satisfies all active filters. Shared by the
 * classic grid and the AI-ranked results so both filter identically.
 */
export function matchesProductFilters(
  product: UnifiedProduct,
  filters: ProductFilters
): boolean {
  // A product with no published price cannot satisfy a price filter. Treating
  // it as -Infinity/Infinity excludes it when a bound is active, which is the
  // honest outcome: we cannot claim it is within budget.
  if (filters.minPrice !== undefined && (product.price ?? -Infinity) < filters.minPrice) {
    return false;
  }
  if (filters.maxPrice !== undefined && (product.price ?? Infinity) >= filters.maxPrice) {
    return false;
  }
  if (
    filters.minRating !== undefined &&
    (product.customerRating ?? 0) < filters.minRating
  ) {
    return false;
  }
  if (
    filters.onSale &&
    (!product.originalPrice || product.originalPrice <= (product.price ?? Infinity))
  ) {
    return false;
  }
  if (
    filters.freeShipping &&
    !product.freeShipping &&
    !product.shipping?.freeShipping
  ) {
    return false;
  }
  if (filters.availableOnline && product.availableOnline === false) {
    return false;
  }
  if (filters.hasReviews && !(product.reviewCount && product.reviewCount > 0)) {
    return false;
  }
  // Facet filters: a product missing the attribute is excluded while the
  // filter is active, matching the rating/review behavior above.
  if (
    filters.categories?.length &&
    (!product.category || !filters.categories.includes(product.category))
  ) {
    return false;
  }
  if (
    filters.brands?.length &&
    (!product.brand || !filters.brands.includes(product.brand))
  ) {
    return false;
  }
  if (
    filters.conditions?.length &&
    (!product.condition || !filters.conditions.includes(product.condition))
  ) {
    return false;
  }
  if (filters.colors?.length || filters.sizes?.length) {
    if (!matchesVariantFilters(product, filters.colors, filters.sizes)) {
      return false;
    }
  }
  // Features are mined per product, so a product whose payload never states a
  // feature cannot satisfy a feature filter — same rule as brand/condition.
  if (filters.features?.length) {
    // The feature checkboxes are alternatives within one facet group, as the
    // sidebar's checkboxes have always been. Tags are compared by their
    // normalized form so "Two-stage" also matches "2 Stage" / "2-Stage".
    const tags = new Set((product.features ?? []).map(normalizeFeatureTag));
    if (!filters.features.some((feature) => tags.has(normalizeFeatureTag(feature)))) {
      return false;
    }
  }
  if (filters.merchants?.length) {
    const labels = productMerchants(product).map((merchant) => merchant.name);
    if (!labels.some((label) => filters.merchants!.includes(label))) return false;
  }
  // Specification facets: the same rule as above, applied to the properties a
  // payload states ("Shape: Round", "Height: 16"). A product that never
  // stated the property is excluded while its filter is active rather than
  // assumed to match.
  if (filters.specs) {
    for (const [key, values] of Object.entries(filters.specs)) {
      if (!values?.length) continue;
      if (!matchesSpecValues(product, key, values)) return false;
    }
  }
  if (filters.specRanges) {
    for (const [key, range] of Object.entries(filters.specRanges)) {
      if (!range || (range.min === undefined && range.max === undefined)) continue;
      if (!matchesSpecRange(product, key, range)) return false;
    }
  }
  // Shipping speed filter
  if (filters.shippingSpeed === 'free') {
    if (!product.freeShipping && !product.shipping?.freeShipping) return false;
  }
  if (filters.shippingSpeed === 'twoDay') {
    const fast =
      product.shipping?.twoDay === true ||
      (product.shipping?.maxDays !== undefined && product.shipping.maxDays <= 2);
    if (!fast) return false;
  }
  if (filters.shippingSpeed === 'twoThreeDay') {
    const fast =
      product.shipping?.twoThreeDay === true ||
      (product.shipping?.maxDays !== undefined && product.shipping.maxDays <= 3);
    if (!fast) return false;
  }
  return true;
}

/**
 * Apply property-based filters to a list of unified products.
 */
export function applyProductFilters(
  products: UnifiedProduct[],
  filters: ProductFilters
): UnifiedProduct[] {
  return products.filter((product) => matchesProductFilters(product, filters));
}

/**
 * Return price buckets that actually contain products from the result set.
 */
export function getAvailablePriceBuckets(
  products: UnifiedProduct[]
): PriceBucket[] {
  return PRICE_BUCKETS.filter((bucket) =>
    products.some((product) => {
      if (product.price === undefined) return false;
      if (product.price < bucket.min) return false;
      if (bucket.max === undefined) return true;
      return product.price < bucket.max;
    })
  );
}

/**
 * Count how many products match each boolean filter option.
 */
export function getFilterCounts(products: UnifiedProduct[]) {
  return {
    onSale: products.filter(
      (p) => p.originalPrice && p.originalPrice > (p.price ?? Infinity)
    ).length,
    freeShipping: products.filter(
      (p) => p.freeShipping || p.shipping?.freeShipping
    ).length,
    availableOnline: products.filter((p) => p.availableOnline !== false).length,
    hasReviews: products.filter((p) => p.reviewCount && p.reviewCount > 0)
      .length,
    twoDay: products.filter(
      (p) =>
        p.shipping?.twoDay === true ||
        (p.shipping?.maxDays !== undefined && p.shipping.maxDays <= 2)
    ).length,
    twoThreeDay: products.filter(
      (p) =>
        p.shipping?.twoThreeDay === true ||
        (p.shipping?.maxDays !== undefined && p.shipping.maxDays <= 3)
    ).length,
  };
}

export interface FacetValue {
  value: string;
  count: number;
}

/**
 * How many filters are currently narrowing the results. Every chip the panel
 * would show counts once, so the mobile "Filters" badge and the panel agree.
 */
export function countActiveFilters(filters: ProductFilters): number {
  let count = 0;
  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) count += 1;
  if (filters.minRating !== undefined) count += 1;
  if (filters.onSale) count += 1;
  if (filters.freeShipping) count += 1;
  if (filters.availableOnline) count += 1;
  if (filters.hasReviews) count += 1;
  if (filters.shippingSpeed) count += 1;
  count += filters.categories?.length ?? 0;
  count += filters.brands?.length ?? 0;
  count += filters.conditions?.length ?? 0;
  count += filters.colors?.length ?? 0;
  count += filters.sizes?.length ?? 0;
  count += filters.features?.length ?? 0;
  count += filters.merchants?.length ?? 0;
  // A spec key is one question ("which shape?"), however many of its values
  // are selected, so it counts once — like price counts once for two bounds.
  count += Object.values(filters.specs ?? {}).filter((values) => values?.length)
    .length;
  count += Object.values(filters.specRanges ?? {}).filter(
    (range) => range.min !== undefined || range.max !== undefined
  ).length;
  return count;
}

/**
 * Group products by a string attribute and count occurrences, most common first.
 */
function countFacet(
  products: UnifiedProduct[],
  select: (product: UnifiedProduct) => string | undefined
): FacetValue[] {
  const counts = new Map<string, number>();
  for (const product of products) {
    const value = select(product);
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return Array.from(counts, ([value, count]) => ({ value, count })).sort(
    (a, b) => b.count - a.count || a.value.localeCompare(b.value)
  );
}

/** Category facets present in the result set, most common first. */
export function getCategoryFacets(products: UnifiedProduct[]): FacetValue[] {
  return countFacet(products, (product) => product.category);
}

/** Brand facets present in the result set, most common first. */
export function getBrandFacets(products: UnifiedProduct[]): FacetValue[] {
  return countFacet(products, (product) => product.brand);
}

/**
 * Retailers whose storefront a shopper recognises, keyed by the normalized form
 * of the seller name Shopify reports. Shopify's catalog carries thousands of
 * one-off merchants ("shopabunda", "PawsDrift"), and turning each of those into
 * a "store" would make the Stores filter a list of strangers; only a store the
 * shopper knows belongs there.
 */
const MAJOR_RETAILERS: Array<[normalized: string, label: string]> = [
  ['home depot', 'Home Depot'],
  ['the home depot', 'Home Depot'],
  ['lowes', 'Lowe\'s'],
  ['target', 'Target'],
  ['etsy', 'Etsy'],
  ['wayfair', 'Wayfair'],
  ['walmart', 'Walmart'],
  ['best buy', 'Best Buy'],
  ['costco', 'Costco'],
  ['sams club', 'Sam\'s Club'],
  ['kohls', "Kohl's"],
  ['macys', "Macy's"],
  ['nordstrom', 'Nordstrom'],
  ['sears', 'Sears'],
  ['staples', 'Staples'],
  ['office depot', 'Office Depot'],
  ['officemax', 'Office Depot'],
  ['petco', 'Petco'],
  ['petsmart', 'PetSmart'],
  ['chewy', 'Chewy'],
  ['ikea', 'IKEA'],
  ['bed bath beyond', 'Bed Bath & Beyond'],
  ['bed bath and beyond', 'Bed Bath & Beyond'],
  ['tractor supply', 'Tractor Supply'],
  ['dicks sporting goods', 'Dick\'s Sporting Goods'],
  ['rei', 'REI'],
  ['academy sports', 'Academy Sports'],
  ['autozone', 'AutoZone'],
  ['advance auto parts', 'Advance Auto Parts'],
  ['oreilly auto parts', "O'Reilly Auto Parts"],
  ['napa auto parts', 'NAPA Auto Parts'],
  ['michaels', "Michaels"],
  ['joann', 'JOANN'],
  ['hobby lobby', 'Hobby Lobby'],
  ['barnes noble', 'Barnes & Noble'],
  ['newegg', 'Newegg'],
  ['qvc', 'QVC'],
  ['hsn', 'HSN'],
  ['overstock', 'Overstock'],
  ['verizon', 'Verizon'],
  ['att', 'AT&T'],
  ['t mobile', 'T-Mobile'],
  ['ulta', 'Ulta Beauty'],
  ['sephora', 'Sephora'],
  ['bath body works', 'Bath & Body Works'],
  ['gamestop', 'GameStop'],
  ['williams sonoma', 'Williams Sonoma'],
  ['pottery barn', 'Pottery Barn'],
  ['crate barrel', 'Crate & Barrel'],
  ['west elm', 'West Elm'],
  ['container store', 'The Container Store'],
  ['sur la table', 'Sur La Table'],
  ['nike', 'Nike'],
  ['adidas', 'adidas'],
  ['lego', 'LEGO'],
];

function normalizeMerchantName(name: string): string {
  return name
    .toLowerCase()
    // "Lowe's" and "Lowes" are one store; the apostrophe is styling.
    .replace(/['’]/g, '')
    .replace(/&/g, ' and ')
    // Retailers spell the same conjunction both ways ("Crate & Barrel",
    // "Crate and Barrel"); the join word is not part of the store's identity.
    .replace(/\band\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * The store a product is sold by, when that store is a retailer a shopper
 * recognises. A Shopify result carries the merchant's own name (`sellerName`),
 * which is the only place an external merchant appears — `source` is still
 * "shopify", so a merchant is never invented as a provider.
 */
export function productMerchant(product: UnifiedProduct): string | undefined {
  return productMerchants(product)[0]?.name;
}

/**
 * Every recognised store selling a product, best offer first.
 *
 * A product merged from several offers is sold by several stores, and a shopper
 * asking "who sells this" means all of them — so the Stores filter and its
 * facets read this list, not just the winning offer's seller. Names still come
 * from a seller field only (never guessed from a title), and a store the shopper
 * would not recognise is dropped exactly as before.
 */
export function productMerchants(
  product: UnifiedProduct
): Array<{ name: string; domain?: string }> {
  if (product.source !== 'shopify') return [];

  const candidates: Array<{ name?: string; domain?: string }> =
    product.merchants?.length
      ? product.merchants
      : [{ name: product.sellerName, domain: product.sellerDomain }];

  const merchants: Array<{ name: string; domain?: string }> = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const name = candidate.name?.trim();
    if (!name) continue;
    const normalized = normalizeMerchantName(name);
    const match = MAJOR_RETAILERS.find(([known]) => {
      const normalizedKnown = normalizeMerchantName(known);
      return (
        normalized === normalizedKnown || normalized.startsWith(`${normalizedKnown} `)
      );
    });
    if (!match || seen.has(match[1])) continue;
    seen.add(match[1]);
    // The offer's own domain wins; falling back to `sellerDomain` is only
    // correct for the store that actually is the card's seller (same name).
    const domain =
      candidate.domain ??
      (name === product.sellerName ? product.sellerDomain : undefined);
    merchants.push(domain ? { name: match[1], domain } : { name: match[1] });
  }
  return merchants;
}

/** A merchant facet plus the storefront its icon is served from. */
export interface MerchantFacet extends FacetValue {
  domain?: string;
}

/** Merchant (store) facets for Shopify's external sellers, most common first. */
export function getMerchantFacets(products: UnifiedProduct[]): MerchantFacet[] {
  const facets = new Map<string, MerchantFacet>();
  for (const product of products) {
    for (const merchant of productMerchants(product)) {
      const existing = facets.get(merchant.name);
      if (existing) {
        existing.count += 1;
        if (!existing.domain && merchant.domain) existing.domain = merchant.domain;
        continue;
      }
      facets.set(merchant.name, {
        value: merchant.name,
        count: 1,
        ...(merchant.domain ? { domain: merchant.domain } : {}),
      });
    }
  }
  return [...facets.values()].sort(
    (a, b) => b.count - a.count || a.value.localeCompare(b.value)
  );
}

const FEATURE_NUMBER_WORDS: Record<string, string> = {
  one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
};

function featureTokens(value: string): string[] {
  return value
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((token) => FEATURE_NUMBER_WORDS[token] ?? token);
}

/**
 * Canonical identity of a mined feature tag: case, punctuation and number words
 * are folded ("Two-stage" == "2 Stage" == "2-Stage") so the same property is
 * not shown as three sparse pills or required in three different spellings.
 */
export function normalizeFeatureTag(value: string): string {
  return featureTokens(value).join(' ');
}

/**
 * A feature tag is usable as a facet only when it reads like a property rather
 * than a pasted title or sentence. Retailer payloads occasionally leak whole
 * product titles into `features` ("Ariens Deluxe 24-in Two-stage Self-propelled
 * Gas Snow Blower"); offering those as filters produces hundreds of one-off
 * white pills that match a single product. Four words / 48 characters keeps
 * genuine labels ("Self-Emptying", "Two-stage", "20,000 Pa") and drops prose.
 */
export function isConciseFeatureFacet(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 48) return false;
  const tokens = featureTokens(trimmed);
  return tokens.length > 0 && tokens.length <= 4;
}

/**
 * A feature only narrows a result set when more than one listing states it;
 * the long tail of one-off spec values is noise, not a facet.
 */
const MIN_FEATURE_PRODUCTS = 2;
/** Keep the Features section scannable even when a rare tag reaches two listings. */
const MAX_FEATURE_FACETS = 24;

/**
 * Feature facets discovered in the result set, most common first. A feature
 * appears only because the payload of some result stated it, so the filter list
 * grows and shrinks with the query. Equivalent spellings are coalesced under
 * the most frequent spelling, with their counts summed. One-off tags and tags
 * that merely repeat a brand or merchant name are omitted: brands and stores
 * already have their own sections, and a single-result filter cannot narrow.
 */
export function getFeatureFacets(products: UnifiedProduct[]): FacetValue[] {
  const excluded = new Set<string>();
  for (const product of products) {
    if (product.brand) excluded.add(normalizeFeatureTag(product.brand));
    if (product.sellerName) excluded.add(normalizeFeatureTag(product.sellerName));
    for (const merchant of productMerchants(product)) {
      excluded.add(normalizeFeatureTag(merchant.name));
    }
  }

  const groups = new Map<string, { total: number; spellings: Map<string, number> }>();
  for (const product of products) {
    const seen = new Set<string>();
    for (const feature of product.features ?? []) {
      const value = feature.trim();
      if (!value || !isConciseFeatureFacet(value)) continue;
      const key = normalizeFeatureTag(value);
      if (!key || excluded.has(key) || seen.has(key)) continue;
      seen.add(key);
      const group = groups.get(key) ?? { total: 0, spellings: new Map<string, number>() };
      group.total += 1;
      group.spellings.set(value, (group.spellings.get(value) ?? 0) + 1);
      groups.set(key, group);
    }
  }
  return Array.from(groups.values(), (group) => {
    const [value] = Array.from(group.spellings.entries()).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
    )[0];
    return { value, count: group.total };
  })
    .filter((facet) => facet.count >= MIN_FEATURE_PRODUCTS)
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, MAX_FEATURE_FACETS);
}

/** Condition facets present in the result set, most common first. */
export function getConditionFacets(products: UnifiedProduct[]): FacetValue[] {
  return countFacet(products, (product) => product.condition);
}

function countAxisFacets(
  products: UnifiedProduct[],
  axis: 'color' | 'size'
): FacetValue[] {
  const counts = new Map<string, { value: string; count: number }>();
  for (const product of products) {
    const values =
      axis === 'color'
        ? getProductColorValues(product)
        : getProductSizeValues(product);
    const seen = new Set<string>();
    for (const value of values) {
      const key = normalizeAxisValue(value);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const entry = counts.get(key);
      if (entry) entry.count += 1;
      else counts.set(key, { value, count: 1 });
    }
  }
  return [...counts.values()].sort(
    (a, b) => b.count - a.count || a.value.localeCompare(b.value)
  );
}

/** Colour facets present in the result set (variants first, then stated colour specs). */
export function getColorFacets(products: UnifiedProduct[]): FacetValue[] {
  return countAxisFacets(products, 'color');
}

/** Size facets present in the result set, ordered XS → XL then numeric. */
export function getSizeFacets(products: UnifiedProduct[]): FacetValue[] {
  const facets = countAxisFacets(products, 'size');
  return sortSizeValues(facets.map((facet) => facet.value)).map((value) => {
    const match = facets.find(
      (facet) => normalizeAxisValue(facet.value) === normalizeAxisValue(value)
    );
    return match ?? { value, count: 0 };
  });
}

// ── Store selection ───────────────────────────────────────────────────
// Stores are one group and the pills are the whole interaction (no
// checkboxes, no "apply"), so a single click has to be able to mean "only
// this store" without the shopper switching six other pills off first.

/**
 * Plain click on a store pill.
 *
 * A store that is not the only selection becomes the only selection; clicking
 * the store that is already the only one goes back to the full set (`all`),
 * which for merchants is every offered storefront — see
 * `storeSelectionFilter`, which writes that back as no narrowing at all.
 *
 * An arbitrary set ("every store but Walmart") stays one click away through
 * `toggleStoreSelection`, which the modifier click uses.
 */
export function pickStoreSelection<T extends string>(
  selected: readonly T[],
  key: T,
  all: readonly T[]
): T[] {
  if (selected.length === 1 && selected[0] === key) return [...all];
  return [key];
}

/**
 * Additive click: add the store to the set, or remove just that store from it.
 * The caller decides what an empty result means — the retailer row never lets
 * the selection reach zero.
 */
export function toggleStoreSelection<T extends string>(
  selected: readonly T[],
  key: T
): T[] {
  return selected.includes(key)
    ? selected.filter((value) => value !== key)
    : [...selected, key];
}

/**
 * The stores a pill list actually reads as on.
 *
 * A retailer set is written out in full, but a merchant set is inclusion-only:
 * an empty `filters.merchants` is how "no merchant narrowing" is said, and that
 * means every storefront is selling in the grid. So an empty selection has to
 * expand to the offered stores, or the pill paints itself as switched off while
 * its products are on screen.
 */
export function effectiveStoreSelection<T extends string>(
  selected: readonly T[],
  all: readonly T[]
): T[] {
  return selected.length > 0 ? [...selected] : [...all];
}

/**
 * The filter value a store click writes. `undefined` is "no narrowing", so a
 * selection that covers every offered store has to collapse back to it —
 * otherwise "All stores" would read as off while every store is in the grid.
 */
export function storeSelectionFilter<T extends string>(
  next: readonly T[],
  all: readonly T[]
): T[] | undefined {
  const coversAll = all.every((value) => next.includes(value));
  if (next.length === 0 || coversAll) return undefined;
  return [...next];
}

/**
 * Format a price bucket label for active filter chips.
 */
export function formatPriceBucketLabel(
  min?: number,
  max?: number
): string {
  const bucket = PRICE_BUCKETS.find((b) => b.min === min && b.max === max);
  if (bucket) return bucket.label;
  if (min !== undefined && max !== undefined) return `$${min} - $${max}`;
  if (min !== undefined) return `$${min}+`;
  if (max !== undefined) return `Under $${max}`;
  return 'Price';
}
