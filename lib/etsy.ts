// ── Etsy Open API v3 client (server-only) ───────────────────────────────
//
// Auth is a single header — `x-api-key: <keystring>:<shared_secret>` — from
// https://www.etsy.com/developers/your-apps. No OAuth flow is needed to read
// public catalog data, and Etsy answers these requests from a normal server
// (no edge bot manager), which is what makes it a viable provider here.
//
// Two upstream calls per search:
//   1. GET /listings/active  — the actual keyword search (price filters are
//      native: `min_price` / `max_price`).
//   2. GET /listings/batch   — hydration for images and the shop name. The
//      search endpoint has no `includes` parameter, so step 2 is the only way
//      to get a thumbnail without one call per listing.
//
// Prices are requested in a single currency (`currency=USD`) because the
// ranker compares prices across providers; mixing shop currencies would make
// every cross-retailer comparison wrong.

import type {
  EtsyActiveListingsResponse,
  EtsyBatchListingsResponse,
  EtsyShopListingWithAssociations,
} from '@/types/etsy';

const ETSY_API_BASE = 'https://openapi.etsy.com/v3/application';

/** Documented maximum for `limit` on findAllListingsActive. */
const MAX_LIMIT = 100;

/** Batches are chunked so a large result limit cannot build an oversized URL. */
const MAX_BATCH_IDS = 100;

/**
 * The orchestrator gives each provider `PROVIDER_TOOL_TIMEOUT_MS` (8s by
 * default) for *the whole adapter call*, so the two requests here share that
 * budget rather than each getting it: search first (the part that matters),
 * then hydration with whatever is left.
 */
const SEARCH_TIMEOUT_MS = 4_000;
const HYDRATION_TIMEOUT_MS = 3_000;
/** Below this much remaining budget, hydration is skipped instead of risking the timeout. */
const HYDRATION_SKIP_AFTER_MS = 5_000;

/** One currency for every listing, so cross-provider price ranking stays valid. */
const PRICE_CURRENCY = 'USD';

/** The app is US-facing; `buyer_country` narrows listings to ones that ship here. */
const BUYER_COUNTRY = 'US';

export class EtsyApiError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'EtsyApiError';
    this.status = status;
  }
}

/**
 * The key Etsy expects in `x-api-key`, or undefined when unconfigured.
 *
 * `ETSY_API_KEY` is used verbatim (it already has the `keystring:shared_secret`
 * form Etsy requires). `ETSY_KEYSTRING` + `ETSY_SHARED_SECRET` are accepted as
 * separate values for people who would rather not paste a compound secret.
 */
export function getEtsyApiKey(): string | undefined {
  const combined = process.env.ETSY_API_KEY?.trim();
  if (combined) return combined;

  const keystring = process.env.ETSY_KEYSTRING?.trim();
  const sharedSecret = process.env.ETSY_SHARED_SECRET?.trim();
  if (keystring && sharedSecret) return `${keystring}:${sharedSecret}`;

  return undefined;
}

export function isEtsyConfigured(): boolean {
  return getEtsyApiKey() !== undefined;
}

/** True for failures that mean "the key is missing or wrong", not "the shop is down". */
export function isEtsyAuthError(error: unknown): boolean {
  if (!(error instanceof EtsyApiError)) return false;
  if (error.status === 401) return true;
  return error.status === 403 && /api key|keystring/i.test(error.message);
}

// ── Request plumbing ────────────────────────────────────────────────────

async function etsyFetch<T>(
  path: string,
  params: URLSearchParams,
  apiKey: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const composed = signal ? AbortSignal.any([signal, timeout]) : timeout;

  const response = await fetch(`${ETSY_API_BASE}${path}?${params.toString()}`, {
    method: 'GET',
    headers: {
      'x-api-key': apiKey,
      Accept: 'application/json',
    },
    cache: 'no-store',
    signal: composed,
  });

  if (!response.ok) {
    // Etsy's failures carry a human-readable reason (`{ "error": "..." }`),
    // which is far more useful in a warning than a bare status code.
    const body = await response.text().catch(() => '');
    let detail = body.slice(0, 300);
    try {
      const parsed = JSON.parse(body) as { error?: unknown };
      if (typeof parsed.error === 'string') detail = parsed.error;
    } catch {
      // Not JSON — keep the raw text.
    }
    throw new EtsyApiError(
      `Etsy API error: ${response.status} ${response.statusText}${detail ? ` - ${detail}` : ''}`,
      response.status
    );
  }

  return (await response.json()) as T;
}

// ── Search parameters ───────────────────────────────────────────────────

export interface EtsySearchParams {
  keywords: string;
  /** 1–100; clamped. */
  limit?: number;
  offset?: number;
  /** Major units (dollars) — Etsy takes them as a float. */
  minPrice?: number;
  maxPrice?: number;
  /** Etsy taxonomy node id. */
  taxonomyId?: number;
  sortOn?: 'created' | 'price' | 'updated' | 'score';
  sortOrder?: 'asc' | 'desc';
  currency?: string;
  buyerCountry?: string;
  signal?: AbortSignal;
}

export interface EtsySearchResult {
  /** Search hits, hydrated with images/shop when hydration succeeded. */
  listings: EtsyShopListingWithAssociations[];
  /** Total number of matching listings Etsy reports (not the page size). */
  totalCount: number;
  /**
   * Set when search succeeded but hydration did not. The listings are still
   * usable — they just have no images — so this is a warning, never a failure.
   */
  hydrationError?: string;
}

// ── Client ──────────────────────────────────────────────────────────────

export class EtsyAPI {
  /** Raw search page, no associations. */
  async searchListings(
    params: EtsySearchParams
  ): Promise<EtsyActiveListingsResponse> {
    const apiKey = getEtsyApiKey();
    if (!apiKey) {
      throw new EtsyApiError(
        'Etsy API key is not configured (set ETSY_API_KEY to "keystring:shared_secret")',
        401
      );
    }

    const limit = Math.min(Math.max(params.limit ?? 24, 1), MAX_LIMIT);
    const search = new URLSearchParams({
      keywords: params.keywords,
      limit: String(limit),
      currency: params.currency ?? PRICE_CURRENCY,
      buyer_country: params.buyerCountry ?? BUYER_COUNTRY,
      // `score` is Etsy's relevance order and is always descending.
      sort_on: params.sortOn ?? 'score',
      sort_order: params.sortOrder ?? 'desc',
      is_safe: 'true',
      ...(params.offset !== undefined ? { offset: String(params.offset) } : {}),
      ...(params.minPrice !== undefined ? { min_price: String(params.minPrice) } : {}),
      ...(params.maxPrice !== undefined ? { max_price: String(params.maxPrice) } : {}),
      ...(params.taxonomyId !== undefined ? { taxonomy_id: String(params.taxonomyId) } : {}),
    });

    return etsyFetch<EtsyActiveListingsResponse>(
      '/listings/active',
      search,
      apiKey,
      SEARCH_TIMEOUT_MS,
      params.signal
    );
  }

  /**
   * Hydrate listing ids with images and shop data.
   *
   * `listing_ids` is comma-separated; Etsy's batch endpoints take the list that
   * way, and a repeated-parameter form is not documented.
   */
  async getListingsByIds(
    listingIds: readonly number[],
    options: { includes?: Array<'Images' | 'Shop'>; signal?: AbortSignal } = {}
  ): Promise<EtsyShopListingWithAssociations[]> {
    const apiKey = getEtsyApiKey();
    if (!apiKey) {
      throw new EtsyApiError(
        'Etsy API key is not configured (set ETSY_API_KEY to "keystring:shared_secret")',
        401
      );
    }
    if (listingIds.length === 0) return [];

    const includes = options.includes ?? ['Images', 'Shop'];
    const hydrated: EtsyShopListingWithAssociations[] = [];

    for (let i = 0; i < listingIds.length; i += MAX_BATCH_IDS) {
      const chunk = listingIds.slice(i, i + MAX_BATCH_IDS);
      const params = new URLSearchParams({
        listing_ids: chunk.join(','),
        includes: includes.join(','),
      });
      const page = await etsyFetch<EtsyBatchListingsResponse>(
        '/listings/batch',
        params,
        apiKey,
        HYDRATION_TIMEOUT_MS,
        options.signal
      );
      hydrated.push(...(page.results ?? []));
    }

    return hydrated;
  }

  /**
   * Search, then hydrate. Hydration failure degrades to image-less listings
   * instead of throwing away a perfectly good result set.
   */
  async search(params: EtsySearchParams): Promise<EtsySearchResult> {
    const startedAt = performance.now();
    const page = await this.searchListings(params);
    const results = page.results ?? [];

    if (results.length === 0) {
      return { listings: [], totalCount: page.count ?? 0 };
    }

    // Hydration is the optional half of the call: without it the cards have no
    // image, but the listings, prices and URLs are all still correct.
    if (performance.now() - startedAt > HYDRATION_SKIP_AFTER_MS) {
      return {
        listings: results,
        totalCount: page.count ?? results.length,
        hydrationError: 'skipped — provider time budget already spent on the search',
      };
    }

    try {
      const hydrated = await this.getListingsByIds(
        results.map((listing) => listing.listing_id),
        { signal: params.signal }
      );
      const byId = new Map(hydrated.map((listing) => [listing.listing_id, listing]));

      return {
        listings: results.map((listing) => byId.get(listing.listing_id) ?? listing),
        totalCount: page.count ?? results.length,
      };
    } catch (error) {
      return {
        listings: results,
        totalCount: page.count ?? results.length,
        hydrationError: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

export const etsyAPI = new EtsyAPI();
