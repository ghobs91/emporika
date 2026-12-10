import {
  BestBuyCategoryResponse,
  BestBuySearchParams,
  BestBuySearchResponse,
  BestBuyProduct,
  BestBuyRecommendationEndpoint,
  BestBuyRecommendationResponse,
} from '@/types/bestbuy';
import {
  bestBuyProductMatchesQuery,
  bestBuyQueryTokens,
  pickBestBuyCategories,
  type BestBuyCategory,
} from '@/search/providers/bestbuy-category';

const BESTBUY_API_BASE = 'https://api.bestbuy.com/v1/products';
const BESTBUY_CATEGORIES_BASE = 'https://api.bestbuy.com/v1/categories';

/**
 * Best Buy's recommendation endpoints (`trendingViewed`, `mostViewed`) are
 * served from a separate, stringently rate-limited pool: requests closer than
 * roughly half a second apart answer HTTP 403 with
 * `"The provided API Key has reached the per second limit allotted to it."`
 * (measured 2026-12-03: 0.35s spacing failed 2 of 10 requests, 1.0s spacing
 * never failed). Every recommendation request therefore goes through one
 * serial queue with a minimum gap, and a 403 is retried with backoff rather
 * than costing a whole category its products.
 */
const RECOMMENDATION_MIN_GAP_MS = 550;
const RECOMMENDATION_MAX_ATTEMPTS = 3;
const RECOMMENDATION_BACKOFF_BASE_MS = 700;

let recommendationQueue: Promise<unknown> = Promise.resolve();
let lastRecommendationAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 403s from the per-second limit and quota 403s are both retryable here. */
function isBestBuyThrottleError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('403') && /per second limit|over quota/i.test(message);
}

/**
 * Recommendation path for a request (no key, no query string) — exported so
 * the URL shape can be asserted without touching the network. Best Buy's
 * documented form is `products/<endpoint>(categoryId=<id>)`, NOT the
 * path-style `products((categoryPath.id=<id>))/<endpoint>` which answers 404.
 */
export function buildBestBuyRecommendationPath(
  endpoint: BestBuyRecommendationEndpoint,
  categoryId?: string
): string {
  if (categoryId && !/^[A-Za-z0-9]+$/.test(categoryId)) {
    throw new Error(`Invalid Best Buy category id: ${categoryId}`);
  }
  return categoryId ? `products/${endpoint}(categoryId=${categoryId})` : `products/${endpoint}`;
}

/**
 * Run a recommendation request through the shared serial queue: wait out the
 * minimum gap, then fetch. Retries the transient per-second 403.
 */
async function scheduleRecommendation<T>(task: () => Promise<T>): Promise<T> {
  const run = recommendationQueue.then(async () => {
    for (let attempt = 1; ; attempt++) {
      const wait = lastRecommendationAt + RECOMMENDATION_MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastRecommendationAt = Date.now();

      try {
        return await task();
      } catch (error) {
        if (attempt >= RECOMMENDATION_MAX_ATTEMPTS || !isBestBuyThrottleError(error)) {
          throw error;
        }
        await sleep(RECOMMENDATION_BACKOFF_BASE_MS * attempt);
      }
    }
  });

  // Keep the queue alive even when this task fails, so one bad request does
  // not wedge every later recommendation call.
  recommendationQueue = run.catch(() => undefined);
  return run;
}

/**
 * Product search shares the same per-key, per-second quota as the
 * recommendation feeds, but unlike that path it had no spacing at all: a gift
 * run fans out several searches across the same second and Best Buy answered
 * `403 "reached the per second limit"` for every request after the first —
 * which the pipeline then reported as a silent zero-product retailer.
 *
 * Search therefore goes through one serial queue with a minimum gap and a
 * single retry. A one-second wait beats a retailer that never appears.
 */
const PRODUCT_MIN_GAP_MS = 1050;
const PRODUCT_MAX_ATTEMPTS = 2;
const PRODUCT_BACKOFF_MS = 800;

let productQueue: Promise<unknown> = Promise.resolve();
let lastProductAt = 0;

/**
 * Category choices are stable for a given set of query words, and each one
 * costs a request against a one-request-per-second quota, so they are cached
 * for the life of the process. The key is the folded token set, so
 * "gaming headset microphone" and "gaming headset" share an entry.
 */
const CATEGORY_CACHE_LIMIT = 200;

/**
 * How many candidate categories may be probed before falling back to an
 * unscoped search. Every probe is a request against a one-request-per-second
 * key, so two keeps a scoped search near ~2s.
 */
const BESTBUY_CATEGORY_PROBES = 2;
const categoryCache = new Map<string, BestBuyCategory[]>();

/**
 * Clear the product-search queue. Tests only: the gap is measured against
 * `Date.now()`, so a leftover timestamp from a fake clock would stall the next
 * real run.
 */
export function resetBestBuyProductQueue(): void {
  productQueue = Promise.resolve();
  lastProductAt = 0;
  categoryCache.clear();
}

async function scheduleProductSearch<T>(task: () => Promise<T>): Promise<T> {
  const run = productQueue.then(async () => {
    for (let attempt = 1; ; attempt++) {
      const wait = lastProductAt + PRODUCT_MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastProductAt = Date.now();

      try {
        return await task();
      } catch (error) {
        if (attempt >= PRODUCT_MAX_ATTEMPTS || !isBestBuyThrottleError(error)) {
          throw error;
        }
        await sleep(PRODUCT_BACKOFF_MS);
      }
    }
  });

  productQueue = run.catch(() => undefined);
  return run;
}

const BESTBUY_PRODUCT_SHOW = [
  'sku', 'name', 'type', 'regularPrice', 'salePrice', 'onSale', 'percentSavings',
  'url', 'addToCartUrl', 'image', 'thumbnailImage', 'mediumImage', 'largeFrontImage',
  'customerReviewAverage', 'customerReviewCount', 'shortDescription', 'longDescription',
  'manufacturer', 'modelNumber', 'upc', 'categoryPath', 'freeShipping',
  'inStoreAvailability', 'onlineAvailability',
  // The detail table, feature bullets and physical properties are the only
  // structured specs Best Buy publishes; `show` decides what comes back.
  'details', 'features', 'color', 'height', 'width', 'depth', 'weight',
  'warrantyLabor', 'warrantyParts', 'includedItemList',
].join(',');

/**
 * Product-search filter for a query, optionally scoped to a category.
 *
 * Best Buy canonicalises ids with quotes (`(categoryPath.id="pcmcat…")`);
 * unquoted ids silently match nothing.
 */
export function buildBestBuyProductsFilter(query: string, categoryId?: string): string {
  const encoded = encodeURIComponent(query);
  if (!categoryId) return `((search=${encoded}))`;
  if (!/^[A-Za-z0-9]+$/.test(categoryId)) {
    throw new Error(`Invalid Best Buy category id: ${categoryId}`);
  }
  return `((search=${encoded})&(categoryPath.id="${categoryId}"))`;
}

export class BestBuyAPI {
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = process.env.BESTBUY_API_KEY || apiKey;
  }

  /**
   * The catalogue categories that plausibly match a query, best first.
   *
   * Best Buy's relevance ordering is global and phrase-blind, so scoping to a
   * category is what makes "playstation 5 console" return consoles instead of
   * PS4 games — see `search/providers/bestbuy-category.ts`. Its category
   * search is fuzzy as well, so this returns a ranked shortlist and the caller
   * confirms the winner with a real product search. The lookup shares the
   * product queue because it draws on the same per-second quota.
   */
  async findCategoryCandidates(query: string): Promise<BestBuyCategory[]> {
    if (!this.apiKey) return [];
    const tokens = bestBuyQueryTokens(query);
    if (tokens.length === 0) return [];
    const key = [...tokens].sort().join(' ');

    const cached = categoryCache.get(key);
    if (cached !== undefined) return cached;

    const searchParams = new URLSearchParams({
      apiKey: this.apiKey,
      format: 'json',
      // A wide page is what makes the *right* category show up at all: 25 hits
      // for "wireless gaming controller" are mice, speakers and earbuds.
      pageSize: '100',
      show: 'id,name,path',
    });
    const url = `${BESTBUY_CATEGORIES_BASE}((search=${encodeURIComponent(query)}))?${searchParams.toString()}`;

    let chosen: BestBuyCategory[] = [];
    try {
      const body = await scheduleProductSearch(async () => {
        const response = await fetch(url, { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' });
        if (!response.ok) {
          throw new Error(`Best Buy categories API error: ${response.status} ${response.statusText}`);
        }
        return (await response.json()) as BestBuyCategoryResponse;
      });

      chosen = pickBestBuyCategories(
        query,
        (body.categories ?? []).map((category) => ({
          id: category.id,
          name: category.name,
          path: (category.path ?? []).map((entry) => entry.name),
        }))
      );
    } catch {
      // A category lookup is an optimisation; a failure must not lose the
      // retailer, so the caller falls back to an unscoped search.
      chosen = [];
    }

    if (categoryCache.size >= CATEGORY_CACHE_LIMIT) {
      const oldest = categoryCache.keys().next().value;
      if (oldest !== undefined) categoryCache.delete(oldest);
    }
    categoryCache.set(key, chosen);
    return chosen;
  }

  /**
   * One page of products for a filter, with no category decisions. Every
   * request goes through the serial queue because the key allows one request
   * per second.
   */
  private async fetchProducts(
    query: string,
    categoryId: string | undefined,
    searchParams: URLSearchParams
  ): Promise<BestBuySearchResponse> {
    const url = `${BESTBUY_API_BASE}${buildBestBuyProductsFilter(query, categoryId)}?${searchParams.toString()}`;

    return scheduleProductSearch(async () => {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'Accept': 'application/json',
        },
        cache: 'no-store',
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(
          `Best Buy products API error: ${response.status} ${response.statusText} - ${errorText}`
        );
      }

      return response.json();
    });
  }

  async searchProducts(params: BestBuySearchParams): Promise<BestBuySearchResponse> {
    if (!this.apiKey) {
      throw new Error('Best Buy API key is not configured');
    }

    const searchParams = new URLSearchParams({
      apiKey: this.apiKey,
      format: 'json',
      ...(params.pageSize && { pageSize: params.pageSize.toString() }),
      ...(params.page && { page: params.page.toString() }),
      ...(params.sort && { sort: params.sort }),
      show: params.show || 'sku,name,type,regularPrice,salePrice,onSale,url,addToCartUrl,image,thumbnailImage,mediumImage,largeFrontImage,customerReviewAverage,customerReviewCount,shortDescription,longDescription,manufacturer,modelNumber,upc,categoryPath,freeShipping,inStoreAvailability,onlineAvailability',
    });

    if (params.categoryId) {
      return this.fetchProducts(params.query, params.categoryId, searchParams);
    }

    // Best Buy orders a bag-of-words match by a global ranking that ignores the
    // phrase, so the unscoped answer to "playstation 5 console" is PS4 games
    // and a 12V power supply. Scoping to the matching catalogue category is
    // what surfaces the product, and since Best Buy's category search is fuzzy
    // too, a candidate only counts once it returns products.
    if (params.categoryScope !== false && !params.sort) {
      for (const candidate of (await this.findCategoryCandidates(params.query)).slice(0, BESTBUY_CATEGORY_PROBES)) {
        const scoped = await this.fetchProducts(params.query, candidate.id, searchParams);
        // A category can rank well and still hold nothing related — Best Buy
        // answers "wireless gaming controller" with a Cricket Wireless card —
        // so the products themselves have to share the query's words.
        const relevant = (scoped.products ?? []).filter((product) =>
          bestBuyProductMatchesQuery(params.query, product.name ?? '')
        );
        if (relevant.length > 0) return { ...scoped, products: relevant, total: relevant.length };
      }
    }

    const unscoped = await this.fetchProducts(params.query, undefined, searchParams);
    // The unscoped answer is the bag-of-words ranking that needed fixing, so it
    // gets the same per-product relevance pass. If nothing survives, the raw
    // answer is better than an empty one.
    const relevant = (unscoped.products ?? []).filter((product) =>
      bestBuyProductMatchesQuery(params.query, product.name ?? '')
    );
    return relevant.length > 0
      ? { ...unscoped, products: relevant, total: relevant.length }
      : unscoped;
  }

  /**
   * Products Best Buy itself marks as on sale, filtered server-side.
   *
   * `onSale=true` is the merchant's own declaration, so this feed never has to
   * infer a markdown. The API is rate-limited per second (HTTP 403 with
   * "reached the per second limit"), so callers must space requests out — see
   * search/deals/sources/bestbuy.ts.
   */
  async getOnSaleProducts(params: {
    page?: number;
    pageSize?: number;
    minPercentSavings?: number;
    /** Keep accessories and liquidation junk out of a "best deals" feed. */
    minPrice?: number;
    minReviews?: number;
    /** Best Buy's own short-term sales rank, ascending = best sellers first. */
    sort?: string;
  } = {}): Promise<BestBuySearchResponse> {
    if (!this.apiKey) {
      throw new Error('Best Buy API key is not configured');
    }

    const conditions = [
      '(onSale=true)',
      '(onlineAvailability=true)',
      `(percentSavings>${params.minPercentSavings ?? 20})`,
    ];
    if (params.minPrice !== undefined) conditions.push(`(salePrice>${params.minPrice})`);
    if (params.minReviews !== undefined) {
      conditions.push(`(customerReviewCount>${params.minReviews})`);
    }

    const searchParams = new URLSearchParams({
      apiKey: this.apiKey,
      format: 'json',
      pageSize: String(params.pageSize ?? 50),
      page: String(params.page ?? 1),
      sort: params.sort ?? 'salesRankShortTerm.asc',
      show: BESTBUY_PRODUCT_SHOW,
    });

    const response = await fetch(
      `${BESTBUY_API_BASE}(${conditions.join('&')})?${searchParams.toString()}`,
      { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' }
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Best Buy on-sale API error: ${response.status} ${response.statusText} - ${errorText}`);
    }

    const payload = (await response.json()) as BestBuySearchResponse;
    return { ...payload, products: (payload.products ?? []) as BestBuyProduct[] };
  }

  /**
   * Best Buy's own trending ranking, globally or for one category.
   * `categoryId` is a Best Buy category id (e.g. `abcat0100000`); the products
   * themselves carry no category path, so the caller is responsible for
   * knowing which category it asked for.
   */
  async getTrendingProducts(categoryId?: string): Promise<BestBuyRecommendationResponse> {
    return this.getRecommendations('trendingViewed', categoryId);
  }

  /**
   * Best Buy's most-viewed ranking, globally or for one category. Same
   * response shape as `getTrendingProducts`; items carry `rank`.
   */
  async getMostViewedProducts(categoryId?: string): Promise<BestBuyRecommendationResponse> {
    return this.getRecommendations('mostViewed', categoryId);
  }

  private async getRecommendations(
    endpoint: BestBuyRecommendationEndpoint,
    categoryId?: string
  ): Promise<BestBuyRecommendationResponse> {
    if (!this.apiKey) {
      throw new Error('Best Buy API key is not configured');
    }

    const path = buildBestBuyRecommendationPath(endpoint, categoryId);
    const searchParams = new URLSearchParams({
      apiKey: this.apiKey,
      format: 'json',
    });

    return scheduleRecommendation(async () => {
      const response = await fetch(`https://api.bestbuy.com/v1/${path}?${searchParams.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(
          `Best Buy ${endpoint} API error: ${response.status} ${response.statusText} - ${errorText}`
        );
      }

      return response.json();
    });
  }
}

export const bestBuyAPI = new BestBuyAPI(
  process.env.BESTBUY_API_KEY || ''
);
