// ── Lowe's Product Catalog API client (server-only) ─────────────────────
//
// Docs: https://developer.lowes.com/portal/business-components/Product%20Catalog/
//
// Auth is two headers, both of which have to be right:
//   Authorization: Bearer <access_token>
//   X-Partner-Id: <client_id>
// Lowe's issues both per approved partner; a request missing either is the
// "Valid API key required" 401 the portal itself returns.
//
// Endpoints used here: `GET /search/items` only. Lowe's also documents
// `POST /items` (batch by omniItemId, max 100) and `POST /products/details`
// (single item) — those are the right hooks for detail enrichment and are
// deliberately not called yet, because one request per search is already the
// whole of what a first integration needs.
//
// ── The part that is genuinely unknown ─────────────────────────────────
//
// Lowe's publishes the request contract but not the response body: every
// sample in their docs is a placeholder comment. The reader below therefore
// resolves each field by *name* across the payload graph, preferring the
// names Lowe's uses in its published SFTP feeds (`product_id`, `title`,
// `brand`, `pdp_url`, `primary_image_url`, `selling_price`, `stock`). It is
// deliberately shallow-first and logged rather than silent: when partner
// access lands and the real shape is known, `readItem` is the only function
// that has to change.

import type { LowesErrorBody, LowesItem, LowesSearchPage } from '@/types/lowes';

/** Documented gateway host; `LOWES_API_BASE` overrides it for a staging host. */
const DEFAULT_LOWES_API_BASE = 'https://apis-b2b.lowes.com/lowesx-marketplace-gateway/api/v1';

/**
 * Lowe's product images. A payload that returns a root-relative path
 * (`/productimages/...`) is assumed to live on this CDN — **unverified** until
 * partner access arrives; it is one constant so it is one line to correct.
 */
const LOWES_IMAGE_BASE = 'https://mobileimages.lowes.com';

/** The orchestrator gives an adapter ~8s in total; leave room to return a partial. */
const SEARCH_TIMEOUT_MS = 4_500;

/** Lowe's answers with a normal search page; more than this is not one request. */
const MAX_RESULTS = 60;

export class LowesApiError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'LowesApiError';
    this.status = status;
    this.code = code;
  }
}

// ── Configuration ──────────────────────────────────────────────────────

export function getLowesPartnerId(): string | undefined {
  const value = process.env.LOWES_PARTNER_ID?.trim();
  return value || undefined;
}

export function getLowesAccessToken(): string | undefined {
  const value = process.env.LOWES_ACCESS_TOKEN?.trim();
  return value || undefined;
}

/**
 * Lowe's needs *both* credentials. Reporting "configured" with only one of them
 * set would send every search into a guaranteed 401.
 */
export function isLowesConfigured(): boolean {
  return getLowesPartnerId() !== undefined && getLowesAccessToken() !== undefined;
}

/**
 * True for failures that mean "the credentials are missing, wrong or expired",
 * not "Lowe's is down". An expired partner token is the expected first failure
 * after approval, so it must read as a configuration problem.
 */
export function isLowesAuthError(error: unknown): boolean {
  if (!(error instanceof LowesApiError)) return false;
  if (error.status === 401 || error.status === 403) return true;
  return /AUTHENTICATION_ERROR|valid api key|unauthori[sz]ed|invalid[_ ]token|jwt/i.test(error.message);
}

/** 429 — Lowe's asking us to slow down, which is not a bot wall. */
export function isLowesThrottled(error: unknown): boolean {
  return error instanceof LowesApiError && error.status === 429;
}

function apiBase(): string {
  const configured = process.env.LOWES_API_BASE?.trim();
  return (configured && configured.replace(/\/+$/, '')) || DEFAULT_LOWES_API_BASE;
}

// ── Request plumbing ───────────────────────────────────────────────────

async function lowesFetch<T>(
  path: string,
  init: { method: 'GET' | 'POST'; query?: URLSearchParams; body?: unknown; signal?: AbortSignal }
): Promise<T> {
  const partnerId = getLowesPartnerId();
  const accessToken = getLowesAccessToken();
  if (!partnerId || !accessToken) {
    throw new LowesApiError(
      "Lowe's credentials are not configured (set LOWES_PARTNER_ID and LOWES_ACCESS_TOKEN)",
      401,
      'MISSING_CREDENTIALS'
    );
  }

  const url = new URL(`${apiBase()}${path}`);
  if (init.query) {
    for (const [key, value] of init.query) url.searchParams.set(key, value);
  }

  const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  const composed = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;

  const response = await fetch(url, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-Partner-Id': partnerId,
      Accept: 'application/json',
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
    signal: composed,
  });

  if (!response.ok) {
    // Lowe's errors carry the reason in `message` (documented shape) or in
    // `error_description` (observed on the live gateway); that sentence is the
    // only part a human can act on.
    const text = await response.text().catch(() => '');
    let detail = text.slice(0, 300);
    let code: string | undefined;
    try {
      const parsed = JSON.parse(text) as LowesErrorBody;
      const message = parsed.message ?? parsed.error_description ?? parsed.error;
      if (typeof message === 'string') detail = message;
      if (typeof parsed.code === 'string') code = parsed.code;
      else if (typeof parsed.error === 'string') code = parsed.error;
    } catch {
      // Not JSON — keep the raw text.
    }
    throw new LowesApiError(
      `Lowe's API error: ${response.status} ${response.statusText}${detail ? ` - ${detail}` : ''}`,
      response.status,
      code
    );
  }

  return (await response.json()) as T;
}

// ── Payload reader ─────────────────────────────────────────────────────

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Shallow-first search for the first *own* property named one of `keys`.
 *
 * Breadth-first rather than depth-first so a top-level `title` always wins over
 * a nested `title` that happens to belong to something else (a shipping-method
 * name, a store record). Depth is capped: a pathological payload must not turn
 * into a graph walk.
 */
function findValue(root: unknown, keys: readonly string[], maxDepth = 4): unknown {
  if (keys.length === 0) return undefined;
  const queue: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  const seen = new Set<unknown>();

  while (queue.length > 0) {
    const { value, depth } = queue.shift()!;
    if (depth > maxDepth || !value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);

    if (Array.isArray(value)) {
      for (const entry of value.slice(0, 25)) {
        if (entry && typeof entry === 'object') queue.push({ value: entry, depth: depth + 1 });
      }
      continue;
    }

    const record = value as JsonObject;
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      const found = record[key];
      // `0` and `false` are real answers; only nullish/empty are misses.
      if (found !== undefined && found !== null && found !== '') return found;
    }
    for (const entry of Object.values(record)) {
      if (entry && typeof entry === 'object') queue.push({ value: entry, depth: depth + 1 });
    }
  }

  return undefined;
}

/** First numeric reading of `value`, tolerating `"8.98"`, `"$8.98"` and `{ value: 8.98 }`. */
function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    // Keep digits, one decimal point and a leading sign; drop $ and thousands commas.
    const cleaned = value.replace(/[^0-9.-]/g, '');
    if (!cleaned) return undefined;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (isObject(value)) {
    return toNumber(findValue(value, ['amount', 'value', 'centAmount', 'price', 'sellingPrice']));
  }
  return undefined;
}

/** First non-empty string reading of `value`, unwrapping `{ name: … }` / `{ value: … }`. */
function toText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === 'number') return String(value);
  if (isObject(value)) {
    return toText(findValue(value, ['name', 'value', 'label', 'description']));
  }
  return undefined;
}

function toTextList(value: unknown, max = 10): string[] {
  if (value === undefined || value === null) return [];
  const entries = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const entry of entries) {
    const text = toText(entry);
    if (text) out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

function absoluteImageUrl(raw: string): string | undefined {
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('//')) return `https:${raw}`;
  if (raw.startsWith('/')) return `${LOWES_IMAGE_BASE}${raw}`;
  return undefined;
}

/**
 * Availability, from a flag or from a unit count.
 *
 * `stock: 0` is the SFTP feed's way of saying "none at this location", so a
 * present zero *is* an answer — unlike an absent quantity, which stays unknown.
 */
function readAvailability(root: unknown, quantity: number | undefined): 'in_stock' | 'out_of_stock' | 'unknown' {
  const flag = findValue(root, [
    'availability',
    'availabilityStatus',
    'availability_status',
    'inventoryStatus',
    'inventory_status',
    'stockStatus',
    'stock_status',
    'inStock',
    'in_stock',
    'available',
    'availabilityType',
    'availability_type',
  ]);

  if (typeof flag === 'boolean') return flag ? 'in_stock' : 'out_of_stock';
  const text = toText(flag)?.toLowerCase();
  if (text) {
    if (/out[\s_-]?of[\s_-]?stock|not[\s_-]?available|unavailable|sold[\s_-]?out|discontinued/.test(text)) {
      return 'out_of_stock';
    }
    if (/in[\s_-]?stock|available|in[\s_-]?store|limited/.test(text)) return 'in_stock';
  }

  if (quantity !== undefined) return quantity > 0 ? 'in_stock' : 'out_of_stock';
  return 'unknown';
}

/**
 * The item array inside whatever envelope Lowe's sends.
 *
 * Tolerates a bare array, `{ items: [...] }`, `{ data: { items: [...] } }` and
 * an Elasticsearch-style `hits: [{ _source: {...} }]` — all common shapes for an
 * internal search gateway. Anything else returns `undefined` so the caller can
 * say "unrecognised envelope" instead of "no results".
 */
function findItemArray(root: unknown): unknown[] | undefined {
  if (Array.isArray(root)) return root;

  const keys = [
    'items',
    'products',
    'results',
    'documents',
    'itemList',
    'searchResults',
    'hits',
    'records',
  ];

  const queue: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  const seen = new Set<unknown>();

  while (queue.length > 0) {
    const { value, depth } = queue.shift()!;
    if (depth > 4 || !value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) continue;

    const record = value as JsonObject;
    for (const key of keys) {
      const candidate = record[key];
      if (Array.isArray(candidate)) return candidate;
    }
    for (const entry of Object.values(record)) {
      if (entry && typeof entry === 'object') queue.push({ value: entry, depth: depth + 1 });
    }
  }

  return undefined;
}

/** Elasticsearch wraps each hit; unwrap before reading fields. */
function unwrapEntry(entry: unknown): unknown {
  if (!isObject(entry)) return entry;
  const source = entry._source ?? entry._doc ?? entry.source;
  return isObject(source) ? source : entry;
}

/**
 * Read one payload entry into a `LowesItem`.
 *
 * Returns `undefined` when there is no usable title or identity — an item we
 * cannot name is not a product we can show, and inventing one would be worse
 * than dropping it (the caller counts these and warns).
 */
function readItem(raw: unknown): LowesItem | undefined {
  const entry = unwrapEntry(raw);
  if (!isObject(entry)) return undefined;

  // Every key list here carries both spellings: Lowe's search payloads are
  // camelCase while the feeds it publishes are snake_case, and the same item
  // fields appear in both.
  const titleValue = findValue(entry, [
    'title',
    'productTitle',
    'product_title',
    'productName',
    'product_name',
    'itemName',
    'displayName',
  ]);
  // `description` is the last resort: Lowe's feed calls the product's name
  // `title` and its prose `description`, but a search payload may only carry
  // one of them, and a short description is still a usable card title.
  const descriptionValue = findValue(entry, [
    'description',
    'longDescription',
    'long_description',
    'productDescription',
    'product_description',
  ]);
  const title = toText(titleValue) ?? (toText(descriptionValue)?.slice(0, 200) || undefined);
  if (!title) return undefined;

  const omniItemId =
    toText(
      findValue(entry, [
        'omniItemId',
        'omniItemID',
        'omni_item_id',
        'productId',
        'product_id',
        'itemId',
        'item_id',
        'skuId',
        'sku_id',
      ])
    ) ?? toText(findValue(entry, ['itemNumber', 'item_number', 'itemNo', 'item_no']));
  if (!omniItemId) return undefined;

  const itemNumber = toText(findValue(entry, ['itemNumber', 'item_number', 'itemNo', 'item_no']));

  const priceValue = findValue(entry, [
    'sellingPrice',
    'selling_price',
    'currentPrice',
    'current_price',
    'finalPrice',
    'final_price',
    'salePrice',
    'sale_price',
    // Ambiguous last: on Lowe's this key names the container, and `toNumber`
    // unwraps one more level when it does.
    'price',
  ]);
  const price = toNumber(priceValue);

  const wasPriceCandidates = [
    'wasPrice',
    'was_price',
    'listPrice',
    'list_price',
    'originalPrice',
    'original_price',
    'regularPrice',
    'regular_price',
    'comparisonPrice',
    'comparison_price',
    'strikeThroughPrice',
    'strike_through_price',
    'mapPrice',
    'map_price',
  ].map((key) => toNumber(findValue(entry, [key])));
  const wasPrice = wasPriceCandidates.find(
    (candidate) => candidate !== undefined && (price === undefined || candidate > price)
  );

  const quantity = toNumber(
    findValue(entry, [
      'quantity',
      'stock',
      'stockQuantity',
      'stock_quantity',
      'availableQuantity',
      'available_quantity',
      'inventoryQuantity',
      'inventory_quantity',
      'qty',
    ])
  );

  const imageValue = findValue(entry, [
    'imageUrls',
    'image_urls',
    'images',
    'imageURLs',
    'productImages',
    'product_images',
    'primaryImageUrl',
    'primary_image_url',
    'additionalImageUrls',
    'additional_image_urls',
    'imageUrl',
    'image_url',
    'image',
    'thumbnail',
  ]);
  // Images arrive as bare strings, as `{ url }` / `{ imageUrl }` objects, or as
  // arrays of either — all three appear across Lowe's own surfaces.
  const imageUrls = (Array.isArray(imageValue) ? imageValue : [imageValue])
    .slice(0, 10)
    .map((entry) =>
      isObject(entry)
        ? toText(findValue(entry, ['url', 'imageUrl', 'image_url', 'src', 'href', 'path', 'name', 'value']))
        : toText(entry)
    )
    .map((raw) => (raw ? absoluteImageUrl(raw) : undefined))
    .filter((url): url is string => url !== undefined);

  const productUrl = toText(
    findValue(entry, ['pdpUrl', 'pdp_url', 'productUrl', 'product_url', 'productURL', 'url', 'link'])
  );

  const brand = toText(findValue(entry, ['brand', 'brandName', 'brand_name']));
  const modelNumber = toText(
    findValue(entry, [
      'modelNumber',
      'model_number',
      'modelId',
      'model',
      'manufacturerModelNumber',
      'manufacturer_model_number',
    ])
  );

  const gtin = toTextList(findValue(entry, ['gtin', 'gtins', 'upc', 'upcs', 'ean']), 5);

  const categoryValue = findValue(entry, [
    'categoryPath',
    'category_path',
    'classPath',
    'class_path',
    'category',
    'department',
    'categoryName',
    'category_name',
  ]);
  const categoryPath = (() => {
    if (Array.isArray(categoryValue)) {
      const parts = toTextList(categoryValue, 6);
      return parts.length > 0 ? parts : undefined;
    }
    const text = toText(categoryValue);
    if (!text) return undefined;
    const parts = text.split(/\s*(?:\/|>|\|)\s*/).filter(Boolean);
    return parts.length > 0 ? parts : undefined;
  })();

  const ratingValue = toNumber(
    findValue(entry, ['rating', 'averageRating', 'average_rating', 'customerRating', 'customer_rating', 'overallRating'])
  );
  const rating = ratingValue !== undefined && ratingValue >= 0 && ratingValue <= 5 ? ratingValue : undefined;

  const reviewCount = toNumber(
    findValue(entry, [
      'reviewCount',
      'review_count',
      'totalReviews',
      'total_reviews',
      'numberOfReviews',
      'numReviews',
      'reviewsCount',
    ])
  );

  const description = toText(descriptionValue);
  const availability = readAvailability(entry, quantity);

  return {
    omniItemId,
    itemNumber,
    title,
    description: description && description !== title ? description : undefined,
    brand,
    modelNumber,
    gtin: gtin.length > 0 ? gtin : undefined,
    imageUrls,
    productUrl,
    price,
    wasPrice,
    availability,
    quantity,
    categoryPath,
    rating,
    reviewCount,
    found: {
      price: price !== undefined,
      image: imageUrls.length > 0,
      url: productUrl !== undefined,
      brand: brand !== undefined,
      rating: rating !== undefined,
      reviews: reviewCount !== undefined,
      description: description !== undefined,
      availability: availability !== 'unknown',
      category: categoryPath !== undefined,
    },
  };
}

// ── Client ─────────────────────────────────────────────────────────────

export interface LowesSearchParams {
  /** Lowe's `searchTerms` — their only required search parameter. */
  searchTerms: string;
  /** Clamped to 1–60. */
  maxResults?: number;
  /** Store number for store-level pricing/inventory (4 digits). */
  storeNumber?: string;
  zipCode?: string;
  signal?: AbortSignal;
}

export class LowesAPI {
  /**
   * `GET /search/items`.
   *
   * Only the parameters Lowe's documents in its sample are sent. The sample also
   * carries a long tail of merchandising flags (`audienceList`, `promoGroups`,
   * `customerType`, `employee`, …) copied from their own storefront; guessing
   * at those is how a request gets rejected, so they are left to the defaults.
   */
  async searchItems(params: LowesSearchParams): Promise<LowesSearchPage> {
    const maxResults = Math.min(Math.max(params.maxResults ?? 24, 1), MAX_RESULTS);
    const storeNumber = params.storeNumber ?? process.env.LOWES_STORE_NUMBER?.trim();
    const zipCode = params.zipCode ?? process.env.LOWES_ZIP?.trim();

    const query = new URLSearchParams({
      site: 'LOWES',
      searchTerms: params.searchTerms,
      maxResults: String(maxResults),
      ...(storeNumber ? { storeNumber } : {}),
      ...(zipCode ? { zipCode } : {}),
    });

    const payload = await lowesFetch<unknown>('/search/items', {
      method: 'GET',
      query,
      signal: params.signal,
    });

    return readSearchPage(payload);
  }
}

/** Exported for tests: the payload reader is the part worth pinning. */
export function readSearchPage(payload: unknown): LowesSearchPage {
  const warnings: string[] = [];
  const entries = findItemArray(payload);

  if (!entries) {
    warnings.push(
      "Lowe's returned an unrecognised search envelope — the response shape changed, or the request was answered with something other than a product list."
    );
    return { items: [], warnings };
  }

  const items: LowesItem[] = [];
  let unreadable = 0;

  for (const entry of entries) {
    const item = readItem(entry);
    if (item) items.push(item);
    else unreadable += 1;
  }

  if (unreadable > 0) {
    warnings.push(
      unreadable === 1
        ? "1 Lowe's item carried no readable title or item id and was skipped."
        : `${unreadable} Lowe's items carried no readable title or item id and were skipped.`
    );
  }

  const totalCount = toNumber(findValue(payload, ['totalCount', 'totalResults', 'total', 'count', 'numFound']));

  return { items, totalCount, warnings };
}

/**
 * The product page a shopper should land on.
 *
 * Lowe's feed publishes `pdp_url`; when a search payload omits it, the
 * constructed path follows the live `/pd/{id}` pattern. That fallback is
 * **unverified** (www.lowes.com answers 403 to non-browser clients), which is
 * why it is only ever used when the payload has nothing better.
 */
export function lowesProductUrl(item: LowesItem): string {
  return item.productUrl ?? `https://www.lowes.com/pd/${item.omniItemId}`;
}

export const lowesAPI = new LowesAPI();
