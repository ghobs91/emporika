// ── Etsy provider ──────────────────────────────────────────────────────
//
// Etsy is the only retailer whose catalog can be reached with a single request
// header and no edge bot manager, so the value of these tests is mostly about
// the *shape* of what we send: a wrong parameter name or a guessed money field
// would silently produce an empty page (or an infinity-dollar price) instead of
// an error.
//
// The two-call contract is pinned here as well: `findAllListingsActive` has no
// `includes` parameter, so images only exist if the batch hydration call
// happens — and that call failing must not throw away the search results.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EtsyAPI, EtsyApiError, isEtsyAuthError } from '@/lib/etsy';
import { getProvider, getAvailableProviders } from '@/search/providers/adapter';
import { normalizeEtsyProduct, etsyListingCondition } from '@/types/unified';
import type { EtsyShopListingWithAssociations } from '@/types/etsy';

// ── Fixtures ───────────────────────────────────────────────────────────

const listing = (
  overrides: Partial<EtsyShopListingWithAssociations> = {}
): EtsyShopListingWithAssociations => ({
  listing_id: 1234567890,
  title: 'Hand-thrown ceramic mug',
  description: '<p>Stoneware mug, <b>dishwasher safe</b></p>',
  state: 'active',
  quantity: 3,
  url: 'https://www.etsy.com/listing/1234567890/hand-thrown-ceramic-mug',
  // Etsy money is amount/divisor: 4500 / 100 = $45.00
  price: { amount: 4500, divisor: 100, currency_code: 'USD' },
  taxonomy_id: 1234,
  tags: ['ceramic', 'mug'],
  ...overrides,
});

interface FetchCall {
  url: URL;
  headers: Record<string, string>;
}

/** Stub fetch, recording every call so the query string can be asserted. */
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

const ENV_KEYS = ['ETSY_API_KEY', 'ETSY_KEYSTRING', 'ETSY_SHARED_SECRET'] as const;

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) delete process.env[key];
});

// ── Client: request shape ──────────────────────────────────────────────

describe('EtsyAPI request shape', () => {
  it('refuses to call Etsy without a key instead of issuing an anonymous request', async () => {
    const calls = stubFetch(() => json({ error: 'should not be called' }, 500));

    await expect(new EtsyAPI().searchListings({ keywords: 'mug' })).rejects.toBeInstanceOf(
      EtsyApiError
    );
    expect(calls).toHaveLength(0);
  });

  it('sends the documented parameters and a single x-api-key header', async () => {
    process.env.ETSY_API_KEY = 'keystring:sharedsecret';
    const calls = stubFetch(() => json({ count: 0, results: [] }));

    await new EtsyAPI().searchListings({
      keywords: 'ceramic mug',
      limit: 24,
      minPrice: 10,
      maxPrice: 50,
    });

    const { url, headers } = calls[0];
    expect(url.origin + url.pathname).toBe('https://openapi.etsy.com/v3/application/listings/active');
    expect(headers['x-api-key']).toBe('keystring:sharedsecret');
    expect(url.searchParams.get('keywords')).toBe('ceramic mug');
    expect(url.searchParams.get('limit')).toBe('24');
    expect(url.searchParams.get('min_price')).toBe('10');
    expect(url.searchParams.get('max_price')).toBe('50');
    // One currency, so cross-provider price ranking stays meaningful.
    expect(url.searchParams.get('currency')).toBe('USD');
    expect(url.searchParams.get('buyer_country')).toBe('US');
    // Relevance order; Etsy documents score as always-descending.
    expect(url.searchParams.get('sort_on')).toBe('score');
  });

  it('clamps limit to the documented maximum of 100', async () => {
    process.env.ETSY_API_KEY = 'ks:ss';
    const calls = stubFetch(() => json({ count: 0, results: [] }));

    await new EtsyAPI().searchListings({ keywords: 'mug', limit: 500 });
    expect(calls[0].url.searchParams.get('limit')).toBe('100');
  });

  it('accepts the key split across ETSY_KEYSTRING and ETSY_SHARED_SECRET', async () => {
    process.env.ETSY_KEYSTRING = 'ks';
    process.env.ETSY_SHARED_SECRET = 'ss';
    const calls = stubFetch(() => json({ count: 0, results: [] }));

    await new EtsyAPI().searchListings({ keywords: 'mug' });
    expect(calls[0].headers['x-api-key']).toBe('ks:ss');
  });

  it("surfaces Etsy's own error text instead of a bare status code", async () => {
    process.env.ETSY_API_KEY = 'bad:key';
    stubFetch(() => json({ error: "Invalid API key: should be in the format 'keystring:shared_secret'." }, 403));

    const error = await new EtsyAPI().searchListings({ keywords: 'mug' }).catch((e) => e);
    expect(error).toBeInstanceOf(EtsyApiError);
    expect(error.status).toBe(403);
    expect(error.message).toContain('Invalid API key');
    // A rejected key is a configuration problem, not an edge bot wall.
    expect(isEtsyAuthError(error)).toBe(true);
  });
});

// ── Client: search + hydration ─────────────────────────────────────────

describe('EtsyAPI two-call search', () => {
  it('hydrates images and shop through one batch call', async () => {
    process.env.ETSY_API_KEY = 'ks:ss';
    const calls = stubFetch((call) => {
      if (call.url.pathname.endsWith('/listings/active')) {
        return json({ count: 2, results: [listing({ listing_id: 1 }), listing({ listing_id: 2 })] });
      }
      return json({
        count: 2,
        results: [
          {
            ...listing({ listing_id: 1 }),
            images: [{ listing_id: 1, listing_image_id: 9, rank: 1, url_570xN: 'https://img/1.jpg' }],
            shop: { shop_id: 77, shop_name: 'Mud & Fire' },
          },
          { ...listing({ listing_id: 2 }), images: [], shop: null },
        ],
      });
    });

    const result = await new EtsyAPI().search({ keywords: 'mug', limit: 2 });

    expect(calls).toHaveLength(2);
    const batch = calls[1];
    expect(batch.url.pathname).toBe('/v3/application/listings/batch');
    expect(batch.url.searchParams.get('listing_ids')).toBe('1,2');
    expect(batch.url.searchParams.get('includes')).toBe('Images,Shop');

    expect(result.listings[0].images?.[0].url_570xN).toBe('https://img/1.jpg');
    expect(result.listings[0].shop?.shop_name).toBe('Mud & Fire');
    expect(result.totalCount).toBe(2);
    expect(result.hydrationError).toBeUndefined();
  });

  it('keeps the results when hydration fails, flagging it as partial', async () => {
    process.env.ETSY_API_KEY = 'ks:ss';
    stubFetch((call) =>
      call.url.pathname.endsWith('/listings/active')
        ? json({ count: 1, results: [listing()] })
        : json({ error: 'boom' }, 500)
    );

    const result = await new EtsyAPI().search({ keywords: 'mug' });

    expect(result.listings).toHaveLength(1);
    expect(result.listings[0].listing_id).toBe(1234567890);
    expect(result.hydrationError).toContain('Etsy API error');
  });

  it('makes no batch call when the search came back empty', async () => {
    process.env.ETSY_API_KEY = 'ks:ss';
    const calls = stubFetch(() => json({ count: 0, results: [] }));

    const result = await new EtsyAPI().search({ keywords: 'nothing at all' });
    expect(result.listings).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

// ── Normalization ──────────────────────────────────────────────────────

describe('normalizeEtsyProduct', () => {
  it('divides Etsy money by its divisor', () => {
    const product = normalizeEtsyProduct(listing());
    expect(product.price).toBe(45);
    expect(product.source).toBe('etsy');
    expect(product.id).toBe('etsy-1234567890');
  });

  it('never invents a price from a malformed money object', () => {
    for (const price of [
      undefined,
      { amount: 4500, divisor: 0, currency_code: 'USD' },
      { amount: Number.NaN, divisor: 100, currency_code: 'USD' },
    ]) {
      expect(normalizeEtsyProduct(listing({ price })).price).toBeUndefined();
    }
  });

  it('picks the lowest-ranked image and exposes stripped description text', () => {
    const product = normalizeEtsyProduct(
      listing({
        description: '<p>Stoneware&nbsp;mug, <b>dishwasher safe</b></p>',
        images: [
          { listing_id: 1, listing_image_id: 2, rank: 2, url_570xN: 'https://img/second.jpg' },
          { listing_id: 1, listing_image_id: 1, rank: 1, url_570xN: 'https://img/first.jpg' },
        ],
      })
    );

    expect(product.image).toBe('https://img/first.jpg');
    expect(product.shortDescription).toBe('Stoneware mug, dishwasher safe');
  });

  it('leaves an image-less listing image-less rather than fabricating one', () => {
    expect(normalizeEtsyProduct(listing({ images: [] })).image).toBe('');
  });

  it('derives availability from quantity instead of assuming in-stock', () => {
    expect(normalizeEtsyProduct(listing({ quantity: 2 })).availableOnline).toBe(true);
    expect(normalizeEtsyProduct(listing({ quantity: undefined })).availableOnline).toBe(true);
    expect(normalizeEtsyProduct(listing({ quantity: 0 })).availableOnline).toBe(false);
  });

  it('treats Etsy vintage eras as used and everything else as new', () => {
    expect(etsyListingCondition({ when_made: '1990s' })).toBe('used');
    expect(etsyListingCondition({ when_made: '1950s' })).toBe('used');
    expect(etsyListingCondition({ when_made: 'before_2007' })).toBe('used');
    expect(etsyListingCondition({ when_made: 'made_to_order' })).toBe('new');
    expect(etsyListingCondition({ when_made: '2020_2026' })).toBe('new');
    expect(etsyListingCondition({})).toBe('new');
  });
});

// ── Adapter ────────────────────────────────────────────────────────────

describe('Etsy adapter', () => {
  it('reports missing credentials instead of pretending Etsy has no matches', async () => {
    const result = await getProvider('etsy').search({
      requestId: 'r1',
      query: 'ceramic mug',
      resultLimit: 10,
    });

    expect(result.products).toEqual([]);
    expect(result.unavailable?.kind).toBe('missing_credentials');
    expect(result.warnings[0]).toContain('not configured');
  });

  it('is never advertised as eligible, even when a key is configured', () => {
    expect(getAvailableProviders()).not.toContain('etsy');
    process.env.ETSY_API_KEY = 'ks:ss';
    expect(getAvailableProviders()).not.toContain('etsy');
  });

  it('maps listings into candidates and marks price filters as applied', async () => {
    process.env.ETSY_API_KEY = 'ks:ss';
    stubFetch((call) =>
      call.url.pathname.endsWith('/listings/active')
        ? json({ count: 1, results: [listing({ when_made: '1990s' })] })
        : json({
            count: 1,
            results: [
              {
                ...listing({ when_made: '1990s' }),
                images: [
                  { listing_id: 1, listing_image_id: 1, rank: 1, url_570xN: 'https://img/1.jpg' },
                ],
                shop: { shop_id: 5, shop_name: 'Mud & Fire' },
              },
            ],
          })
    );

    const result = await getProvider('etsy').search({
      requestId: 'r2',
      query: 'ceramic mug',
      minPrice: { amount: 10, currency: 'USD' },
      maxPrice: { amount: 50, currency: 'USD' },
      preferredBrands: ['Mud & Fire'],
      resultLimit: 10,
    });

    expect(result.products).toHaveLength(1);
    const product = result.products[0];
    expect(product.providerId).toBe('etsy');
    expect(product.providerProductId).toBe('1234567890');
    expect(product.price).toEqual({ amount: 45, currency: 'USD' });
    expect(product.condition).toBe('used');
    expect(product.imageUrls).toEqual(['https://img/1.jpg']);
    expect(product.seller?.name).toBe('Mud & Fire');
    // Etsy publishes no brand and we must not infer one from the shop name.
    expect(product.brand).toBeUndefined();
    expect(product.rawFieldAvailability.brand).toBe(false);

    // Price was enforced by Etsy itself, not post-filtered.
    expect(result.metadata.appliedFilters).toContain('price');
    expect(result.metadata.unsupportedFilters).toContain('preferredBrands');
  });

  it('does not claim price was applied when no price bound was requested', async () => {
    process.env.ETSY_API_KEY = 'ks:ss';
    stubFetch((call) =>
      call.url.pathname.endsWith('/listings/active')
        ? json({ count: 0, results: [] })
        : json({ count: 0, results: [] })
    );

    const result = await getProvider('etsy').search({
      requestId: 'r3',
      query: 'ceramic mug',
      resultLimit: 10,
    });

    expect(result.metadata.appliedFilters).toEqual(['keyword']);
  });

  it('reports a bad key as missing credentials, not as an edge block', async () => {
    process.env.ETSY_API_KEY = 'bad:key';
    stubFetch(() => json({ error: 'Invalid API key' }, 403));

    const result = await getProvider('etsy').search({
      requestId: 'r4',
      query: 'ceramic mug',
      resultLimit: 10,
    });

    expect(result.unavailable?.kind).toBe('missing_credentials');
  });
});
