// ── Shopify adapter ────────────────────────────────────────────────────
//
// Shopify's Global Catalog answers `ships_to: US` with merchant listings that
// are quoted in the merchant's own currency: a 50-item page came back as 37 USD
// plus ZAR/INR/PHP/PKR/TZS/EUR. We have no FX table, so those amounts would be
// compared against dollars by the ranker and rendered by the UI with a "$"
// prefix (a R3,494.40 printer showing as $3,494.40). The adapter therefore keeps
// the currency the destination actually quotes in and reports the rest, rather
// than guessing a rate.
//
// These tests pin that contract so the page cannot silently start mixing
// currencies again.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  searchShopifyWithExternalMerchants: vi.fn(),
}));

vi.mock('@/lib/shopify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shopify')>();
  return { ...actual, searchShopifyWithExternalMerchants: mocks.searchShopifyWithExternalMerchants };
});

import { getProvider } from '@/search/providers/adapter';

interface ListingSpec {
  id: string;
  title: string;
  amount: number;
  currency: string;
}

const listing = ({ id, title, amount, currency }: ListingSpec) => ({
  id,
  title,
  variants: [
    {
      id: `${id}-v1`,
      title: 'Default',
      sku: `SKU-${id}`,
      url: `https://example.com/${id}`,
      price: { amount, currency },
      availability: { available: true },
      seller: { id: 'seller-1', name: 'Voltiva Store', domain: 'voltiva.example' },
    },
  ],
  price_range: { min: { amount, currency }, max: { amount, currency } },
  rating: { value: 4.5, count: 120 },
  media: [],
  categories: [{ value: 'Printers' }],
});

const search = async () => {
  const response = await getProvider('shopify').search({
    requestId: 'req-1',
    query: 'HP - Smart Tank 5001',
    destination: { country: 'US', postalCode: '10001' },
    resultLimit: 50,
  });
  return response;
};

describe('shopify adapter currency containment', () => {
  beforeEach(() => {
    mocks.searchShopifyWithExternalMerchants.mockReset();
  });

  it('keeps the currency the destination quotes in and reports the rest', async () => {
    mocks.searchShopifyWithExternalMerchants.mockResolvedValue({
      products: [
        listing({ id: 'p1', title: 'HP Smart Tank 5001', amount: 18_999, currency: 'USD' }),
        listing({ id: 'p2', title: 'HP Smart Tank 5101', amount: 16_999, currency: 'USD' }),
        listing({ id: 'p3', title: 'HP Smart Tank 500', amount: 349_440, currency: 'ZAR' }),
        listing({ id: 'p4', title: 'HP Smart Tank 580', amount: 15_900, currency: 'EUR' }),
      ],
    });

    const result = await search();

    expect(result.products.map(p => p.providerProductId)).toEqual(['p1', 'p2']);
    expect(result.products.every(p => p.price?.currency === 'USD')).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('2 offers skipped');
    expect(result.warnings[0]).toContain('EUR, ZAR');
  });

  it('leaves a single-currency page untouched and silent', async () => {
    mocks.searchShopifyWithExternalMerchants.mockResolvedValue({
      products: [
        listing({ id: 'p1', title: 'HP Smart Tank 5001', amount: 18_999, currency: 'USD' }),
        listing({ id: 'p2', title: 'HP Smart Tank 5101', amount: 16_999, currency: 'USD' }),
      ],
    });

    const result = await search();

    expect(result.products).toHaveLength(2);
    expect(result.warnings).toEqual([]);
  });

  it('follows the modal currency for a non-US destination', async () => {
    mocks.searchShopifyWithExternalMerchants.mockResolvedValue({
      products: [
        listing({ id: 'c1', title: 'HP Smart Tank 5001', amount: 26_000, currency: 'CAD' }),
        listing({ id: 'c2', title: 'HP Smart Tank 5101', amount: 23_000, currency: 'CAD' }),
        listing({ id: 'u1', title: 'HP Smart Tank 570', amount: 18_900, currency: 'USD' }),
      ],
    });

    const result = await getProvider('shopify').search({
      requestId: 'req-2',
      query: 'HP - Smart Tank 5001',
      destination: { country: 'CA', postalCode: 'M5V 2T6' },
      resultLimit: 50,
    });

    expect(result.products.map(p => p.providerProductId)).toEqual(['c1', 'c2']);
    expect(result.products.every(p => p.price?.currency === 'CAD')).toBe(true);
  });

  it('keeps a page whose listings all share one non-USD currency', async () => {
    mocks.searchShopifyWithExternalMerchants.mockResolvedValue({
      products: [listing({ id: 'z1', title: 'HP Smart Tank 500', amount: 349_440, currency: 'ZAR' })],
    });

    const result = await search();

    expect(result.products).toHaveLength(1);
    expect(result.warnings).toEqual([]);
  });
});

describe('shopify adapter variant variants', () => {
  beforeEach(() => {
    mocks.searchShopifyWithExternalMerchants.mockReset();
  });

  it('maps variant options, media, prices and availability', async () => {
    mocks.searchShopifyWithExternalMerchants.mockResolvedValue({
      products: [
        {
          id: 'gid://shopify/ProductVariant/1',
          title: 'Cotton Tee',
          variants: [
            {
              id: 'v1',
              title: 'Red / M',
              sku: 'TEE-R-M',
              url: 'https://shop.example/products/tee?variant=v1',
              price: { amount: 2500, currency: 'USD' },
              list_price: { amount: 3000, currency: 'USD' },
              availability: { available: true, running_low: true },
              options: [
                { name: 'Color', label: 'Red' },
                { name: 'Size', label: 'M' },
              ],
              media: [{ type: 'image', url: 'https://cdn.example/red.jpg' }],
              checkout_url: 'https://shop.example/cart/v1',
              seller: { id: 's1', name: 'Shop Example', domain: 'shop.example' },
            },
            {
              id: 'v2',
              title: 'Blue / S',
              sku: 'TEE-B-S',
              url: 'https://shop.example/products/tee?variant=v2',
              price: { amount: 2500, currency: 'USD' },
              availability: { available: false },
              options: [
                { name: 'Color', label: 'Blue' },
                { name: 'Size', label: 'S' },
              ],
            },
          ],
          price_range: {
            min: { amount: 2500, currency: 'USD' },
            max: { amount: 3000, currency: 'USD' },
          },
          media: [{ type: 'image', url: 'https://cdn.example/main.jpg' }],
          categories: [{ value: 'Shirts' }],
        },
      ],
    });

    const result = await search();
    expect(result.products).toHaveLength(1);
    const variants = result.products[0].variants;
    expect(variants).toHaveLength(2);
    expect(variants?.[0]).toMatchObject({
      providerVariantId: 'v1',
      sku: 'TEE-R-M',
      selectedOptions: [
        { name: 'Color', value: 'Red' },
        { name: 'Size', value: 'M' },
      ],
      price: { amount: 25, currency: 'USD' },
      listPrice: { amount: 30, currency: 'USD' },
      availability: 'limited',
      imageUrl: 'https://cdn.example/red.jpg',
      productUrl: 'https://shop.example/products/tee?variant=v1',
      checkoutUrl: 'https://shop.example/cart/v1',
    });
    expect(variants?.[1]).toMatchObject({
      providerVariantId: 'v2',
      availability: 'out_of_stock',
    });
  });
});

describe('shopify adapter shipping locality', () => {
  beforeEach(() => {
    mocks.searchShopifyWithExternalMerchants.mockReset();
  });

  const product = (url: string, description?: string) => ({
    ...listing({ id: url, title: 'Table lamp', amount: 4500, currency: 'USD' }),
    description: description ? { plain: description } : undefined,
    variants: [
      {
        ...listing({ id: url, title: 'Table lamp', amount: 4500, currency: 'USD' }).variants[0],
        url,
      },
    ],
  });

  it('drops storefronts whose host places them abroad for this destination', async () => {
    mocks.searchShopifyWithExternalMerchants.mockResolvedValue({
      products: [
        product('https://shop.example.co.in/products/lamp'),
        product('https://indonesian.alibaba.com/products/lamp'),
        product('https://shop.example/products/lamp'),
      ],
    });

    const result = await search();
    expect(result.products.map(p => p.productUrl)).toEqual([
      'https://shop.example/products/lamp',
    ]);
  });

  it('reads origin and delivery speed from the merchant storefront and copy', async () => {
    mocks.searchShopifyWithExternalMerchants.mockResolvedValue({
      products: [
        product(
          'https://shop.example.co.in/products/lamp',
          '<p>Free shipping. Ships in 4&ndash;7 business days.</p>'
        ),
      ],
    });

    const result = await getProvider('shopify').search({
      requestId: 'req-in',
      query: 'table lamp',
      destination: { country: 'IN' },
      resultLimit: 50,
    });
    expect(result.products[0].fulfillment).toMatchObject({
      originCountry: 'IN',
      shippingEstimate: 'Ships in 4–7 business days.',
      shippingMinDays: 4,
      shippingMaxDays: 7,
      shippingCost: { amount: 0, currency: 'USD' },
    });
  });

  it('does not call conditional free shipping free', async () => {
    mocks.searchShopifyWithExternalMerchants.mockResolvedValue({
      products: [product('https://shop.example/products/lamp', 'Free shipping on orders over $100.')],
    });

    const result = await search();
    expect(result.products[0].fulfillment?.shippingCost).toBeUndefined();
  });
});

// ── Store narrowing ────────────────────────────────────────────────────
//
// The Stores filter used to be a pure client-side narrow, which meant it could
// only show a store the catalog's popularity ranking happened to surface:
// "coffee table" returned 4 Wayfair rows, two of them beyond row 50, so
// clicking Wayfair showed 2 of 4 — and the count in the row (1) was not what
// the grid held either. The catalog has no `shops` filter that accepts the
// storefront names we hold (`shops: ['Wayfair']` answered 0 rows), but it does
// answer a scoped keyword question: "coffee table wayfair" returned 50 of 50.
// The adapter folds the selected store into the external source's query only,
// so the Shopify-native results are unaffected.
describe('shopify adapter merchant scope', () => {
  beforeEach(() => {
    mocks.searchShopifyWithExternalMerchants.mockReset();
    mocks.searchShopifyWithExternalMerchants.mockResolvedValue({ products: [] });
  });

  const scopedSearch = async (merchantScope?: string[]) =>
    getProvider('shopify').search({
      requestId: 'req-scope',
      query: 'coffee table',
      destination: { country: 'US' },
      resultLimit: 50,
      ...(merchantScope ? { merchantScope } : {}),
    });

  it('asks the store-scoped question for the external source only', async () => {
    const result = await scopedSearch(['Wayfair']);

    expect(mocks.searchShopifyWithExternalMerchants).toHaveBeenCalledTimes(1);
    const [params, options] = mocks.searchShopifyWithExternalMerchants.mock.calls[0];
    expect(params.query).toBe('coffee table');
    expect(options).toEqual({ externalQuery: 'coffee table Wayfair' });
    expect(result.metadata.appliedFilters).toContain('merchantScope');
  });

  it('leaves both queries untouched when no store is selected', async () => {
    const result = await scopedSearch();

    const [params, options] = mocks.searchShopifyWithExternalMerchants.mock.calls[0];
    expect(params.query).toBe('coffee table');
    expect(options).toEqual({ externalQuery: undefined });
    expect(result.metadata.appliedFilters).not.toContain('merchantScope');
  });

  it('ignores an empty scope list rather than scoping on nothing', async () => {
    await scopedSearch([]);

    const [params, options] = mocks.searchShopifyWithExternalMerchants.mock.calls[0];
    expect(params.query).toBe('coffee table');
    expect(options).toEqual({ externalQuery: undefined });
  });
});
