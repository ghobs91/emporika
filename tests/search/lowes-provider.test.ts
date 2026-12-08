// ── Lowe's provider ────────────────────────────────────────────────────
//
// Lowe's is wired in ahead of partner approval, which makes two things the
// whole point of this file:
//
//  1. The *request* is the only part of this integration Lowe's actually
//     documents, so it is pinned exactly: path, `site=LOWES`, `searchTerms`,
//     and both auth headers. A missing `X-Partner-Id` is the "Valid API key
//     required" 401 the portal itself returns, and a wrong parameter name would
//     look like "Lowe's has nothing".
//
//  2. The *response* shape is not published anywhere, so the reader resolves
//     fields by alias. These tests feed it the shapes Lowe's actually uses in
//     its other public surfaces — the documented SFTP feed vocabulary
//     (`product_id`, `selling_price`, `primary_image_url`, `stock`) and an
//     Elasticsearch-style `hits[]._source` — and assert that money, images,
//     availability and the PDP link survive.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  LowesAPI,
  LowesApiError,
  isLowesAuthError,
  isLowesConfigured,
  isLowesThrottled,
  lowesProductUrl,
  readSearchPage,
} from '@/lib/lowes';
import { getAvailableProviders, getProvider } from '@/search/providers/adapter';
import { normalizeLowesProduct } from '@/types/unified';

// ── Fixtures ───────────────────────────────────────────────────────────

/** The feed-style shape Lowe's documents for its SFTP product file. */
const feedItem = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  product_id: '5013974981',
  item_number: '4984352',
  title: 'CRAFTSMAN 20-Volt Max Cordless Drill/Driver Kit',
  description: 'Includes two batteries and a charger.',
  brand: 'CRAFTSMAN',
  model_number: 'CMCD700C1',
  gtin: '00885911456789',
  origin_pdp_url: undefined,
  pdp_url: 'https://www.lowes.com/pd/CRAFTSMAN-20-Volt-Max/5013974981',
  primary_image_url: 'https://mobileimages.lowes.com/productimages/abc/123.jpg',
  selling_price: 89.98,
  stock: 4,
  category_path: 'Tools/Power Tools/Drills',
  rating: 4.6,
  review_count: 812,
  ...overrides,
});

interface FetchCall {
  url: URL;
  headers: Record<string, string>;
}

/** Stub fetch, recording every call so the query string and headers can be asserted. */
function stubFetch(handler: (call: FetchCall, index: number) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call = { url, headers };
    calls.push(call);
    return handler(call, calls.length - 1);
  });
  return calls;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const ENV_KEYS = [
  'LOWES_PARTNER_ID',
  'LOWES_ACCESS_TOKEN',
  'LOWES_API_BASE',
  'LOWES_STORE_NUMBER',
  'LOWES_ZIP',
] as const;

const configure = () => {
  process.env.LOWES_PARTNER_ID = 'partner-123';
  process.env.LOWES_ACCESS_TOKEN = 'token-abc';
};

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) delete process.env[key];
});

// ── Client: request shape ──────────────────────────────────────────────

describe('LowesAPI request shape', () => {
  it('refuses to issue an anonymous request when credentials are missing', async () => {
    const calls = stubFetch(() => json({ items: [] }));

    await expect(new LowesAPI().searchItems({ searchTerms: 'drill' })).rejects.toBeInstanceOf(
      LowesApiError
    );
    // The point: no request at all, rather than one Lowe's will reject.
    expect(calls).toHaveLength(0);
  });

  it('needs both halves of the partner handshake to count as configured', () => {
    expect(isLowesConfigured()).toBe(false);

    process.env.LOWES_PARTNER_ID = 'partner-123';
    expect(isLowesConfigured()).toBe(false);

    process.env.LOWES_ACCESS_TOKEN = 'token-abc';
    expect(isLowesConfigured()).toBe(true);
  });

  it('sends both auth headers and the documented search parameters', async () => {
    configure();
    const calls = stubFetch(() => json({ items: [feedItem()] }));

    await new LowesAPI().searchItems({ searchTerms: 'cordless drill', maxResults: 24 });

    expect(calls).toHaveLength(1);
    const [call] = calls;

    expect(call.url.origin + call.url.pathname).toBe(
      'https://apis-b2b.lowes.com/lowesx-marketplace-gateway/api/v1/search/items'
    );
    expect(call.url.searchParams.get('site')).toBe('LOWES');
    expect(call.url.searchParams.get('searchTerms')).toBe('cordless drill');
    expect(call.url.searchParams.get('maxResults')).toBe('24');

    // Lowe's rejects the request without the partner id, even with a valid token.
    expect(call.headers.Authorization).toBe('Bearer token-abc');
    expect(call.headers['X-Partner-Id']).toBe('partner-123');
  });

  it('clamps maxResults and forwards store context when it is configured', async () => {
    configure();
    process.env.LOWES_STORE_NUMBER = '0547';
    process.env.LOWES_ZIP = '28202';
    const calls = stubFetch(() => json({ items: [] }));

    await new LowesAPI().searchItems({ searchTerms: 'drill', maxResults: 5_000 });

    expect(calls[0].url.searchParams.get('maxResults')).toBe('60');
    expect(calls[0].url.searchParams.get('storeNumber')).toBe('0547');
    expect(calls[0].url.searchParams.get('zipCode')).toBe('28202');
  });

  it('honours LOWES_API_BASE so a staging host can be pointed at', async () => {
    configure();
    process.env.LOWES_API_BASE = 'https://staging.example.test/api/v1/';
    const calls = stubFetch(() => json({ items: [] }));

    await new LowesAPI().searchItems({ searchTerms: 'drill' });

    expect(calls[0].url.href).toBe('https://staging.example.test/api/v1/search/items?site=LOWES&searchTerms=drill&maxResults=24');
  });

  it("surfaces Lowe's own error message instead of a bare status code", async () => {
    configure();
    // The envelope the live gateway actually returns (observed 2026-12-08).
    stubFetch(() =>
      json({ error: 'invalid_token', error_description: 'JWT token invalid' }, 401)
    );

    await expect(new LowesAPI().searchItems({ searchTerms: 'drill' })).rejects.toThrow(
      /JWT token invalid/
    );
  });

  it('also reads the documented `{ code, message }` error shape', async () => {
    configure();
    stubFetch(() => json({ code: 'AUTHENTICATION_ERROR', message: 'Valid API key required' }, 401));

    const error = await new LowesAPI()
      .searchItems({ searchTerms: 'drill' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(LowesApiError);
    expect((error as LowesApiError).message).toContain('Valid API key required');
    expect((error as LowesApiError).code).toBe('AUTHENTICATION_ERROR');
  });

  it('classifies an auth failure as credentials, a 429 as throttling', async () => {
    configure();
    stubFetch(() => json({ code: 'AUTHENTICATION_ERROR', message: 'Valid API key required' }, 401));

    const authError = await new LowesAPI()
      .searchItems({ searchTerms: 'drill' })
      .catch((error: unknown) => error);
    expect(isLowesAuthError(authError)).toBe(true);
    expect(isLowesThrottled(authError)).toBe(false);

    stubFetch(() => json({ message: 'Too many requests' }, 429));
    const throttled = await new LowesAPI()
      .searchItems({ searchTerms: 'drill' })
      .catch((error: unknown) => error);
    expect(isLowesThrottled(throttled)).toBe(true);
    expect(isLowesAuthError(throttled)).toBe(false);
  });
});

// ── Reader: the undocumented response ──────────────────────────────────

describe("Lowe's payload reader", () => {
  it('reads the feed vocabulary: snake_case ids, a decimal-dollar price and a stock count', () => {
    const page = readSearchPage({ items: [feedItem()] });

    expect(page.warnings).toEqual([]);
    expect(page.items).toHaveLength(1);

    const [item] = page.items;
    expect(item.omniItemId).toBe('5013974981');
    expect(item.itemNumber).toBe('4984352');
    expect(item.title).toBe('CRAFTSMAN 20-Volt Max Cordless Drill/Driver Kit');
    expect(item.brand).toBe('CRAFTSMAN');
    expect(item.price).toBe(89.98);
    expect(item.availability).toBe('in_stock');
    expect(item.imageUrls).toEqual(['https://mobileimages.lowes.com/productimages/abc/123.jpg']);
    expect(item.productUrl).toBe('https://www.lowes.com/pd/CRAFTSMAN-20-Volt-Max/5013974981');
    expect(item.gtin).toEqual(['00885911456789']);
    expect(item.rating).toBe(4.6);
    expect(item.reviewCount).toBe(812);
    expect(item.categoryPath).toEqual(['Tools', 'Power Tools', 'Drills']);
    expect(item.found).toMatchObject({ price: true, image: true, url: true, availability: true });
  });

  it('unwraps an Elasticsearch-style envelope', () => {
    const page = readSearchPage({
      hits: { total: { value: 1 }, hits: [{ _source: feedItem() }] },
    });

    expect(page.items).toHaveLength(1);
    expect(page.items[0].omniItemId).toBe('5013974981');
  });

  it('finds the item list inside a nested envelope', () => {
    const page = readSearchPage({ data: { result: { items: [feedItem()] } } });

    expect(page.items).toHaveLength(1);
  });

  it('reads camelCase payloads with a nested money object', () => {
    const page = readSearchPage({
      items: [
        {
          omniItemId: '1000003956',
          productName: 'Kobalt 24-Volt Drill',
          price: { sellingPrice: 129.0, wasPrice: 159.0 },
          inventory: { quantity: 2, availabilityStatus: 'In Stock' },
          images: [{ url: '//mobileimages.lowes.com/productimages/x.jpg' }],
          brand: { name: 'Kobalt' },
        },
      ],
    });

    const [item] = page.items;
    expect(item.omniItemId).toBe('1000003956');
    expect(item.title).toBe('Kobalt 24-Volt Drill');
    expect(item.price).toBe(129);
    // A higher comparison price only counts as "was" when it is above the price.
    expect(item.wasPrice).toBe(159);
    expect(item.availability).toBe('in_stock');
    expect(item.imageUrls).toEqual(['https://mobileimages.lowes.com/productimages/x.jpg']);
    expect(item.brand).toBe('Kobalt');
  });

  it('does not treat a comparison price at or below the price as a markdown', () => {
    const page = readSearchPage({
      items: [feedItem({ selling_price: 100, was_price: 100 })],
    });

    expect(page.items[0].price).toBe(100);
    expect(page.items[0].wasPrice).toBeUndefined();
  });

  it('parses a formatted dollar string', () => {
    const page = readSearchPage({ items: [feedItem({ selling_price: '$1,249.00' })] });

    expect(page.items[0].price).toBe(1249);
  });

  it('reads a zero stock count as out of stock, but an absent one as unknown', () => {
    const soldOut = readSearchPage({ items: [feedItem({ stock: 0 })] });
    expect(soldOut.items[0].availability).toBe('out_of_stock');
    expect(soldOut.items[0].found.availability).toBe(true);

    const withoutStock = feedItem();
    delete withoutStock.stock;
    const unknown = readSearchPage({ items: [withoutStock] });
    expect(unknown.items[0].availability).toBe('unknown');
    expect(unknown.items[0].found.availability).toBe(false);
  });

  it('skips entries it cannot name and says how many', () => {
    const page = readSearchPage({ items: [feedItem(), { product_id: '999' }, 'nonsense'] });

    expect(page.items).toHaveLength(1);
    expect(page.warnings.join(' ')).toContain('2 Lowe');
  });

  it('calls out an envelope it does not recognise instead of reporting no results', () => {
    const page = readSearchPage({ unexpected: { shape: true } });

    expect(page.items).toEqual([]);
    expect(page.warnings[0]).toContain('unrecognised search envelope');
  });
});

// ── Normalization ──────────────────────────────────────────────────────

describe("Lowe's normalization", () => {
  it('normalizes into a unified product without inventing a sale', () => {
    const [item] = readSearchPage({
      items: [feedItem({ selling_price: 89.98, was_price: 109.98 })],
    }).items;

    const product = normalizeLowesProduct(item);

    expect(product.id).toBe('lowes-5013974981');
    expect(product.source).toBe('lowes');
    expect(product.name).toBe('CRAFTSMAN 20-Volt Max Cordless Drill/Driver Kit');
    expect(product.price).toBe(89.98);
    expect(product.originalPrice).toBe(109.98);
    // Lowe's documents no sale/clearance flag, so no markdown is declared.
    expect(product.sale).toBeUndefined();
    expect(product.brand).toBe('CRAFTSMAN');
    expect(product.category).toBe('Drills');
    expect(product.availableOnline).toBe(true);
    expect(product.productUrl).toBe('https://www.lowes.com/pd/CRAFTSMAN-20-Volt-Max/5013974981');
  });

  it('falls back to the canonical PDP path when the payload has no link', () => {
    const [item] = readSearchPage({ items: [feedItem({ pdp_url: undefined })] }).items;

    expect(lowesProductUrl(item)).toBe('https://www.lowes.com/pd/5013974981');
    expect(item.found.url).toBe(false);
  });

  it('leaves availability unknown rather than claiming a sold-out item', () => {
    const withoutStock = feedItem();
    delete withoutStock.stock;
    const [item] = readSearchPage({ items: [withoutStock] }).items;

    expect(normalizeLowesProduct(item).availableOnline).toBeUndefined();
  });
});

// ── Adapter ────────────────────────────────────────────────────────────

describe("Lowe's adapter", () => {
  it('reports missing credentials instead of pretending Lowe\'s has no matches', async () => {
    const result = await getProvider('lowes').search({
      requestId: 'r1',
      query: 'cordless drill',
      resultLimit: 10,
    });

    expect(result.products).toEqual([]);
    expect(result.unavailable?.kind).toBe('missing_credentials');
    expect(result.warnings[0]).toContain('not configured');
  });

  it('is only advertised as eligible when both credentials are set', () => {
    expect(getAvailableProviders()).not.toContain('lowes');

    process.env.LOWES_PARTNER_ID = 'partner-123';
    expect(getAvailableProviders()).not.toContain('lowes');

    process.env.LOWES_ACCESS_TOKEN = 'token-abc';
    expect(getAvailableProviders()).toContain('lowes');
  });

  it('maps items into candidates and reports every filter it could not send', async () => {
    configure();
    stubFetch(() => json({ items: [feedItem()] }));

    const result = await getProvider('lowes').search({
      requestId: 'r2',
      query: 'cordless drill',
      resultLimit: 10,
      minPrice: { amount: 20, currency: 'USD' },
      preferredBrands: ['CRAFTSMAN'],
      availabilityRequired: true,
    });

    expect(result.products).toHaveLength(1);
    const [candidate] = result.products;
    expect(candidate.providerId).toBe('lowes');
    expect(candidate.providerProductId).toBe('5013974981');
    expect(candidate.price).toEqual({ amount: 89.98, currency: 'USD' });
    expect(candidate.availability).toBe('in_stock');
    expect(candidate.canonicalProductHints?.gtin).toEqual(['00885911456789']);
    expect(candidate.canonicalProductHints?.mpn).toEqual(['CMCD700C1']);
    expect(candidate.rawFieldAvailability.price).toBe(true);

    // Nothing Lowe's was not asked is claimed as applied.
    expect(result.metadata.appliedFilters).toEqual(['keyword']);
    expect(result.metadata.unsupportedFilters).toEqual(
      expect.arrayContaining(['price', 'preferredBrands', 'availabilityRequired'])
    );
    expect(result.partial).toBe(false);
    expect(result.unavailable).toBeUndefined();
  });

  it('marks a partially-read page as partial', async () => {
    configure();
    stubFetch(() => json({ items: [feedItem(), { product_id: 'no-title' }] }));

    const result = await getProvider('lowes').search({
      requestId: 'r3',
      query: 'drill',
      resultLimit: 10,
    });

    expect(result.products).toHaveLength(1);
    expect(result.partial).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('reports a rejected token as a credentials problem, not a bot wall', async () => {
    configure();
    stubFetch(() => json({ code: 'AUTHENTICATION_ERROR', message: 'Valid API key required' }, 401));

    const result = await getProvider('lowes').search({
      requestId: 'r4',
      query: 'drill',
      resultLimit: 10,
    });

    expect(result.unavailable?.kind).toBe('missing_credentials');
    expect(result.unavailable?.detail).toContain('credentials');
  });

  it('separates rate limiting from a bot wall', async () => {
    configure();
    stubFetch(() => json({ message: 'Too many requests' }, 429));

    const result = await getProvider('lowes').search({
      requestId: 'r5',
      query: 'drill',
      resultLimit: 10,
    });

    expect(result.unavailable?.kind).toBe('network_error');
    expect(result.unavailable?.detail).toContain('rate-limited');
    expect(result.partial).toBe(true);
  });
});
