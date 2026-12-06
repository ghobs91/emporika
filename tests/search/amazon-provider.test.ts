// ── Amazon provider ────────────────────────────────────────────────────
//
// Two things are worth pinning here, and neither is the happy path:
//
//  1. The SigV4 signature. It is the only thing standing between a request and
//     a 403, it is invisible when it works, and a wrong canonical request is
//     indistinguishable from a wrong key from the outside. The golden vector
//     below was produced by Amazon's own `paapi5-nodejs-sdk` for the same
//     inputs, so a regression in our canonical request fails here instead of
//     failing in production as "AccessDenied".
//  2. Which offer is read. `Offers.Listings[0]` is not a contract, so taking
//     the head can price a card off a used copy while a cheaper new one sits
//     behind it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { AmazonApiError, isAmazonAuthError, isAmazonThrottled, signSigV4, toAmzDate } from '@/lib/amazon';
import { getAvailableProviders, getProvider } from '@/search/providers/adapter';
import { amazonBestListing, amazonListingCondition, normalizeAmazonProduct } from '@/types/unified';
import type { AmazonItem } from '@/types/amazon';

// ── Fixtures ───────────────────────────────────────────────────────────

const item = (overrides: Partial<AmazonItem> = {}): AmazonItem => ({
  ASIN: 'B0ABCDEFGH',
  DetailPageURL: 'https://www.amazon.com/dp/B0ABCDEFGH?tag=tag-20',
  Images: {
    Primary: {
      Large: { URL: 'https://m.media-amazon.com/images/I/large.jpg' },
      Medium: { URL: 'https://m.media-amazon.com/images/I/medium.jpg' },
    },
  },
  ItemInfo: {
    Title: { DisplayValue: 'Ceramic Mug, 12 oz' },
    ByLineInfo: { Brand: { DisplayValue: 'Mud & Fire' } },
    Features: { DisplayValues: ['Dishwasher safe', 'Microwave safe'] },
    ManufactureInfo: { ItemPartNumber: { DisplayValue: 'MF-12' } },
    ExternalIds: { UPCs: [{ DisplayValue: '012345678901' }] },
  },
  BrowseNodeInfo: {
    BrowseNodes: [
      {
        DisplayName: 'Mugs',
        Ancestor: { DisplayName: 'Dining & Entertaining', Ancestor: { DisplayName: 'Home & Kitchen' } },
      },
    ],
  },
  Offers: {
    Listings: [
      {
        Price: { Amount: 24.99, Currency: 'USD' },
        Condition: 'New',
        Availability: { Type: 'Now' },
        DeliveryInfo: { IsFreeShippingEligible: true },
        MerchantInfo: { Name: 'Amazon.com', Id: 'ATVPDKIKX0DER' },
        IsBuyBoxWinner: true,
      },
    ],
  },
  CustomerReviews: { Count: 1428, StarRating: { Value: 4.6 } },
  ...overrides,
});

interface FetchCall {
  url: URL;
  headers: Record<string, string>;
  body: string;
}

function stubFetch(handler: (call: FetchCall, index: number) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: new URL(String(input)),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : '',
    };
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
  'AMAZON_ACCESS_KEY',
  'AMAZON_SECRET_KEY',
  'AMAZON_PARTNER_TAG',
  'AMAZON_HOST',
  'AMAZON_REGION',
  'AMAZON_MARKETPLACE',
] as const;

const configure = () => {
  process.env.AMAZON_ACCESS_KEY = 'AKIDEXAMPLE';
  process.env.AMAZON_SECRET_KEY = 'secret123';
  process.env.AMAZON_PARTNER_TAG = 'tag-20';
};

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) delete process.env[key];
});

// ── SigV4 ──────────────────────────────────────────────────────────────

describe('sigv4', () => {
  // Produced by `paapi5-nodejs-sdk`'s createAuthorizationHeader() for exactly
  // these inputs, given the request body as an object (the SDK serializes it
  // internally, and hashes the serialized bytes — the same bytes we sign). If
  // this value changes, the canonical request changed.
  const GOLDEN_SIGNATURE =
    'cd0527f51336877ae920ff1a60a7720c0c0b343e4caa94979e10ce472dd0aa2f';

  const sign = (body: string, now = new Date('2026-12-03T05:54:22.123Z')) =>
    signSigV4({
      accessKey: 'AKIDEXAMPLE',
      secretKey: 'secret123',
      region: 'us-east-1',
      service: 'ProductAdvertisingAPI',
      host: 'webservices.amazon.com',
      method: 'POST',
      path: '/paapi5/searchitems',
      body,
      now,
      headers: {
        'content-encoding': 'amz-1.0',
        'content-type': 'application/json; charset=utf-8',
        'x-amz-target': 'com.amazon.paapi5.v1.ProductAdvertisingAPIv1.SearchItems',
      },
    });

  const goldenBody = JSON.stringify({
    Keywords: 'ceramic mug',
    PartnerTag: 'tag-20',
    PartnerType: 'Associates',
    Marketplace: 'www.amazon.com',
    ItemCount: 10,
    Resources: ['ItemInfo.Title'],
  });

  it('matches the signature Amazon\'s own SDK produces', () => {
    const signed = sign(goldenBody);
    expect(signed.authorization).toContain(`Signature=${GOLDEN_SIGNATURE}`);
    expect(signed.authorization).toContain(
      'Credential=AKIDEXAMPLE/20261203/us-east-1/ProductAdvertisingAPI/aws4_request'
    );
    expect(signed.authorization).toContain(
      'SignedHeaders=content-encoding;content-type;host;x-amz-date;x-amz-target'
    );
  });

  it('signs the body it is given, so any byte change invalidates the signature', () => {
    const a = sign(goldenBody);
    const b = sign(goldenBody.replace('ceramic mug', 'ceramic mug '));
    expect(a.authorization).not.toBe(b.authorization);
  });

  it('is deterministic for a fixed clock', () => {
    expect(sign(goldenBody).authorization).toBe(sign(goldenBody).authorization);
  });

  it('formats the AWS basic timestamp', () => {
    expect(toAmzDate(new Date('2026-12-03T05:54:22.123Z'))).toBe('20261203T055422Z');
  });
});

// ── Normalization ──────────────────────────────────────────────────────

describe('amazon normalization', () => {
  it('reads the Buy Box offer, not the first one in the array', () => {
    const withBuyBox = item({
      Offers: {
        Listings: [
          { Price: { Amount: 41.0, Currency: 'USD' }, Condition: 'Used' },
          { Price: { Amount: 24.99, Currency: 'USD' }, Condition: 'New', IsBuyBoxWinner: true },
        ],
      },
    });

    expect(amazonBestListing(withBuyBox)?.Price?.Amount).toBe(24.99);
    expect(normalizeAmazonProduct(withBuyBox).price).toBe(24.99);
  });

  it('falls back to the cheapest offer when Amazon names no winner', () => {
    const noBuyBox = item({
      Offers: {
        Listings: [
          { Price: { Amount: 41.0, Currency: 'USD' } },
          { Price: { Amount: 24.99, Currency: 'USD' } },
        ],
      },
    });

    expect(amazonBestListing(noBuyBox)?.Price?.Amount).toBe(24.99);
  });

  it('maps a full item into a unified product', () => {
    const product = normalizeAmazonProduct(item());

    expect(product.id).toBe('amazon-B0ABCDEFGH');
    expect(product.source).toBe('amazon');
    expect(product.name).toBe('Ceramic Mug, 12 oz');
    expect(product.price).toBe(24.99);
    expect(product.brand).toBe('Mud & Fire');
    expect(product.category).toBe('Mugs');
    expect(product.condition).toBe('new');
    expect(product.customerRating).toBe(4.6);
    expect(product.reviewCount).toBe(1428);
    expect(product.shortDescription).toBe('Dishwasher safe • Microwave safe');
    expect(product.freeShipping).toBe(true);
    expect(product.shippingCost).toBe(0);
    expect(product.availableOnline).toBe(true);
    expect(product.image).toBe('https://m.media-amazon.com/images/I/large.jpg');
    expect(product.productUrl).toContain('tag=tag-20');
  });

  it('treats SavingBasis as a merchant-declared markdown', () => {
    const discounted = item({
      Offers: {
        Listings: [
          {
            Price: { Amount: 19.99, Currency: 'USD' },
            SavingBasis: { Amount: 29.99, Currency: 'USD' },
            Condition: 'New',
            IsBuyBoxWinner: true,
          },
        ],
      },
    });

    const product = normalizeAmazonProduct(discounted);
    expect(product.originalPrice).toBe(29.99);
    expect(product.sale).toMatchObject({
      kind: 'compare-at',
      wasPrice: 29.99,
      declaredBy: 'amazon',
      evidence: 'merchant-compare-at',
    });
  });

  it('never invents a markdown when SavingBasis is not above the price', () => {
    const notDiscounted = item({
      Offers: {
        Listings: [
          {
            Price: { Amount: 24.99, Currency: 'USD' },
            SavingBasis: { Amount: 24.99, Currency: 'USD' },
            IsBuyBoxWinner: true,
          },
        ],
      },
    });

    const product = normalizeAmazonProduct(notDiscounted);
    expect(product.originalPrice).toBeUndefined();
    expect(product.sale).toBeUndefined();
  });

  it('maps PA-API conditions, collapsing Collectible into used', () => {
    expect(amazonListingCondition('New')).toBe('new');
    expect(amazonListingCondition('Used')).toBe('used');
    expect(amazonListingCondition('Collectible')).toBe('used');
    expect(amazonListingCondition('Refurbished')).toBe('refurbished');
    expect(amazonListingCondition(undefined)).toBeUndefined();
  });

  it('leaves availability unknown when Amazon does not say "Now"', () => {
    const unknown = item({
      Offers: { Listings: [{ Price: { Amount: 9.99, Currency: 'USD' }, Availability: {} }] },
    });
    expect(normalizeAmazonProduct(unknown).availableOnline).toBeUndefined();
  });

  it('survives an item with no offers at all', () => {
    const bare: AmazonItem = { ASIN: 'B0BARE0000' };
    const product = normalizeAmazonProduct(bare);

    expect(product.price).toBeUndefined();
    expect(product.condition).toBeUndefined();
    expect(product.productUrl).toBe('https://www.amazon.com/dp/B0BARE0000');
  });
});

// ── Adapter ────────────────────────────────────────────────────────────

describe('amazon adapter', () => {
  it('reports missing credentials instead of an empty catalog', async () => {
    const calls = stubFetch(() => json({}));

    const result = await getProvider('amazon').search({
      requestId: 'r1',
      query: 'ceramic mug',
      resultLimit: 10,
    });

    expect(result.products).toEqual([]);
    expect(result.unavailable?.kind).toBe('missing_credentials');
    expect(result.warnings[0]).toContain('not configured');
    expect(calls).toHaveLength(0);
  });

  it('is only advertised as eligible when credentials are configured', () => {
    expect(getAvailableProviders()).not.toContain('amazon');
    configure();
    expect(getAvailableProviders()).toContain('amazon');
  });

  it('signs a SearchItems request and maps the response', async () => {
    configure();
    const calls = stubFetch(() => json({ SearchResult: { TotalResultCount: 1, Items: [item()] } }));

    const result = await getProvider('amazon').search({
      requestId: 'r2',
      query: 'ceramic mug',
      minPrice: { amount: 10, currency: 'USD' },
      maxPrice: { amount: 50, currency: 'USD' },
      preferredBrands: ['Mud & Fire'],
      resultLimit: 25,
    });

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url.host).toBe('webservices.amazon.com');
    expect(call.url.pathname).toBe('/paapi5/searchitems');
    expect(call.headers['x-amz-target']).toBe(
      'com.amazon.paapi5.v1.ProductAdvertisingAPIv1.SearchItems'
    );
    expect(call.headers['content-encoding']).toBe('amz-1.0');
    expect(call.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);

    const body = JSON.parse(call.body);
    expect(body.PartnerTag).toBe('tag-20');
    expect(body.PartnerType).toBe('Associates');
    expect(body.Marketplace).toBe('www.amazon.com');
    // PA-API caps ItemCount at 10, so a 25-result request must still ask for 10.
    expect(body.ItemCount).toBe(10);
    expect(body.MinPrice).toEqual({ Amount: 10, Currency: 'USD' });
    expect(body.MaxPrice).toEqual({ Amount: 50, Currency: 'USD' });

    expect(result.products).toHaveLength(1);
    expect(result.products[0].providerProductId).toBe('B0ABCDEFGH');
    expect(result.products[0].price).toEqual({ amount: 24.99, currency: 'USD' });
    expect(result.products[0].listPrice).toBeUndefined();
    expect(result.products[0].fulfillment?.shippingCost).toEqual({ amount: 0, currency: 'USD' });
    expect(result.products[0].canonicalProductHints?.upc).toEqual(['012345678901']);
    expect(result.products[0].seller?.type).toBe('retailer');
    expect(result.metadata.appliedFilters).toContain('price');
    expect(result.metadata.unsupportedFilters).toContain('preferredBrands');
  });

  it('does not claim a price filter was applied when none was requested', async () => {
    configure();
    stubFetch(() => json({ SearchResult: { Items: [item()] } }));

    const result = await getProvider('amazon').search({
      requestId: 'r3',
      query: 'ceramic mug',
      resultLimit: 10,
    });

    expect(result.metadata.appliedFilters).toEqual(['keyword']);
  });

  it('treats a 401 as a credentials problem, not a bot wall', async () => {
    configure();
    stubFetch(() =>
      json({ Errors: [{ Code: 'InvalidSignature', Message: 'The request signature is invalid.' }] }, 401)
    );

    const result = await getProvider('amazon').search({
      requestId: 'r4',
      query: 'ceramic mug',
      resultLimit: 10,
    });

    expect(result.unavailable?.kind).toBe('missing_credentials');
    expect(result.unavailable?.detail).toContain('rejected');
  });

  it('reports throttling as retryable rather than as an empty catalog', async () => {
    configure();
    stubFetch(() =>
      json({ Errors: [{ Code: 'TooManyRequests', Message: 'The request was denied due to request throttling.' }] }, 429)
    );

    const result = await getProvider('amazon').search({
      requestId: 'r5',
      query: 'ceramic mug',
      resultLimit: 10,
    });

    expect(result.unavailable?.kind).toBe('network_error');
    expect(result.unavailable?.detail).toContain('rate-limited');
  });

  it('surfaces partial errors alongside results', async () => {
    configure();
    stubFetch(() =>
      json({
        SearchResult: { Items: [item()] },
        Errors: [{ Code: 'ItemNotAccessible', Message: 'One item is not accessible.' }],
      })
    );

    const result = await getProvider('amazon').search({
      requestId: 'r6',
      query: 'ceramic mug',
      resultLimit: 10,
    });

    expect(result.products).toHaveLength(1);
    expect(result.partial).toBe(true);
    expect(result.warnings[0]).toContain('ItemNotAccessible');
  });

  it('classifies errors by code, not by guessing from prose', () => {
    expect(isAmazonAuthError(new AmazonApiError('x', 401))).toBe(true);
    expect(isAmazonAuthError(new AmazonApiError('x', 200, 'AssociateNotEligible'))).toBe(true);
    expect(isAmazonAuthError(new AmazonApiError('boom', 500))).toBe(false);
    expect(isAmazonThrottled(new AmazonApiError('x', 200, 'TooManyRequests'))).toBe(true);
    expect(isAmazonThrottled(new AmazonApiError('The request was throttled', 503))).toBe(true);
    expect(isAmazonThrottled(new AmazonApiError('boom', 500))).toBe(false);
  });
});
