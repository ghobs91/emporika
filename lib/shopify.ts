import { UnifiedProduct, normalizeCondition, withProductAttributes } from '@/types/unified';
import {
  countryFromHost,
  extractShippingFromText,
  normalizeCountryCode,
} from '@/search/shipping';
import {
  isExternalShopifySellerId,
  isExternalShopifyVariantId,
  SHOPIFY_SOURCES_EXTERNAL_ONLY,
  SHOPIFY_SOURCES_MERCHANTS_ONLY,
} from '@/types/shopify';
import type {
  ShopifyProduct,
  ShopifyVariant,
  ShopifySearchParams,
  ShopifySearchResponse,
  ShopifyProductDetailsParams,
  ShopifyProductDetailResponse,
  ShopifyLookupParams,
  ShopifyLookupResponse,
  ShopifyCreateCartParams,
  ShopifyGetCartParams,
  ShopifyUpdateCartParams,
  ShopifyCancelCartParams,
  ShopifyCart,
  ShopifyAttribution,
  ShopifyCreateCheckoutParams,
  ShopifyGetCheckoutParams,
  ShopifyUpdateCheckoutParams,
  ShopifyCancelCheckoutParams,
  ShopifyCheckout,
  ShopifyCheckoutStatus,
  ShopifyCheckoutInput,
  ShopifyMessage,
} from '@/types/shopify';

// ── Configuration ─────────────────────────────────────────────────────

const SHOPIFY_MCP_ENDPOINT = 'https://catalog.shopify.com/api/ucp/mcp';
const TOKEN_ENDPOINT = 'https://api.shopify.com/auth/access_token';

/**
 * Cap on the external-brand slice fetched alongside a merchant page. The
 * Catalog API clamps a page at 50 anyway; external brands are a top-up, so a
 * caller asking for more does not pay for a deeper external walk.
 */
const EXTERNAL_PAGE_LIMIT = 50;
/**
 * How many external-brand pages one unscoped search walks.
 *
 * The Catalog orders external brands by its own popularity model, and reseller
 * feeds dominate the early pages. Measured 2026-12-21 for "calacatta marble
 * coffee table" (995 external matches, limit 50): Wayfair first appeared on
 * page 6, Crate & Barrel on page 5, and the early pages were mostly repeated
 * reseller offers. Eight pages give mainstream stores a chance to enter the
 * candidate set; pages are sequential, and a page that adds nothing ends the
 * walk early.
 */
const EXTERNAL_PAGES = 8;
/**
 * A store-scoped external query ("coffee table wayfair") already belongs to
 * one merchant, so three pages are enough to fill and filter its shelf.
 */
const EXTERNAL_SCOPED_PAGES = 3;
/**
 * Keep the unscoped external pool from being owned by a handful of reseller
 * feeds. Six offers per seller still lets a reseller compete on price while
 * making room for the mainstream stores further down the catalog ranking.
 */
const EXTERNAL_MAX_PER_SELLER = 6;
const SHOPIFY_CLIENT_ID = process.env.SHOPIFY_CLIENT_ID;
const SHOPIFY_CLIENT_SECRET = process.env.SHOPIFY_CLIENT_SECRET;
/**
 * Optional buyer-linked token (JWT) obtained via the UCP delegated identity
 * flow with Shop as the IdP. When present it is preferred over client
 * credentials: it makes Catalog search buyer-aware and lets Checkout MCP apply
 * automatic discounts. Server-side only — never expose it to the browser.
 */
const SHOPIFY_BUYER_TOKEN = process.env.SHOPIFY_BUYER_TOKEN;
// In development / when not explicitly configured, use Shopify's own test fixture.
// This always works and doesn't require a deployment.
// Set SHOPIFY_AGENT_PROFILE in .env.local to use the self-hosted profile in production.
const SHOPIFY_AGENT_PROFILE =
  process.env.SHOPIFY_AGENT_PROFILE ||
  'https://shopify.dev/ucp/agent-profiles/2026-08-25/valid-with-capabilities.json';

// ── Token cache ───────────────────────────────────────────────────────

let cachedToken: string | null = null;
let tokenExpiry: number | null = null;

/**
 * Get or refresh the bearer token for Shopify API.
 */
async function getBearerToken(): Promise<string | null> {
  // A buyer-linked token always wins: it is higher trust and buyer-aware.
  if (SHOPIFY_BUYER_TOKEN) return SHOPIFY_BUYER_TOKEN;

  // Return cached token if still valid (with 5 minute buffer)
  if (cachedToken && tokenExpiry && Date.now() < tokenExpiry - 5 * 60 * 1000) {
    return cachedToken;
  }

  // If no credentials are configured, skip token acquisition
  // (the agent profile alone may be sufficient for the MCP endpoint)
  if (!SHOPIFY_CLIENT_ID || !SHOPIFY_CLIENT_SECRET) {
    console.warn(
      'Shopify credentials not configured. Requests will use agent profile only.'
    );
    return null;
  }

  try {
    const response = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: SHOPIFY_CLIENT_ID,
        client_secret: SHOPIFY_CLIENT_SECRET,
        grant_type: 'client_credentials',
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('Shopify token request failed:', {
        status: response.status,
        statusText: response.statusText,
        body: errorText,
      });
      // Don't throw — fall back to agent-profile-only requests
      return null;
    }

    const data = await response.json();
    cachedToken = data.access_token;
    // Tokens typically last 24h; expire at 23h to be safe
    tokenExpiry = Date.now() + 23 * 60 * 60 * 1000;

    return cachedToken!;
  } catch (error) {
    console.error('Error getting Shopify bearer token:', error);
    return null;
  }
}

// ── JSON-RPC helper ───────────────────────────────────────────────────

interface JsonRpcResponse<T = unknown> {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

let jsonRpcId = 0;

type UcpAuth = 'none' | 'token' | 'buyer';

/**
 * Resolve an Authorization header for a UCP call:
 * - 'none'  → anonymous (Cart MCP accepts unauthenticated requests)
 * - 'token' → buyer-linked token if configured, else client-credentials token
 *             (elevated Catalog rate limits; buyer-aware when personalized)
 * - 'buyer' → only a buyer-linked token, else anonymous (Checkout auto-discount)
 */
async function resolveAuthorization(auth: UcpAuth): Promise<string | undefined> {
  if (auth === 'none') return undefined;
  if (auth === 'buyer') {
    return SHOPIFY_BUYER_TOKEN ? `Bearer ${SHOPIFY_BUYER_TOKEN}` : undefined;
  }
  const token = await getBearerToken();
  return token ? `Bearer ${token}` : undefined;
}

/**
 * Generic JSON-RPC call to any UCP endpoint.
 * Used by both the Global Catalog (catalog.shopify.com) and
 * merchant-specific endpoints ({shop}.myshopify.com).
 *
 * Rate-limit behavior (per Shopify Cart MCP docs): on HTTP 429, retries
 * after the `Retry-After` delay (capped at 10s) with a small jittered
 * backoff, up to 2 retries. Safe because every call carries an
 * `idempotency-key` in meta.
 */
async function ucpRpcCall<T>(
  endpoint: string,
  method: string,
  params: { name: string; arguments: Record<string, unknown> },
  auth: UcpAuth = 'none',
  retries = 2
): Promise<T | null> {
  const authorization = await resolveAuthorization(auth);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (authorization) {
    headers['Authorization'] = authorization;
  }

  const requestId = ++jsonRpcId;
  const body = {
    jsonrpc: '2.0',
    method,
    id: requestId,
    params,
  };

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (response.status === 429 && retries > 0) {
    const parsed = parseInt(response.headers.get('Retry-After') || '', 10);
    const retryAfter = Math.min(Number.isNaN(parsed) ? 1 : Math.max(parsed, 0), 10);
    const delayMs = retryAfter * 1000 + Math.floor(Math.random() * 250);
    console.warn(`Shopify UCP rate-limited (${endpoint}), retrying in ${delayMs}ms (${retries} left)`);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return ucpRpcCall<T>(endpoint, method, params, auth, retries - 1);
  }

  if (!response.ok) {
    const errorText = await response.text();
    console.error(`Shopify UCP HTTP ${response.status} (${endpoint}):`, errorText.slice(0, 500));
    const err: NodeJS.ErrnoException = new Error(
      `Shopify UCP returned ${response.status}: ${errorText.slice(0, 200)}`
    );
    err.code = `SHOPIFY_UCP_HTTP_${response.status}`;
    throw err;
  }

  const data: JsonRpcResponse = await response.json();

  if (data.error) {
    console.error(`Shopify RPC error:`, JSON.stringify(data.error));
    const err: NodeJS.ErrnoException = new Error(
      `Shopify RPC error ${data.error.code}: ${data.error.message}`
    );
    err.code = `SHOPIFY_RPC_${data.error.code}`;
    throw err;
  }

  return (data.result as T) ?? null;
}

// ── UCP request metadata ────────────────────────────────────────────────

// Emporika's default attribution so Shopify merchants can see agentic traffic
// (overridable per call). Flows from cart into checkout on conversion.
const DEFAULT_ATTRIBUTION: ShopifyAttribution = {
  utm_source: 'emporika',
  utm_medium: 'agentic_commerce',
};

function buildAttribution(attribution?: ShopifyAttribution): ShopifyAttribution {
  return { ...DEFAULT_ATTRIBUTION, ...(attribution ?? {}) };
}

/**
 * Build the `meta` object required on every UCP tools/call.
 * Includes the agent profile plus an `idempotency-key` so retries of the
 * same logical operation (notably create_cart) are safe. Callers may pass
 * their own key to correlate retries; otherwise one is generated.
 */
function buildMeta(idempotencyKey?: string): Record<string, unknown> {
  return {
    'ucp-agent': {
      profile: SHOPIFY_AGENT_PROFILE,
    },
    'idempotency-key':
      idempotencyKey ??
      (typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`),
  };
}

// ── Public API ────────────────────────────────────────────────────────

/**
 * Search for products across all Shopify merchants via the Global Catalog.
 */
export async function searchShopifyProducts(
  params: ShopifySearchParams
): Promise<ShopifySearchResponse | null> {
  const result = await ucpRpcCall<{
    structuredContent: ShopifySearchResponse;
  }>(SHOPIFY_MCP_ENDPOINT, 'tools/call', {
    name: 'search_catalog',
    arguments: {
      meta: buildMeta(),
      catalog: {
        query: params.query,
        context: params.context,
        filters: params.filters,
        pagination: params.pagination ?? { limit: 10 },
        view: params.view,
        catalog_id: params.catalog_id,
        // Omitted → Shopify merchant products only (the pre-beta behaviour).
        // `['shopify', 'external']` also searches brands that do not sell on
        // Shopify, in the same response.
        sources: params.sources,
      },
    },
  }, 'token');

  return result?.structuredContent ?? null;
}

/**
 * Interleave external offers across sellers and cap how many one seller can
 * contribute. Grouping happens in first-seen order; each round emits one offer
 * per seller, so a store that appears late on page 5 still gets its first
 * offer into the pool ahead of a reseller's second or third page of listings.
 */
function interleaveExternalBySeller(
  products: ShopifyProduct[],
  maxPerSeller: number
): ShopifyProduct[] {
  const bySeller = new Map<string, ShopifyProduct[]>();
  for (const product of products) {
    const seller = product.variants?.[0]?.seller;
    const key = seller?.id || seller?.name || product.id;
    let group = bySeller.get(key);
    if (!group) {
      group = [];
      bySeller.set(key, group);
    }
    group.push(product);
  }

  const interleaved: ShopifyProduct[] = [];
  for (let round = 0; round < maxPerSeller; round += 1) {
    let added = false;
    for (const group of bySeller.values()) {
      const product = group[round];
      if (!product) continue;
      interleaved.push(product);
      added = true;
    }
    if (!added) break;
  }
  return interleaved;
}

/**
 * Walk the external-brand source for up to `EXTERNAL_PAGES` pages.
 *
 * Cursors are sequential (page N's cursor comes from page N-1), so the pages
 * are fetched one after another. A page that fails past the first keeps the
 * products already collected and logs a warning: the external beta is a
 * top-up, and losing it must never cost the merchant results or the search.
 *
 * The returned `pagination` is the FIRST page's, so the caller sees the
 * source's own `total_count` and treats the walk depth as this function's
 * business rather than as a paging surface.
 */
async function searchExternalBrands(
  params: ShopifySearchParams,
  limit: number,
  /** Query to use for the external source only (a store-scoped question). */
  externalQuery?: string
): Promise<ShopifySearchResponse | null> {
  const products: ShopifyProduct[] = [];
  const seenIds = new Set<string>();
  let first: ShopifySearchResponse | null = null;
  let cursor: string | undefined;
  const pageLimit = externalQuery ? EXTERNAL_SCOPED_PAGES : EXTERNAL_PAGES;

  // The external catalogue is worldwide, so a US shopper's "ships_to: US"
  // still includes India- and Indonesia-based storefronts that will ship
  // internationally. Ask the catalogue for merchants shipping FROM the
  // destination country as well, which is the source-side half of locality
  // (the adapter/filter drops any merchant whose origin is still known to be
  // elsewhere). Merchants' own Shopify storefronts are unaffected.
  const destinationCountry = normalizeCountryCode(params.filters?.ships_to?.country);
  const originFilter = params.filters?.ships_from?.length
    ? params.filters.ships_from
    : destinationCountry
      ? [{ country: destinationCountry }]
      : undefined;

  for (let page = 0; page < pageLimit; page += 1) {
    let response: ShopifySearchResponse | null;
    try {
      response = await searchShopifyProducts({
        ...params,
        query: externalQuery ?? params.query,
        sources: SHOPIFY_SOURCES_EXTERNAL_ONLY,
        filters: originFilter
          ? { ...params.filters, ships_from: originFilter }
          : params.filters,
        pagination: { cursor, limit: Math.min(limit, EXTERNAL_PAGE_LIMIT) },
      });
    } catch (error) {
      if (page === 0) throw error;
      console.warn('Shopify external page failed; keeping the pages already fetched', {
        page: page + 1,
        error: error instanceof Error ? error.message : String(error),
      });
      break;
    }
    if (!response) break;
    first ??= response;

    let fresh = 0;
    for (const product of response.products ?? []) {
      if (seenIds.has(product.id)) continue;
      seenIds.add(product.id);
      products.push(product);
      fresh += 1;
    }

    // A page that added nothing (or that carries no cursor) ends the walk: the
    // next request would return the same rows and burn a round trip.
    const next = response.pagination;
    if (fresh === 0 || !next?.has_next_page || !next.cursor) break;
    cursor = next.cursor;
  }

  if (!first) return null;
  // A store-scoped query belongs to one seller on purpose: capping it would
  // shrink the store's shelf, so only the unscoped federated pool is shaped.
  return {
    ...first,
    products: externalQuery
      ? products
      : interleaveExternalBySeller(products, EXTERNAL_MAX_PER_SELLER),
  };
}

/**
 * Search the Global Catalog including brands that don't sell on Shopify.
 *
 * `sources: ['shopify', 'external']` accepts both sources in one call, but the
 * response orders Shopify merchants first: a single mixed page of N results
 * contains no external products at all for mainstream queries (measured
 * 2026-12-09 against the live endpoint, "running shoes", limit 50: page 1 had
 * 0/50 external, page 2 had 1-2/50, while an external-only page returned 38-41
 * of 41). Asking for both sources in one request would therefore buy nothing.
 *
 * So the two sources are fetched side by side — merchants at the caller's
 * limit, external brands walked for up to `EXTERNAL_PAGES` pages — and merged,
 * merchants first. The external offers are interleaved across sellers before
 * the merge so reseller-heavy early pages do not crowd mainstream stores out
 * of the candidate pool. The merged `pagination` describes the *merchant*
 * page, so cursor paging keeps working; the external brands are a bounded
 * top-up per query.
 */
export async function searchShopifyWithExternalMerchants(
  params: ShopifySearchParams,
  options: {
    /**
     * Query for the external source alone. A shopper who narrowed to one store
     * is answering "what does THIS store have", and the catalog only answers
     * that when the store is part of the question — its structured `shops`
     * filter rejects the storefront names we hold (measured 2026-12-13:
     * `shops: ['Wayfair']` returned 0 rows, `"coffee table wayfair"` returned
     * 50 of 50). The merchant source keeps the unscoped query, so the Shopify
     * results are unaffected.
     */
    externalQuery?: string;
  } = {}
): Promise<ShopifySearchResponse | null> {
  const limit = Math.min(Math.max(params.pagination?.limit ?? 10, 1), 50);
  const cursor = params.pagination?.cursor;

  const [merchants, external] = await Promise.allSettled([
    searchShopifyProducts({
      ...params,
      sources: SHOPIFY_SOURCES_MERCHANTS_ONLY,
      pagination: { cursor, limit },
    }),
    // The external slice is a top-up, not a paging surface: it starts at page
    // one every time, so a caller walking cursors keeps seeing the same
    // external products, which their own de-duplication folds away.
    searchExternalBrands(params, limit, options.externalQuery),
  ]);

  const merchantResponse =
    merchants.status === 'fulfilled' ? merchants.value : null;
  const externalResponse =
    external.status === 'fulfilled' ? external.value : null;

  // The beta can be unavailable (non-US shopper) or fail on its own — a failed
  // external call must never cost the merchant results, and vice versa.
  if (!merchantResponse) return externalResponse;
  if (!externalResponse) return merchantResponse;

  const seen = new Set(merchantResponse.products?.map((p) => p.id) ?? []);
  const externalProducts = (externalResponse.products ?? []).filter((p) => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });

  return {
    ucp: merchantResponse.ucp ?? externalResponse.ucp,
    products: [...(merchantResponse.products ?? []), ...externalProducts],
    pagination: {
      cursor: merchantResponse.pagination?.cursor ?? '',
      has_next_page: merchantResponse.pagination?.has_next_page ?? false,
      total_count:
        (merchantResponse.pagination?.total_count ?? 0) +
        (externalResponse.pagination?.total_count ?? 0),
    },
  };
}

/**
 * Look up products or variants by identifier from across all Shopify merchants.
 */
export async function lookupShopifyProducts(
  params: ShopifyLookupParams
): Promise<ShopifyLookupResponse | null> {
  const result = await ucpRpcCall<{
    structuredContent: ShopifyLookupResponse;
  }>(SHOPIFY_MCP_ENDPOINT, 'tools/call', {
    name: 'lookup_catalog',
    arguments: {
      meta: buildMeta(),
      catalog: {
        ids: params.ids,
        filters: params.filters,
        context: params.context,
        view: params.view,
      },
    },
  }, 'token');

  return result?.structuredContent ?? null;
}

/**
 * Get full details for a single product with optional variant selection.
 */
export async function getShopifyProductDetails(
  params: ShopifyProductDetailsParams
): Promise<ShopifyProductDetailResponse | null> {
  const result = await ucpRpcCall<{
    structuredContent: ShopifyProductDetailResponse;
  }>(SHOPIFY_MCP_ENDPOINT, 'tools/call', {
    name: 'get_product',
    arguments: {
      meta: buildMeta(),
      catalog: {
        id: params.id,
        selected: params.selected,
        preferences: params.preferences,
        filters: params.filters,
        context: params.context,
        view: params.view,
      },
    },
  }, 'token');

  return result?.structuredContent ?? null;
}

// ── Cart MCP ───────────────────────────────────────────────────────────

/**
 * Build the merchant UCP endpoint URL from a shop domain.
 * "lulu-and-georgia.myshopify.com" → "https://lulu-and-georgia.myshopify.com/api/ucp/mcp"
 */
function merchantEndpoint(shopDomain: string): string {
  const domain = shopDomain.replace(/^https?:\/\//, '').replace(/\/$/, '');
  return `https://${domain}/api/ucp/mcp`;
}

/**
 * Create a cart on a Shopify merchant's store via Cart MCP.
 *
 * The Cart MCP is unauthenticated — no bearer token is required.
 * Calls the merchant's UCP endpoint directly (not the Global Catalog).
 *
 * Returns the cart object with line items, estimated totals, and a
 * `continue_url` that hands the buyer off to the merchant's checkout.
 */
export async function createShopifyCart(
  params: ShopifyCreateCartParams
): Promise<ShopifyCart | null> {
  const endpoint = merchantEndpoint(params.shopDomain);

  // Build line items: use lineItems array if provided, else fall back to variantId
  const line_items = params.lineItems?.length
    ? params.lineItems.map((li) => ({
        quantity: li.quantity ?? 1,
        item: { id: li.variantId },
      }))
    : params.variantId
      ? [
          {
            quantity: params.quantity ?? 1,
            item: { id: params.variantId },
          },
        ]
      : [];

  if (line_items.length === 0) {
    throw new Error('createShopifyCart: must provide variantId or lineItems');
  }

  // Cart MCP returns the cart object directly in result.structuredContent
  const result = await ucpRpcCall<{
    structuredContent: ShopifyCart;
  }>(
    endpoint,
    'tools/call',
    {
      name: 'create_cart',
      arguments: {
        meta: buildMeta(params.idempotencyKey),
        cart: {
          line_items,
          context: params.context ?? { address_country: 'US' },
          attribution: buildAttribution(params.attribution),
          ...(params.buyer ? { buyer: params.buyer } : {}),
        },
      },
    },
    'none' // Cart MCP is unauthenticated
  );

  return result?.structuredContent ?? null;
}

/**
 * Retrieve the current state of a merchant cart via Cart MCP.
 * Read-only — safe to call after a create that returned recoverable errors
 * to pick up the merchant-validated totals before surfacing them.
 */
export async function getShopifyCart(
  params: ShopifyGetCartParams
): Promise<ShopifyCart | null> {
  const result = await ucpRpcCall<{
    structuredContent: ShopifyCart;
  }>(
    merchantEndpoint(params.shopDomain),
    'tools/call',
    {
      name: 'get_cart',
      arguments: {
        meta: buildMeta(params.idempotencyKey),
        id: params.cartId,
      },
    },
    'none' // Cart MCP is unauthenticated
  );

  return result?.structuredContent ?? null;
}

/**
 * Replace a merchant cart's contents via Cart MCP.
 *
 * PUT semantics: every call replaces the FULL cart state, so callers must
 * send the complete desired `lineItems` array — never a diff. Used for
 * quantity edits and recoverable-error retries (e.g. drop an unavailable
 * variant and resubmit the rest).
 */
export async function updateShopifyCart(
  params: ShopifyUpdateCartParams
): Promise<ShopifyCart | null> {
  if (!params.lineItems?.length) {
    throw new Error('updateShopifyCart: lineItems must be a non-empty array (PUT semantics)');
  }

  const result = await ucpRpcCall<{
    structuredContent: ShopifyCart;
  }>(
    merchantEndpoint(params.shopDomain),
    'tools/call',
    {
      name: 'update_cart',
      arguments: {
        meta: buildMeta(params.idempotencyKey),
        id: params.cartId,
        cart: {
          line_items: params.lineItems.map((li) => ({
            quantity: li.quantity ?? 1,
            item: { id: li.variantId },
          })),
          context: params.context ?? { address_country: 'US' },
          attribution: buildAttribution(params.attribution),
          ...(params.buyer ? { buyer: params.buyer } : {}),
        },
      },
    },
    'none' // Cart MCP is unauthenticated
  );

  return result?.structuredContent ?? null;
}

/**
 * Cancel a merchant cart via Cart MCP. Best-effort cleanup — callers
 * should still drop local references even if this throws.
 */
export async function cancelShopifyCart(
  params: ShopifyCancelCartParams
): Promise<ShopifyCart | null> {
  const result = await ucpRpcCall<{
    structuredContent: ShopifyCart;
  }>(
    merchantEndpoint(params.shopDomain),
    'tools/call',
    {
      name: 'cancel_cart',
      arguments: {
        meta: buildMeta(params.idempotencyKey),
        id: params.cartId,
      },
    },
    'none' // Cart MCP is unauthenticated
  );

  return result?.structuredContent ?? null;
}

// ── Checkout MCP ───────────────────────────────────────────────────────
//
// Checkout MCP implements `dev.ucp.shopping.checkout`. Emporika uses it for
// the build + handoff flow: convert a Cart MCP cart into a checkout session,
// optionally read/update it, and hand the buyer off via `continue_url`.
// `complete_checkout` (payment finalization) requires a token permitted to
// complete purchases and is intentionally not implemented here.

/** Checkout resources are returned directly in `structuredContent` (unlike carts, which are wrapped in `cart`). */
type CheckoutStructuredContent = ShopifyCheckout & { checkout?: ShopifyCheckout };

function extractCheckout(
  result: { structuredContent: CheckoutStructuredContent } | null
): ShopifyCheckout | null {
  const sc = result?.structuredContent;
  if (!sc) return null;
  return sc.checkout ?? sc;
}

function normalizeCheckoutInput(input: ShopifyCheckoutInput): Record<string, unknown> {
  return {
    ...(input.currency ? { currency: input.currency } : {}),
    ...(input.line_items
      ? {
          line_items: input.line_items.map((li) => ({
            quantity: li.quantity ?? 1,
            item: { id: li.variantId },
          })),
        }
      : {}),
    ...(input.buyer ? { buyer: input.buyer } : {}),
    ...(input.context ? { context: input.context } : {}),
    attribution: buildAttribution(input.attribution),
    ...(input.fulfillment ? { fulfillment: input.fulfillment } : {}),
  };
}

/**
 * Create a Checkout MCP session, optionally converting an existing Cart MCP
 * cart by passing its id inside the `checkout` object.
 *
 * Tool schema (verified against the live merchant endpoint): `checkout` is
 * required, `line_items` is required inside it (send `[]` when converting a
 * cart — the cart's lines are used), and `cart_id` must be nested in
 * `checkout`, not top-level. Sending a top-level `cart_id` fails with
 * "Missing required arguments: checkout".
 */
export async function createShopifyCheckout(
  params: ShopifyCreateCheckoutParams
): Promise<ShopifyCheckout | null> {
  if (!params.cartId && !params.checkout) {
    throw new Error('createShopifyCheckout: provide cartId or a checkout payload');
  }

  const checkout = params.checkout ? normalizeCheckoutInput(params.checkout) : {};
  if (params.cartId) {
    checkout.cart_id = params.cartId;
    checkout.line_items = checkout.line_items ?? [];
  }

  const result = await ucpRpcCall<{ structuredContent: CheckoutStructuredContent }>(
    merchantEndpoint(params.shopDomain),
    'tools/call',
    {
      name: 'create_checkout',
      arguments: { meta: buildMeta(params.idempotencyKey), checkout },
    },
    'buyer' // Attach a buyer-linked token for auto-discounts when configured; else anonymous
  );

  return extractCheckout(result);
}

/** Retrieve the current state of a Checkout MCP session. */
export async function getShopifyCheckout(
  params: ShopifyGetCheckoutParams
): Promise<ShopifyCheckout | null> {
  const result = await ucpRpcCall<{ structuredContent: CheckoutStructuredContent }>(
    merchantEndpoint(params.shopDomain),
    'tools/call',
    {
      name: 'get_checkout',
      arguments: {
        meta: buildMeta(params.idempotencyKey),
        id: params.checkoutId,
      },
    },
    'buyer'
  );

  return extractCheckout(result);
}

/**
 * Update a Checkout MCP session.
 *
 * PUT semantics: the payload replaces the FULL checkout state, so callers must
 * send the complete desired `checkout` object — never a diff.
 */
export async function updateShopifyCheckout(
  params: ShopifyUpdateCheckoutParams
): Promise<ShopifyCheckout | null> {
  const result = await ucpRpcCall<{ structuredContent: CheckoutStructuredContent }>(
    merchantEndpoint(params.shopDomain),
    'tools/call',
    {
      name: 'update_checkout',
      arguments: {
        meta: buildMeta(params.idempotencyKey),
        id: params.checkoutId,
        checkout: normalizeCheckoutInput(params.checkout),
      },
    },
    'buyer'
  );

  return extractCheckout(result);
}

/** Cancel a Checkout MCP session. Best-effort cleanup — canceled sessions can't be resumed. */
export async function cancelShopifyCheckout(
  params: ShopifyCancelCheckoutParams
): Promise<ShopifyCheckout | null> {
  const result = await ucpRpcCall<{ structuredContent: CheckoutStructuredContent }>(
    merchantEndpoint(params.shopDomain),
    'tools/call',
    {
      name: 'cancel_checkout',
      arguments: {
        meta: buildMeta(params.idempotencyKey),
        id: params.checkoutId,
      },
    },
    'buyer'
  );

  return extractCheckout(result);
}

export type ShopifyCheckoutAction =
  | 'completed'
  | 'canceled'
  | 'handoff'
  | 'retry_or_fallback';

export interface ShopifyCheckoutClassification {
  status: ShopifyCheckoutStatus;
  action: ShopifyCheckoutAction;
  errors: ShopifyMessage[];
  warnings: ShopifyMessage[];
  needsBuyer: boolean;
}

/**
 * Classify a checkout resource following the UCP checkout lifecycle. Because
 * Emporika uses the build + handoff flow, every non-terminal state
 * (`incomplete`, `requires_escalation`, `ready_for_complete`,
 * `complete_in_progress`) resolves to `handoff` when a `continue_url` exists.
 */
export function classifyShopifyCheckout(
  checkout: ShopifyCheckout
): ShopifyCheckoutClassification {
  const messages = checkout.messages ?? [];
  const errors = messages.filter((m) => m.type === 'error');
  const warnings = messages.filter((m) => m.type === 'warning');
  const needsBuyer = errors.some(
    (m) => m.severity === 'requires_buyer_input' || m.severity === 'requires_buyer_review'
  );

  let action: ShopifyCheckoutAction;
  if (checkout.status === 'completed') {
    action = 'completed';
  } else if (checkout.status === 'canceled') {
    action = 'canceled';
  } else if (checkout.continue_url) {
    action = 'handoff';
  } else {
    action = 'retry_or_fallback';
  }

  return { status: checkout.status, action, errors, warnings, needsBuyer };
}

// ── Conversion ────────────────────────────────────────────────────────

/**
 * Absolute markdown on a single variant, in minor units: its own list price
 * above its own price. Zero when the variant is not discounted.
 *
 * UCP exposes no "on sale" search filter, and product-level `list_price_range`
 * is not returned by the Global Catalog, so this per-variant comparison is the
 * only discount signal available to us.
 */
function variantSavingsMinorUnits(variant: ShopifyVariant): number {
  const price = variant.price?.amount;
  const listPrice = variant.list_price?.amount;
  if (price === undefined || listPrice === undefined) return 0;
  return listPrice > price ? listPrice - price : 0;
}

/**
 * Pick the variant the deals feeds should describe.
 *
 * Prefers the in-stock variant with the deepest genuine markdown, so the
 * displayed price and the strikethrough describe the same available offer and
 * an out-of-stock markdown can never surface as a deal. Falls back to the first
 * in-stock variant, then to the featured one.
 */
function pickDealVariant(
  variants: ShopifyVariant[]
): ShopifyVariant | undefined {
  const inStock = variants.filter((v) => v.availability?.available !== false);
  const pool = inStock.length > 0 ? inStock : variants;
  const discounted = pool.filter((v) => variantSavingsMinorUnits(v) > 0);

  if (discounted.length === 0) return pool[0];

  return discounted.reduce((best, candidate) =>
    variantSavingsMinorUnits(candidate) > variantSavingsMinorUnits(best)
      ? candidate
      : best
  );
}

export interface ConvertShopifyOptions {
  /**
   * Describe the in-stock variant with the deepest markdown instead of the
   * catalog's featured variant. Off by default so search and trending keep
   * showing the featured offer; the deals feed opts in so its price and
   * strikethrough always describe the discounted variant.
   */
  preferMarkdown?: boolean;
}

/**
 * Convert Shopify Global Catalog products to the unified format
 * used across the app.
 *
 * Discounts come from the per-variant `list_price` (the merchant's own "was"
 * price), never from the spread between `price_range.max` and
 * `price_range.min` — that spread only reflects different offers across
 * merchants, so presenting it as savings would fake a discount.
 */
export function convertShopifyToUnified(
  products: ShopifyProduct[],
  options: ConvertShopifyOptions = {}
): UnifiedProduct[] {
  return products.map((product) => {
    const variants = product.variants ?? [];

    // Deals describe a marked-down in-stock variant; everything else describes
    // the catalog's featured (first) variant, as before.
    const variant = options.preferMarkdown
      ? pickDealVariant(variants)
      : variants[0];

    const priceRaw =
      variant?.price?.amount ?? product.price_range?.min?.amount ?? 0;

    // Image: prefer first media image
    const imageUrl =
      product.media?.find((m) => m.type === 'image')?.url ?? '';

    // Product page URL (for "View on Shopify")
    const productUrl =
      variant?.url ?? product.url ?? '';

    // Direct checkout URL (for "Add to Cart") — adds variant directly to cart
    const checkoutUrl = variant?.checkout_url;

    // Original price, only when *this* variant is actually marked down.
    const listPriceAmount = variant?.list_price?.amount;
    const originalPrice =
      listPriceAmount !== undefined && listPriceAmount > priceRaw
        ? listPriceAmount / 100
        : undefined;

    // Availability: true if any variant is available
    const availableOnline = product.variants
      ? product.variants.some((v) => v.availability?.available !== false)
      : true;

    // Seller name (from the described variant)
    const sellerName = variant?.seller?.name;

    // Seller domain for Cart MCP calls (e.g. "lulu-and-georgia.myshopify.com")
    const sellerDomain = variant?.seller?.domain;

    // Variant GID for Cart MCP calls
    const variantId = variant?.id;

    /**
     * External brands are proxied from their own website: the catalog reports
     * `source: 'external'`, a `gid://catalog/ExternalMerchant/…` seller and a
     * `gid://catalog/ExternalVariant/…` variant. No Shopify checkout exists for
     * them, so the cart identity is dropped rather than handing the merchant
     * endpoint an id it cannot accept; `productUrl` already points at the
     * brand's own product page.
     */
    const isExternal =
      variant?.source === 'external' ||
      isExternalShopifyVariantId(variant?.id) ||
      isExternalShopifySellerId(variant?.seller?.id);

    // Leaf category from the taxonomy path, when present
    const category = product.categories?.length
      ? product.categories[product.categories.length - 1].value
      : undefined;

    // Merchant-stated shipping lives in the product prose and in the seller's
    // own host (`.co.in` is an India storefront). Keep both on the classic
    // result so the card and filter use the same evidence as the ranked path.
    const descriptionText =
      product.description?.plain ?? product.description?.html ?? undefined;
    const shippingText = extractShippingFromText(descriptionText);
    const originCountry = countryFromHost(productUrl || product.url);
    const shipping =
      shippingText || originCountry
        ? {
            ...(originCountry ? { originCountry } : {}),
            ...(shippingText
              ? {
                  freeShipping: shippingText.freeShipping || undefined,
                  label: shippingText.label,
                  speed: shippingText.label,
                  ...(shippingText.minDays !== undefined &&
                  shippingText.maxDays !== undefined
                    ? {
                        minDays: shippingText.minDays,
                        maxDays: shippingText.maxDays,
                        twoDay: shippingText.maxDays <= 2,
                        twoThreeDay: shippingText.maxDays <= 3,
                      }
                    : {}),
                }
              : {}),
          }
        : undefined;

    return withProductAttributes({
      id: `shopify-${extractUPID(product.id)}`,
      name: sellerName
        ? `${product.title} — ${sellerName}`
        : product.title,
      price: priceRaw / 100,
      originalPrice,
      // Shopify's `list_price` is the merchant's compare-at price, so a variant
      // marked down against it is a merchant-declared sale.
      sale: originalPrice !== undefined
        ? {
            kind: 'compare-at',
            label: 'Sale',
            wasPrice: originalPrice,
            declaredBy: 'shopify',
            evidence: 'merchant-compare-at',
          }
        : undefined,
      image: imageUrl,
      productUrl,
      checkoutUrl: isExternal ? undefined : checkoutUrl,
      sellerDomain,
      sellerName,
      variantId: isExternal ? undefined : variantId,
      shopifySource: isExternal ? 'external' : 'shopify',
      source: 'shopify' as const,
      category,
      condition: normalizeCondition(variant?.condition?.[0]) ?? 'new',
      availableOnline,
      shortDescription: descriptionText,
      shipping,
      freeShipping: shippingText?.freeShipping || undefined,
      shippingCost: shippingText?.freeShipping ? 0 : undefined,
      customerRating: product.rating?.value,
      reviewCount: product.rating?.count,
    });
  });
}

/**
 * Extract the UPID portion from a Shopify GID.
 * "gid://shopify/p/abc123" → "abc123"
 */
export function extractUPID(shopifyId: string): string {
  const match = shopifyId.match(/\/p\/([^?]+)/);
  return match ? match[1] : shopifyId;
}
