// ── Tracked searches ───────────────────────────────────────────────────
//
// A tracked search is the state a shopper keeps coming back to: the query,
// the filters that expressed their intent ("under $350", "on sale") and the
// retailers they trust — plus the matches that state produced last time.
//
// Why a snapshot and not a live search on every home-page load:
//   • the home page must paint instantly and work offline, so the last known
//     matches are stored, not re-fetched from nothing;
//   • a row is a *promise of freshness*, so the snapshot carries `seenIds` —
//     last refresh's ids — and the UI can say which cards are newer than what
//     the shopper was already shown.
//
// The entry is addressed by the canonical search URL (`buildSearchUrl`), so
// re-tracking the same query + filters updates one entry instead of creating
// duplicates, and the row's link is exactly the page it summarises.
//
// Storage is browser-only and best-effort: a corrupted or hand-edited payload
// is dropped per-entry rather than crashing the home page.

import { z } from 'zod';
import type { ProductFilters } from '@/lib/filters';
import { applyProductFilters } from '@/lib/filters';
import {
  DEFAULT_SORT,
  RETAILER_SOURCES,
  SORT_OPTIONS,
  buildSearchUrl,
  type SearchSortOption,
  type SearchUrlState,
} from '@/lib/search-url';
import type { RetailerSource, UnifiedProduct } from '@/types/unified';

/** Rows the home page will carry before it stops being a home page. */
export const MAX_TRACKED_SEARCHES = 6;

/** Cards kept per row. Matches one full results page, not the whole result set. */
export const TRACKED_SNAPSHOT_ITEMS = 12;

/** Ids remembered per row for the "new since last visit" diff. */
export const TRACKED_SEEN_IDS = 80;

/**
 * Brands remembered per row. A snapshot only carries twelve cards, so the
 * brands a saved search has ever returned are collected separately — that
 * accumulated list is what the edit dialog offers as the brand filter, and
 * narrowing the row to one brand must not erase the others from it.
 */
export const MAX_OBSERVED_BRANDS = 40;

/**
 * How long a snapshot is treated as current. Past this the row still paints
 * what it has, then revalidates in the background when the network is up —
 * a home-page load must never wait on six retailer fan-outs.
 */
export const TRACKED_REVALIDATE_MS = 15 * 60 * 1000;

/** A saved search-and-filter state plus the matches it last produced. */
export interface TrackedSearch {
  /** Canonical href — the row's link and its dedupe key. */
  id: string;
  query: string;
  filters: ProductFilters;
  sources: RetailerSource[];
  sort: SearchSortOption;
  /** Shopper-supplied name. Absent means the derived label is used. */
  label?: string;
  createdAt: number;
  /** When `items` was last produced. */
  refreshedAt: number;
  /** Ids from the last refresh, used to flag cards that are newer. */
  seenIds: string[];
  items: UnifiedProduct[];
  /**
   * Brands this state has returned across every refresh, in discovery order.
   * Collected from the source-scoped results *before* the filters run, so
   * applying a brand filter cannot shrink the list of brands on offer.
   */
  observedBrands: string[];
}

const SOURCE_VALUES = [
  ...RETAILER_SOURCES,
  // Rows can also be built from feeds that are not selectable retailers.
  'slickdeals',
] as const satisfies readonly RetailerSource[];

const sourceSchema = z.enum(SOURCE_VALUES);
const sortSchema = z.enum(SORT_OPTIONS);
const conditionSchema = z.enum(['new', 'used', 'refurbished', 'open_box']);
const shippingSpeedSchema = z.enum(['free', 'twoDay', 'twoThreeDay']);

const filtersSchema = z.object({
  minPrice: z.number().finite().nonnegative().optional(),
  maxPrice: z.number().finite().positive().optional(),
  minRating: z.number().finite().min(0).max(5).optional(),
  onSale: z.boolean().optional(),
  freeShipping: z.boolean().optional(),
  availableOnline: z.boolean().optional(),
  hasReviews: z.boolean().optional(),
  shippingSpeed: shippingSpeedSchema.optional(),
  categories: z.array(z.string().min(1).max(80)).max(20).optional(),
  brands: z.array(z.string().min(1).max(80)).max(20).optional(),
  conditions: z.array(conditionSchema).max(4).optional(),
  colors: z.array(z.string().min(1).max(80)).max(20).optional(),
  sizes: z.array(z.string().min(1).max(80)).max(20).optional(),
  // Discovered feature tags are free text ("20,000 Pa") and storefront names
  // are Shopify merchant names, so both need room for longer values.
  features: z.array(z.string().min(1).max(120)).max(30).optional(),
  merchants: z.array(z.string().min(1).max(120)).max(50).optional(),
  // Specification facets are discovered from the payloads, so the keys are
  // free text; they are capped so one hand-edited row cannot bloat storage.
  specs: z
    .record(
      z.string().min(1).max(40),
      z.array(z.string().min(1).max(60)).max(20)
    )
    .optional(),
  specRanges: z
    .record(
      z.string().min(1).max(40),
      z.object({
        min: z.number().finite().optional(),
        max: z.number().finite().optional(),
        unit: z.string().max(8).optional(),
      })
    )
    .optional(),
});

/**
 * The subset of `UnifiedProduct` a card renders. Everything else — offer
 * graphs, facet metadata, checkout handles — is dropped so twelve cards per
 * row stay well inside the localStorage budget.
 */
const productSchema = z.object({
  id: z.string().min(1).max(500),
  name: z.string().min(1).max(500),
  price: z.number().finite().nonnegative().optional(),
  originalPrice: z.number().finite().nonnegative().optional(),
  image: z.string().max(2000),
  productUrl: z.string().max(2000),
  source: sourceSchema,
  brand: z.string().max(200).optional(),
  category: z.string().max(200).optional(),
  condition: conditionSchema.optional(),
  customerRating: z.number().finite().min(0).max(5).optional(),
  reviewCount: z.number().finite().nonnegative().optional(),
  shortDescription: z.string().max(600).optional(),
  freeShipping: z.boolean().optional(),
  availableOnline: z.boolean().optional(),
  shippingCost: z.number().finite().nonnegative().optional(),
  sellerName: z.string().max(200).optional(),
  sellerDomain: z.string().max(200).optional(),
  shopifySource: z.enum(['shopify', 'external']).optional(),
  variants: z
    .array(
      z.object({
        id: z.string().min(1).max(300).optional(),
        title: z.string().max(300).optional(),
        source: sourceSchema,
        selectedOptions: z.array(
          z.object({
            name: z.string().max(80),
            value: z.string().max(120),
          })
        ),
        price: z.number().finite().nonnegative().optional(),
        originalPrice: z.number().finite().nonnegative().optional(),
        availability: z.enum(['in_stock', 'out_of_stock', 'limited', 'unknown']),
        image: z.string().max(2000).optional(),
        productUrl: z.string().max(2000).optional(),
        checkoutUrl: z.string().max(2000).optional(),
        sku: z.string().max(120).optional(),
      })
    )
    .max(60)
    .optional(),
});

const trackedSearchSchema = z.object({
  id: z.string().min(1).max(2000),
  query: z.string().min(1).max(300),
  filters: filtersSchema,
  sources: z.array(sourceSchema).min(1).max(20),
  sort: sortSchema,
  label: z.string().min(1).max(80).optional(),
  createdAt: z.number().int().nonnegative(),
  refreshedAt: z.number().int().nonnegative(),
  seenIds: z.array(z.string().max(500)).max(400),
  items: z.array(productSchema).max(TRACKED_SNAPSHOT_ITEMS),
  // A row stored before brand memory existed loads with an empty list rather
  // than being dropped.
  observedBrands: z.array(z.string().min(1).max(200)).max(200).default([]),
});

// ── Pure helpers ───────────────────────────────────────────────────────

/** Keep only the fields a card needs, so a snapshot stays small. */
export function compactProduct(product: UnifiedProduct): UnifiedProduct {
  const compact: UnifiedProduct = {
    id: product.id,
    name: product.name,
    image: product.image,
    productUrl: product.productUrl,
    source: product.source,
  };
  if (typeof product.price === 'number') compact.price = product.price;
  if (typeof product.originalPrice === 'number') compact.originalPrice = product.originalPrice;
  if (product.brand) compact.brand = product.brand;
  if (product.category) compact.category = product.category;
  if (product.condition) compact.condition = product.condition;
  if (typeof product.customerRating === 'number') compact.customerRating = product.customerRating;
  if (typeof product.reviewCount === 'number') compact.reviewCount = product.reviewCount;
  if (product.shortDescription) {
    compact.shortDescription = product.shortDescription.slice(0, 400);
  }
  if (typeof product.freeShipping === 'boolean') compact.freeShipping = product.freeShipping;
  if (typeof product.availableOnline === 'boolean') {
    compact.availableOnline = product.availableOnline;
  }
  if (typeof product.shippingCost === 'number') compact.shippingCost = product.shippingCost;
  if (product.sellerName) compact.sellerName = product.sellerName;
  if (product.sellerDomain) compact.sellerDomain = product.sellerDomain;
  if (product.shopifySource) compact.shopifySource = product.shopifySource;
  // Keep a capped variant matrix so a tracked row's modal still offers
  // swatches, size stock, and the variant's own image/price.
  if (product.variants && product.variants.length > 0) {
    compact.variants = product.variants.slice(0, 60).map((variant) => ({
      ...(variant.id ? { id: variant.id } : {}),
      ...(variant.title ? { title: variant.title } : {}),
      source: variant.source,
      selectedOptions: variant.selectedOptions.map((option) => ({
        name: option.name,
        value: option.value,
      })),
      ...(typeof variant.price === 'number' ? { price: variant.price } : {}),
      ...(typeof variant.originalPrice === 'number'
        ? { originalPrice: variant.originalPrice }
        : {}),
      availability: variant.availability,
      ...(variant.image ? { image: variant.image } : {}),
      ...(variant.productUrl ? { productUrl: variant.productUrl } : {}),
      ...(variant.checkoutUrl ? { checkoutUrl: variant.checkoutUrl } : {}),
      ...(variant.sku ? { sku: variant.sku } : {}),
    }));
  }
  return compact;
}

/** The state a tracked row links back to. */
export function trackedSearchState(entry: TrackedSearch): SearchUrlState {
  return {
    query: entry.query,
    filters: entry.filters,
    sources: entry.sources,
    sort: entry.sort,
  };
}

/** Canonical link for a tracked search — also its storage key. */
export function trackedSearchHref(entry: TrackedSearch): string {
  return buildSearchUrl(trackedSearchState(entry));
}

/**
 * Human label for a row. Filters are the point of a tracked search — "robot
 * vacuum" alone is a category, "robot vacuum under $350" is an intent — so
 * the price ceiling and ratings floor are spelled out in the fallback label.
 */
export function derivedTrackedLabel(entry: Pick<TrackedSearch, 'query' | 'filters'>): string {
  const query = entry.query.trim().replace(/\s+/g, ' ');
  const { minPrice, maxPrice, minRating, onSale, freeShipping } = entry.filters;
  const parts: string[] = [query];

  if (typeof maxPrice === 'number' && typeof minPrice === 'number') {
    parts.push(`$${minPrice}–$${maxPrice}`);
  } else if (typeof maxPrice === 'number') {
    parts.push(`under $${maxPrice}`);
  } else if (typeof minPrice === 'number') {
    parts.push(`over $${minPrice}`);
  }
  if (typeof minRating === 'number' && minRating > 0) parts.push(`${minRating}★+`);
  // A brand filter is the most specific thing about the row, so the label has
  // to say it: "cordless stick vacuum" that only returns one brand is a
  // different question from the unfiltered one.
  const brands = entry.filters.brands ?? [];
  if (brands.length === 1) parts.push(brands[0]);
  else if (brands.length > 1) parts.push(`${brands.length} brands`);
  if (onSale) parts.push('on sale');
  if (freeShipping) parts.push('free shipping');

  return parts.join(' · ').slice(0, 80);
}

export function trackedSearchLabel(
  entry: Pick<TrackedSearch, 'query' | 'filters'> & { label?: string }
): string {
  return entry.label?.trim() || derivedTrackedLabel(entry);
}

/**
 * Ids in `fresh` that the shopper has not been shown yet.
 *
 * `seenIds` empty means "first snapshot ever" — nothing is new, because every
 * card is new to the row and flagging all twelve would say nothing.
 */
export function newMatchIds(
  entry: Pick<TrackedSearch, 'seenIds'>,
  fresh: Array<Pick<UnifiedProduct, 'id'>>
): string[] {
  if (entry.seenIds.length === 0) return [];
  const seen = new Set(entry.seenIds);
  return fresh.filter((product) => !seen.has(product.id)).map((product) => product.id);
}

/**
 * Same ordering the results grid applies, so a row is not a second opinion
 * about what "best match" means. Relevance keeps the provider order.
 */
export function sortTrackedItems(
  items: UnifiedProduct[],
  sort: SearchSortOption
): UnifiedProduct[] {
  const ordered = [...items];
  switch (sort) {
    case 'most-popular':
      ordered.sort((a, b) => (b.reviewCount ?? 0) - (a.reviewCount ?? 0));
      break;
    case 'price-asc':
      ordered.sort((a, b) => (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY));
      break;
    case 'price-desc':
      ordered.sort((a, b) => (b.price ?? -1) - (a.price ?? -1));
      break;
    case 'rating-desc':
      ordered.sort((a, b) => (b.customerRating ?? 0) - (a.customerRating ?? 0));
      break;
    case 'relevance':
    default:
      break;
  }
  return ordered;
}

/**
 * Turn a raw provider response into a row's cards: drop the retailers the
 * shopper excluded, apply their filters, order, compact and cap.
 */
/** Results from the retailers this row searches, before filters run. */
function scopedResults(
  entry: Pick<TrackedSearch, 'sources'>,
  raw: UnifiedProduct[]
): UnifiedProduct[] {
  const sourceSet = new Set(entry.sources);
  return raw.filter(
    (product) => sourceSet.size === 0 || sourceSet.has(product.source)
  );
}

/**
 * Fold a refresh's brands into the row's brand memory. Case is normalised for
 * comparison only — the first spelling seen wins, because that is the string
 * the retailer's payload used and therefore the string the brand filter has to
 * match exactly.
 */
export function mergeObservedBrands(existing: string[], incoming: string[]): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const brand of [...existing, ...incoming]) {
    const trimmed = brand.trim().slice(0, 200);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(trimmed);
  }
  return merged.slice(0, MAX_OBSERVED_BRANDS);
}

/** The brands a set of products actually carries, in result order. */
export function brandsOf(products: Array<Pick<UnifiedProduct, 'brand'>>): string[] {
  return mergeObservedBrands(
    [],
    products.map((product) => product.brand ?? '')
  );
}

/**
 * Brands to offer as filters for a row: the ones its current cards carry
 * first (those are the strongest evidence the filter will return something),
 * then everything it has returned before, alphabetically.
 */
export function brandChoices(
  entry: Pick<TrackedSearch, 'items' | 'observedBrands'>
): string[] {
  const fromItems = brandsOf(entry.items);
  const rest = entry.observedBrands
    .filter((brand) => !fromItems.some((present) => present.toLowerCase() === brand.toLowerCase()))
    .sort((a, b) => a.localeCompare(b));
  return [...fromItems, ...rest];
}

export function shapeTrackedItems(
  entry: Pick<TrackedSearch, 'sources' | 'filters' | 'sort'>,
  raw: UnifiedProduct[]
): UnifiedProduct[] {
  const matching = applyProductFilters(scopedResults(entry, raw), entry.filters);
  return sortTrackedItems(matching, entry.sort)
    .slice(0, TRACKED_SNAPSHOT_ITEMS)
    .map(compactProduct);
}

/** A fresh entry for a state, before any snapshot exists. */
export function createTrackedSearch(
  state: SearchUrlState,
  items: UnifiedProduct[],
  now = Date.now()
): TrackedSearch {
  const query = state.query.trim().replace(/\s+/g, ' ');
  const sources = [...state.sources];
  const entry: TrackedSearch = {
    id: buildSearchUrl({ ...state, query }),
    query,
    filters: { ...state.filters },
    sources,
    sort: state.sort,
    createdAt: now,
    refreshedAt: now,
    seenIds: [],
    items: [],
    // Brands of the unfiltered results, so a narrow filter on the first track
    // does not hide the brands the query actually returns.
    observedBrands: brandsOf(scopedResults({ sources }, items)),
  };
  const shaped = shapeTrackedItems(entry, items);
  entry.items = shaped;
  entry.seenIds = shaped.map((product) => product.id).slice(0, TRACKED_SEEN_IDS);
  return entry;
}

/**
 * Apply a refresh result. Keeps ids the shopper already saw so a card that
 * merely stayed in the set is not announced as new twice.
 */
export function withFreshItems(
  entry: TrackedSearch,
  fresh: UnifiedProduct[],
  now = Date.now()
): TrackedSearch {
  const shaped = shapeTrackedItems(entry, fresh);
  // Brands come from the unfiltered results, so narrowing the row to one brand
  // later still offers the others — that memory is what the edit dialog lists.
  const observedBrands = mergeObservedBrands(
    entry.observedBrands,
    brandsOf(scopedResults(entry, fresh))
  );
  // A refresh that returns nothing is not evidence the shelf emptied; it is
  // usually a retailer outage. Keep the last known matches.
  if (shaped.length === 0) return { ...entry, observedBrands, refreshedAt: now };

  // A source that failed mid-refresh would otherwise shrink the row to the
  // healthy retailer's leftovers, which reads as "your search lost its matches".
  // Top the fresh matches up with the still-valid previous ones, fresh first.
  const freshIds = new Set(shaped.map((product) => product.id));
  const items = [...shaped];
  if (items.length < TRACKED_SNAPSHOT_ITEMS) {
    for (const previous of entry.items) {
      if (items.length >= TRACKED_SNAPSHOT_ITEMS) break;
      if (freshIds.has(previous.id)) continue;
      items.push(previous);
    }
  }

  const merged = [...new Set([...entry.seenIds, ...shaped.map((product) => product.id)])];
  return {
    ...entry,
    items,
    seenIds: merged.slice(-TRACKED_SEEN_IDS),
    observedBrands,
    refreshedAt: now,
  };
}

/** Insert or replace by id, newest first, capped. */
export function upsertTrackedSearch(
  list: TrackedSearch[],
  entry: TrackedSearch
): TrackedSearch[] {
  const existing = list.find((candidate) => candidate.id === entry.id);
  const merged: TrackedSearch = existing
    ? {
        ...entry,
        // Renames and provenance survive a re-track of the same state.
        label: existing.label ?? entry.label,
        createdAt: existing.createdAt,
      }
    : entry;

  return [merged, ...list.filter((candidate) => candidate.id !== entry.id)]
    .sort((a, b) => b.refreshedAt - a.refreshedAt || b.createdAt - a.createdAt)
    .slice(0, MAX_TRACKED_SEARCHES);
}

export function removeTrackedSearch(list: TrackedSearch[], id: string): TrackedSearch[] {
  return list.filter((entry) => entry.id !== id);
}

/** Set or clear the shopper's own name for a row. */
function withLabel(entry: TrackedSearch, label: string | undefined): TrackedSearch {
  const trimmed = label?.trim().slice(0, 80);
  if (!trimmed) {
    const rest: TrackedSearch = { ...entry };
    delete rest.label;
    return rest;
  }
  return { ...entry, label: trimmed };
}

export function renameTrackedSearch(
  list: TrackedSearch[],
  id: string,
  label: string | undefined
): TrackedSearch[] {
  return list.map((entry) => (entry.id === id ? withLabel(entry, label) : entry));
}

/**
 * Edit a row in place. The shopper is correcting the question, not asking a
 * second one, so the entry keeps its provenance even though its canonical id
 * moves with the new query and filters.
 *
 * A rename alone keeps the snapshot untouched. A changed state drops it:
 * those cards answered the old question, and showing them under the new query
 * would present yesterday's matches as today's. `refreshedAt` and the row's
 * place in the collection are kept, and `TrackedSearchRail` refetches because
 * the row now holds no cards.
 *
 * Editing into a state another row already tracks merges the two — one
 * question, one row — and the survivor adopts the fresher snapshot, because
 * those cards really were produced by this exact state.
 */
export function editTrackedSearch(
  list: TrackedSearch[],
  id: string,
  state: SearchUrlState,
  label?: string
): TrackedSearch[] {
  const entry = list.find((candidate) => candidate.id === id);
  if (!entry) return list;

  const normalised = normaliseState(state);
  // A saved search with no query is not a search; refuse rather than store one.
  if (!normalised.query) return list;

  const nextId = buildSearchUrl(normalised);
  const renamed = withLabel(entry, label);
  if (nextId === entry.id) {
    return list.map((candidate) => (candidate.id === id ? renamed : candidate));
  }

  const edited: TrackedSearch = {
    ...renamed,
    id: nextId,
    query: normalised.query,
    filters: { ...normalised.filters },
    sources: [...normalised.sources],
    sort: normalised.sort,
    items: [],
    seenIds: [],
  };

  const duplicate = list.find(
    (candidate) => candidate.id === nextId && candidate.id !== id
  );
  const surviving: TrackedSearch = duplicate
    ? {
        ...edited,
        items: duplicate.items,
        seenIds: duplicate.seenIds,
        observedBrands: mergeObservedBrands(
          edited.observedBrands,
          duplicate.observedBrands
        ),
        refreshedAt: Math.max(duplicate.refreshedAt, edited.refreshedAt),
        createdAt: Math.min(duplicate.createdAt, edited.createdAt),
      }
    : edited;

  const next: TrackedSearch[] = [];
  for (const candidate of list) {
    if (candidate.id === id) next.push(surviving);
    else if (candidate.id !== nextId) next.push(candidate);
  }
  return next;
}

export function isStale(entry: Pick<TrackedSearch, 'refreshedAt'>, now = Date.now()): boolean {
  return now - entry.refreshedAt >= TRACKED_REVALIDATE_MS;
}

/** True when the state is already tracked (same canonical href). */
export function isTracked(list: TrackedSearch[], id: string): boolean {
  return list.some((entry) => entry.id === id);
}

/** Drop anything malformed instead of failing the whole payload. */
export function sanitizeTrackedSearches(raw: unknown): TrackedSearch[] {
  if (!Array.isArray(raw)) return [];
  const valid: TrackedSearch[] = [];
  for (const candidate of raw) {
    const parsed = trackedSearchSchema.safeParse(candidate);
    if (!parsed.success) continue;
    const entry = parsed.data as TrackedSearch;
    // Same query typed twice must not become two rows.
    if (valid.some((existing) => existing.id === entry.id)) continue;
    valid.push(entry);
  }
  return valid
    .sort((a, b) => b.refreshedAt - a.refreshedAt || b.createdAt - a.createdAt)
    .slice(0, MAX_TRACKED_SEARCHES);
}

/** Merge defaults on read, so a hand-built state cannot reach storage half-formed. */
export function normaliseState(state: SearchUrlState): SearchUrlState {
  return {
    query: state.query.trim(),
    filters: state.filters ?? {},
    sources: state.sources.length > 0 ? state.sources : [...RETAILER_SOURCES],
    sort: state.sort ?? DEFAULT_SORT,
  };
}

// ── Browser store ──────────────────────────────────────────────────────
//
// Same shape as `lib/gift-recipients.ts`: one cached snapshot with a stable
// identity (so `useSyncExternalStore` does not loop), an SSR snapshot of an
// empty list, and every localStorage access guarded — a browser with storage
// disabled still gets a working home page, just without remembered searches.

export const TRACKED_SEARCHES_STORAGE_KEY = 'emporika-tracked-searches:v1';

const EMPTY: TrackedSearch[] = [];

let cachedRaw: string | null = null;
let cachedList: TrackedSearch[] = EMPTY;
const listeners = new Set<() => void>();

function readStorage(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(TRACKED_SEARCHES_STORAGE_KEY);
  } catch {
    return null;
  }
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** Stable snapshot; the array identity only changes when the payload does. */
export function getTrackedSearchesSnapshot(): TrackedSearch[] {
  const raw = readStorage();
  if (raw === cachedRaw) return cachedList;
  cachedRaw = raw;
  if (!raw) {
    cachedList = EMPTY;
    return cachedList;
  }
  try {
    cachedList = sanitizeTrackedSearches(JSON.parse(raw));
  } catch {
    cachedList = EMPTY;
  }
  return cachedList;
}

/** Server render has no storage: the row set is empty, never fabricated. */
export function getTrackedSearchesServerSnapshot(): TrackedSearch[] {
  return EMPTY;
}

export function setTrackedSearchesForTests(list: TrackedSearch[]): void {
  cachedRaw = null;
  cachedList = sanitizeTrackedSearches(list);
  cachedRaw = JSON.stringify(cachedList);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(TRACKED_SEARCHES_STORAGE_KEY, cachedRaw);
    } catch {
      // Ignore: tests drive the cache directly.
    }
  }
}

export function subscribeTrackedSearches(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function saveTrackedSearches(list: TrackedSearch[]): TrackedSearch[] {
  const next = sanitizeTrackedSearches(list);
  const raw = JSON.stringify(next);
  cachedRaw = raw;
  cachedList = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(TRACKED_SEARCHES_STORAGE_KEY, raw);
    } catch {
      // Quota or private mode: keep the in-memory list so this session works.
    }
  }
  notify();
  return next;
}

export function clearTrackedSearches(): void {
  saveTrackedSearches([]);
}

/** Track (or re-track) a search, snapshotting the matches it produced now. */
export function trackSearch(
  state: SearchUrlState,
  items: UnifiedProduct[],
  now = Date.now()
): TrackedSearch[] {
  const normalised = normaliseState(state);
  if (!normalised.query) return getTrackedSearchesSnapshot();
  return saveTrackedSearches(
    upsertTrackedSearch(
      getTrackedSearchesSnapshot(),
      createTrackedSearch(normalised, items, now)
    )
  );
}

export function untrackSearch(id: string): TrackedSearch[] {
  return saveTrackedSearches(removeTrackedSearch(getTrackedSearchesSnapshot(), id));
}

export function renameTracked(
  id: string,
  label: string | undefined
): TrackedSearch[] {
  return saveTrackedSearches(renameTrackedSearch(getTrackedSearchesSnapshot(), id, label));
}

/** Persist an in-place edit of one row's name, query, filters, sources or sort. */
export function editTracked(
  id: string,
  state: SearchUrlState,
  label?: string
): TrackedSearch[] {
  const current = getTrackedSearchesSnapshot();
  const next = editTrackedSearch(current, id, state, label);
  if (next === current) return current;
  return saveTrackedSearches(next);
}

/** Persist a refresh result for one row. */
export function saveTrackedSnapshot(
  id: string,
  fresh: UnifiedProduct[],
  now = Date.now()
): TrackedSearch[] {
  const current = getTrackedSearchesSnapshot();
  const entry = current.find((candidate) => candidate.id === id);
  if (!entry) return current;
  return saveTrackedSearches(
    current.map((candidate) =>
      candidate.id === id ? withFreshItems(candidate, fresh, now) : candidate
    )
  );
}
