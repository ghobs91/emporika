// ── Best Buy recommendation feeds ───────────────────────────────────────
//
// Best Buy publishes two retailer-ranked recommendation endpoints:
//
//   * `GET /v1/products/trendingViewed`       — what is trending right now
//   * `GET /v1/products/mostViewed`           — what shoppers are viewing
//
// Both accept an optional `(categoryId=<id>)` segment and both answer with the
// same flat `results` array: sku, names.title, prices, images, links, rank.
// **Neither includes a category path**, and `show=categoryPath` is ignored
// (measured 2026-12-03). A product's category is therefore only knowable from
// the request that returned it — which is why the fetchers below ask per
// category and keep the request's category as the item's category, instead of
// re-deriving it from the title with keyword heuristics.
//
// That has two consequences this module encodes:
//
// 1. The per-category carousels on the home page are fed from
//    `fetchBestBuyCategoryRecommendations()`, whose items are already assigned
//    to an app category by Best Buy's own taxonomy.
// 2. The flat "Popular" row is fed from `fetchBestBuyPopularRecommendations()`,
//    which asks the two global (uncategorised) endpoints. Asking the category
//    endpoints and flattening them would cost twelve rate-limited requests for
//    a row that only ever shows a handful of Best Buy cards.
//
// Feeds are cached for five minutes because each fetch is a dozen serialized,
// deliberately slow requests (see `scheduleRecommendation` in lib/bestbuy.ts)
// and both home-page routes ask for them on load. An in-flight fetch is
// shared, so two simultaneous callers do not double the request budget.

import { bestBuyAPI } from '@/lib/bestbuy';
import { productTitleKey } from '@/search/title-key';
import { DEFAULT_MAX_PER_TYPE, diversifyRow } from '@/search/diversity';
import { normalizeBestBuyTrendingProduct, type UnifiedProduct } from '@/types/unified';
import type { ProductCategory } from '@/types/categories';
import type {
  BestBuyRecommendationEndpoint,
  BestBuyRecommendationResponse,
  BestBuyTrendingProduct,
} from '@/types/bestbuy';

/** Cache lifetime for a recommendation fetch. */
export const BESTBUY_RECOMMENDATION_TTL_MS = 5 * 60 * 1000;

/**
 * How many items one category's carousel may take from Best Buy. Two feeds of
 * up to ten each are merged, so this is a cap, not a target.
 */
export const BESTBUY_ITEMS_PER_CATEGORY = 20;

/** One Best Buy category feed wired to an app category. */
export interface BestBuyCategoryFeed {
  /** App category this Best Buy taxonomy node belongs to. */
  category: ProductCategory;
  /** Best Buy category id (see `BESTBUY_CATEGORY_FEEDS` provenance note). */
  categoryId: string;
  /** Best Buy's label for that node — for logs and response metadata only. */
  label: string;
  /**
   * Which recommendation endpoints to ask for this feed. Every feed is drawn
   * from the same rate-limited pool (one request ≈ 550ms of wall clock), so
   * narrow feeds only ask the endpoint that actually stocks them and the two
   * broadest feeds per department ask both.
   */
  endpoints: readonly BestBuyRecommendationEndpoint[];
}

/**
 * App category → Best Buy taxonomy. Best Buy categorises by product type, so
 * its nodes map many-to-one onto our coarser storefront departments; each feed
 * contributes to the same carousel.
 *
 * Feeds are ordered by measured yield (unique items per request pair, sampled
 * 2026-12-03), because the carousel row caps out and later feeds are skipped
 * once a department is full — see `fetchBestBuyCategoryRecommendations`.
 *
 * Ids verified against `GET /v1/categories(id=cat00000)` (root subcategories)
 * and `GET /v1/categories(id=<id>)` on 2026-12-03:
 *   abcat0100000          TV & Home Theater
 *   abcat0500000          Computers & Tablets
 *   abcat0800000          Cell Phones
 *   abcat0200000          Home Audio & Speakers
 *   pcmcat332000050000    Wearable Technology
 *   abcat0400000          Cameras & Camcorders
 *   abcat0700000          Video Games
 *   pcmcat312300050015    Home, Furniture & Office
 *   abcat0900000          Appliances
 *   abcat0912000          Small Kitchen Appliances
 *   abcat0901000          Refrigerators
 *   abcat0911000          Vacuum Cleaners & Floor Care
 *   pcmcat273800050017    Fitness, Sports & Outdoors
 *   pcmcat250300050003    Electric Transportation
 *   pcmcat252700050006    Toys, Games & Crafts
 *   pcmcat748302046148    Collectibles
 *   pcmcat1492451998184    Toys
 *
 * `fashion` is deliberately absent: Best Buy does not sell apparel, and
 * pointing it at Wearable Technology would put smart rings in the clothing
 * row. That carousel stays with the other retailers.
 */
export const BESTBUY_CATEGORY_FEEDS: readonly BestBuyCategoryFeed[] = [
  // Electronics — TVs alone made the row look like one product type, so the
  // department now spans screens, computers, phones, audio, wearables, cameras
  // and consoles.
  { category: 'electronics', categoryId: 'abcat0100000', label: 'TV & Home Theater', endpoints: ['trendingViewed', 'mostViewed'] },
  { category: 'electronics', categoryId: 'abcat0500000', label: 'Computers & Tablets', endpoints: ['trendingViewed', 'mostViewed'] },
  { category: 'electronics', categoryId: 'abcat0800000', label: 'Cell Phones', endpoints: ['trendingViewed'] },
  { category: 'electronics', categoryId: 'abcat0200000', label: 'Home Audio & Speakers', endpoints: ['mostViewed'] },
  { category: 'electronics', categoryId: 'pcmcat332000050000', label: 'Wearable Technology', endpoints: ['trendingViewed'] },
  { category: 'electronics', categoryId: 'abcat0400000', label: 'Cameras & Camcorders', endpoints: ['mostViewed'] },
  { category: 'electronics', categoryId: 'abcat0700000', label: 'Video Games', endpoints: ['trendingViewed'] },

  // Home & Kitchen
  { category: 'home', categoryId: 'pcmcat312300050015', label: 'Home, Furniture & Office', endpoints: ['trendingViewed', 'mostViewed'] },
  { category: 'home', categoryId: 'abcat0900000', label: 'Appliances', endpoints: ['trendingViewed', 'mostViewed'] },
  { category: 'home', categoryId: 'abcat0912000', label: 'Small Kitchen Appliances', endpoints: ['mostViewed'] },
  { category: 'home', categoryId: 'abcat0901000', label: 'Refrigerators', endpoints: ['trendingViewed'] },
  { category: 'home', categoryId: 'abcat0911000', label: 'Vacuum Cleaners & Floor Care', endpoints: ['mostViewed'] },

  // Sports & Outdoors
  { category: 'sports', categoryId: 'pcmcat273800050017', label: 'Fitness, Sports & Outdoors', endpoints: ['trendingViewed', 'mostViewed'] },
  { category: 'sports', categoryId: 'pcmcat250300050003', label: 'Electric Transportation', endpoints: ['mostViewed'] },

  // Toys & Games
  { category: 'toys', categoryId: 'pcmcat252700050006', label: 'Toys, Games & Crafts', endpoints: ['trendingViewed', 'mostViewed'] },
  { category: 'toys', categoryId: 'pcmcat748302046148', label: 'Collectibles', endpoints: ['trendingViewed'] },
  { category: 'toys', categoryId: 'pcmcat1492451998184', label: 'Toys', endpoints: ['mostViewed'] },
];

/** The endpoints used by the flat Popular row (no category segment). */
export const BESTBUY_RECOMMENDATION_ENDPOINTS: readonly BestBuyRecommendationEndpoint[] = [
  'trendingViewed',
  'mostViewed',
];

/**
 * Hard cap on one category row after every source is merged. The storefront
 * only paints a dozen cards, so this bounds the payload without truncating the
 * head of the row.
 */
export const CATEGORY_ROW_LIMIT = 48;

/** How many items each department head contributes to the combined `all` row. */
const ALL_ROW_PER_CATEGORY = 12;

/** Department heads asked for the flat Popular row (broadest departments). */
const POPULAR_DEPARTMENT_FEEDS = [
  'abcat0100000',
  'abcat0500000',
  'abcat0800000',
  'pcmcat312300050015',
  'abcat0900000',
  'pcmcat252700050006',
] as const;

/** How many items one department head may add to the Popular row. */
const POPULAR_DEPARTMENT_ITEMS = 3;

/** One normalized recommendation, still carrying where it came from. */
export interface BestBuyRecommendationItem {
  product: UnifiedProduct;
  endpoint: BestBuyRecommendationEndpoint;
  /** App category, taken from the request that returned the item. */
  category: ProductCategory;
  /** Best Buy category id the item was requested under. */
  categoryId: string;
  /** Best Buy's own rank (1 = most popular); falls back to list position. */
  rank: number;
}

/** Per-feed fetch outcome, surfaced in API responses for observability. */
export interface BestBuyRecommendationStatus {
  endpoint: BestBuyRecommendationEndpoint;
  categoryId?: string;
  category?: ProductCategory;
  fetched: number;
  /** True when the feed was not requested because its row was already full. */
  skipped?: boolean;
  error?: string;
}

export interface BestBuyCategoryRecommendations {
  byCategory: Record<ProductCategory, UnifiedProduct[]>;
  statuses: BestBuyRecommendationStatus[];
  /** Number of distinct products across every category. */
  count: number;
}

function emptyCategoryMap(): Record<ProductCategory, UnifiedProduct[]> {
  return { electronics: [], home: [], fashion: [], sports: [], toys: [], all: [] };
}

/**
 * Turn one recommendation response into normalized items, preserving Best
 * Buy's own ordering. Items are NOT re-scored: `rank` is copied through and
 * the array order is the retailer's.
 */
export function normalizeBestBuyRecommendations(
  response: BestBuyRecommendationResponse | null | undefined,
  meta: {
    endpoint: BestBuyRecommendationEndpoint;
    category: ProductCategory;
    categoryId: string;
  }
): BestBuyRecommendationItem[] {
  const results: BestBuyTrendingProduct[] = response?.results ?? [];

  return results
    // A product has to render: title, image and a link are all required by
    // ProductCard. Price is required by the recommendation payload shape, but
    // a malformed entry must not take the whole feed down with it.
    .filter(
      (result) =>
        Boolean(result?.names?.title) &&
        Boolean(result?.images?.standard) &&
        Boolean(result?.links?.web)
    )
    .map((result, index) => ({
      product: normalizeBestBuyTrendingProduct({
        ...result,
        prices: result.prices ?? { regular: 0, current: 0 },
      }),
      endpoint: meta.endpoint,
      category: meta.category,
      categoryId: meta.categoryId,
      rank: typeof result.rank === 'number' ? result.rank : index + 1,
    }));
}

/**
 * Merge already-ranked lists into one list, a rank at a time: first item of
 * each list, then second item of each, and so on. Two feeds with different
 * head items both reach the top of the row, instead of the second feed
 * starting after the first one's tenth item.
 */
export function interleaveRecommendations<T>(lists: T[][]): T[] {
  const out: T[] = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let index = 0; index < longest; index++) {
    for (const list of lists) {
      const item = list[index];
      if (item !== undefined) out.push(item);
    }
  }
  return out;
}

/**
 * Merge the per-category feeds into one `Record<category, products>`.
 *
 * - Products are deduped per category by product id; the first feed to supply
 *   an item keeps it (trending before most-viewed, per
 *   `BESTBUY_RECOMMENDATION_ENDPOINTS`).
 * - `all` is the union across categories, itself interleaved so the head of
 *   the combined row is not one department.
 * - `limit` caps each individual category row; it is not padded.
 */
export function groupBestBuyRecommendationsByCategory(
  items: BestBuyRecommendationItem[],
  limit: number = BESTBUY_ITEMS_PER_CATEGORY
): Record<ProductCategory, UnifiedProduct[]> {
  const grouped = emptyCategoryMap();
  const seenPerCategory: Record<string, Set<string>> = {};
  const perCategory: Record<string, UnifiedProduct[]> = {};

  for (const item of items) {
    if (item.category === 'all') continue;
    const seen = (seenPerCategory[item.category] ??= new Set<string>());
    if (seen.has(item.product.id)) continue;
    seen.add(item.product.id);
    (perCategory[item.category] ??= []).push(item.product);
  }

  for (const [category, products] of Object.entries(perCategory)) {
    grouped[category as ProductCategory] = products.slice(0, limit);
  }

  // `all` is interleaved from the per-category heads so the combined list is
  // not "every electronics item, then every home item".
  const contributions = Object.values(perCategory);
  grouped.all = interleaveRecommendations(contributions).slice(0, limit);

  return grouped;
}

/** Drop repeat titles inside one row, keeping the first (highest-ranked) one. */
function dedupeRowTitles(products: UnifiedProduct[]): UnifiedProduct[] {
  const seen = new Set<string>();
  return products.filter((product) => {
    const key = productTitleKey(product.name ?? '');
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface MergeOptions {
  /**
   * Max cards of one product type in the painted head of a row (default 2).
   * This is the guard against the observed "electronics is all headphones /
   * fashion is all shoes" failure: a single deep shelf from one retailer used
   * to fill an entire row.
   */
  maxPerType?: number;
  /**
   * Bandit-chosen lead source per row. The matching head set claims item ids
   * first and is interleaved first, so its top card opens the row; the other
   * sets still follow a rank at a time. Claiming first matters because the
   * sets overlap — a recommendation is very often also a retailer's popular
   * pick, and rotating after claiming silently dropped the lead's items as
   * duplicates. An unknown/missing lead keeps the priority order of `headSets`.
   */
  leadByCategory?: Partial<Record<ProductCategory, string>>;
  /** Source id per head set, positionally aligned with `headSets`. */
  headSources?: Array<string | undefined>;
}

/**
 * Interleave each source's best items into a category row, then let the
 * keyword-categorised remainder fill in behind them.
 *
 * Why interleave instead of prepend: the four category carousels paint a
 * dozen cards, so appending one retailer's twenty recommendations in a block
 * made every row look like a single-store shelf ("six Best Buy TVs"). Mixing
 * a rank at a time keeps each source's own ordering internally but guarantees
 * the head of every row shows more than one retailer and more than one
 * product type.
 *
 * - `headSets` arrive in priority order; earlier sets win a duplicated id.
 * - An id supplied by a head set is removed from the base row so it cannot
 *   appear twice.
 * - `all` is rebuilt by interleaving the merged category heads, so the
 *   combined row is not "every electronics item, then every home item".
 * - Rows are capped at `limit`; nothing is padded.
 * - Each row is finally reordered by `diversifyRow`, which caps repeats of a
 *   single product type in the painted head. Interleaving alone does not stop
 *   a row that *only* has headphones from being twelve headphones.
 */
export function mergeCategoryHeads(
  base: Record<ProductCategory, UnifiedProduct[]>,
  headSets: Array<Partial<Record<ProductCategory, UnifiedProduct[]>>>,
  limit: number = CATEGORY_ROW_LIMIT,
  options: MergeOptions = {}
): Record<ProductCategory, UnifiedProduct[]> {
  const maxPerType = options.maxPerType ?? DEFAULT_MAX_PER_TYPE;

  const merged: Record<ProductCategory, UnifiedProduct[]> = {
    electronics: [],
    home: [],
    fashion: [],
    sports: [],
    toys: [],
    all: [],
  };

  // Index of the head set that should open each row, from the bandit.
  const leadIndexByCategory = new Map<ProductCategory, number>();
  const lead = options.leadByCategory;
  if (lead && options.headSources) {
    for (const category of ['electronics', 'home', 'fashion', 'sports', 'toys'] as const) {
      const wanted = lead[category];
      if (!wanted) continue;
      const index = options.headSources.indexOf(wanted);
      // Only meaningful when that source actually supplied something for the row.
      if (index >= 0 && (headSets[index]?.[category]?.length ?? 0) > 0) {
        leadIndexByCategory.set(category, index);
      }
    }
  }

  for (const category of ['electronics', 'home', 'fashion', 'sports', 'toys'] as const) {
    const lists: UnifiedProduct[][] = [];
    const claimed = new Set<string>();

    // Claim order: the bandit's chosen lead goes first, then the rest in their
    // own priority order. This is not cosmetic. Claiming used to run in fixed
    // priority order and the lead was only *rotated* afterwards, so a
    // co-visitation head whose items also appeared in Best Buy's head was
    // filtered out as duplicates before rotation — the row then opened with a
    // Best Buy card while the response still reported `lead: covisitation`
    // (observed live). The leading source must get first refusal on ids.
    const leadIndex = leadIndexByCategory.get(category);
    const claimOrder = headSets.map((_, index) => index);
    if (leadIndex !== undefined && leadIndex > 0) {
      claimOrder.splice(claimOrder.indexOf(leadIndex), 1);
      claimOrder.unshift(leadIndex);
    }

    for (const headIndex of claimOrder) {
      const heads = headSets[headIndex];
      if (!heads) continue;
      const products = (heads[category] ?? []).filter((product) => {
        if (!product?.id || claimed.has(product.id)) return false;
        claimed.add(product.id);
        return true;
      });
      if (products.length > 0) lists.push(products);
    }

    const rest = base[category].filter((product) => !claimed.has(product.id));
    if (rest.length > 0) lists.push(rest);

    // Interleaving mixes sources and types; the cap then guarantees the painted
    // head cannot be a single shelf (see search/diversity.ts).
    const row = dedupeRowTitles(interleaveRecommendations(lists)).slice(0, limit);
    merged[category] = diversifyRow(row, { maxPerType, limit });
  }

  const allRow = dedupeRowTitles(
    interleaveRecommendations(
      (['electronics', 'home', 'fashion', 'sports', 'toys'] as const).map((category) =>
        merged[category].slice(0, ALL_ROW_PER_CATEGORY)
      )
    )
  ).slice(0, limit);

  merged.all = diversifyRow(allRow, { maxPerType, limit });

  return merged;
}

interface FetchTarget {
  endpoint: BestBuyRecommendationEndpoint;
  categoryId?: string;
  category?: ProductCategory;
}

async function fetchOneFeed(target: FetchTarget): Promise<BestBuyRecommendationItem[]> {
  const response =
    target.endpoint === 'trendingViewed'
      ? await bestBuyAPI.getTrendingProducts(target.categoryId)
      : await bestBuyAPI.getMostViewedProducts(target.categoryId);

  return normalizeBestBuyRecommendations(response, {
    endpoint: target.endpoint,
    category: target.category ?? 'all',
    categoryId: target.categoryId ?? 'global',
  });
}

/** Settle every feed, keeping failures as statuses instead of throwing. */
async function fetchFeeds(
  feeds: readonly BestBuyCategoryFeed[],
  items: BestBuyRecommendationItem[],
  statuses: BestBuyRecommendationStatus[]
): Promise<void> {
  // Sequential on purpose: every request draws from the same per-key
  // rate-limited pool, so issuing them together would only trade failures for
  // the illusion of parallelism — and a department that is already full must
  // be able to skip its remaining feeds without paying for them.
  const seenPerCategory: Partial<Record<ProductCategory, Set<string>>> = {};

  for (const feed of feeds) {
    const seen = (seenPerCategory[feed.category] ??= new Set<string>());

    if (seen.size >= BESTBUY_ITEMS_PER_CATEGORY) {
      statuses.push({
        endpoint: feed.endpoints[0],
        categoryId: feed.categoryId,
        category: feed.category,
        fetched: 0,
        skipped: true,
      });
      continue;
    }

    for (const endpoint of feed.endpoints) {
      if (seen.size >= BESTBUY_ITEMS_PER_CATEGORY) {
        statuses.push({
          endpoint,
          categoryId: feed.categoryId,
          category: feed.category,
          fetched: 0,
          skipped: true,
        });
        continue;
      }

      try {
        const feedItems = await fetchOneFeed({
          endpoint,
          categoryId: feed.categoryId,
          category: feed.category,
        });
        items.push(...feedItems);
        for (const item of feedItems) seen.add(item.product.id);
        statuses.push({
          endpoint,
          categoryId: feed.categoryId,
          category: feed.category,
          fetched: feedItems.length,
        });
      } catch (error) {
        statuses.push({
          endpoint,
          categoryId: feed.categoryId,
          category: feed.category,
          fetched: 0,
          error: error instanceof Error ? error.message : String(error),
        });
        console.error(`Best Buy ${endpoint}(${feed.categoryId}) failed:`, error);
      }
    }
  }
}

// ── Cache (per fetch kind, in-flight shared) ────────────────────────────

interface CacheEntry<T> {
  at: number;
  value: T;
}

const categoryCache: { entry: CacheEntry<BestBuyCategoryRecommendations> | null; inflight: Promise<BestBuyCategoryRecommendations> | null } =
  { entry: null, inflight: null };
const popularCache: { entry: CacheEntry<UnifiedProduct[]> | null; inflight: Promise<UnifiedProduct[]> | null } =
  { entry: null, inflight: null };

/** Test hook: drop cached feeds so a suite can exercise the fetch path. */
export function resetBestBuyRecommendationCache(): void {
  categoryCache.entry = null;
  categoryCache.inflight = null;
  popularCache.entry = null;
  popularCache.inflight = null;
}

/**
 * Pull both recommendation endpoints for every mapped Best Buy category and
 * group the results into app-category rows for the home-page carousels.
 *
 * Never throws: a feed that fails (rate limit, outage) is reported in
 * `statuses` and simply contributes nothing.
 */
export async function fetchBestBuyCategoryRecommendations(): Promise<BestBuyCategoryRecommendations> {
  if (categoryCache.entry && Date.now() - categoryCache.entry.at < BESTBUY_RECOMMENDATION_TTL_MS) {
    return categoryCache.entry.value;
  }
  if (categoryCache.inflight) return categoryCache.inflight;

  categoryCache.inflight = (async () => {
    const items: BestBuyRecommendationItem[] = [];
    const statuses: BestBuyRecommendationStatus[] = [];
    await fetchFeeds(BESTBUY_CATEGORY_FEEDS, items, statuses);

    const byCategory = groupBestBuyRecommendationsByCategory(items);
    const count = new Set(items.map((item) => item.product.id)).size;
    const value: BestBuyCategoryRecommendations = { byCategory, statuses, count };

    // Only cache a fetch that produced something, so one rate-limited burst
    // does not pin empty carousels for the whole TTL.
    if (count > 0) categoryCache.entry = { at: Date.now(), value };
    return value;
  })().finally(() => {
    categoryCache.inflight = null;
  });

  return categoryCache.inflight;
}

/**
 * The flat "Popular" row: Best Buy's global trending and most-viewed heads,
 * then the head of a few department feeds so the row is not two narrow lists.
 *
 * Two requests used to be enough for a row that only showed a handful of Best
 * Buy cards, but that produced a monotonous slice — the same top-viewed
 * gadget cluster every time. The department heads are the cheapest way to add
 * variety (each is one request, and they are already cached by the carousel
 * fetch when both routes run in the same process).
 */
export async function fetchBestBuyPopularRecommendations(): Promise<UnifiedProduct[]> {
  if (popularCache.entry && Date.now() - popularCache.entry.at < BESTBUY_RECOMMENDATION_TTL_MS) {
    return popularCache.entry.value;
  }
  if (popularCache.inflight) return popularCache.inflight;

  popularCache.inflight = (async () => {
    const lists: UnifiedProduct[][] = [];

    for (const endpoint of BESTBUY_RECOMMENDATION_ENDPOINTS) {
      try {
        const items = await fetchOneFeed({ endpoint });
        lists.push(items.map((item) => item.product));
      } catch (error) {
        console.error(`Best Buy ${endpoint} (global) failed:`, error);
      }
    }

    // Department heads, broadest first — each one is a single request and
    // only contributes the top of its own ranking.
    for (const categoryId of POPULAR_DEPARTMENT_FEEDS) {
      try {
        const items = await fetchOneFeed({ endpoint: 'trendingViewed', categoryId });
        lists.push(items.slice(0, POPULAR_DEPARTMENT_ITEMS).map((item) => item.product));
      } catch (error) {
        console.error(`Best Buy trendingViewed(${categoryId}) failed:`, error);
      }
    }

    // Dedupe across the feeds — the same sku can be trending, most-viewed and
    // in a department head. The earlier (more global) feed keeps the slot.
    const seen = new Set<string>();
    const products = interleaveRecommendations(lists).filter((product) => {
      if (seen.has(product.id)) return false;
      seen.add(product.id);
      return true;
    });

    if (products.length > 0) popularCache.entry = { at: Date.now(), value: products };
    return products;
  })().finally(() => {
    popularCache.inflight = null;
  });

  return popularCache.inflight;
}
