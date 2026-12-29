// ── Catalog API `sources`: brands that don't sell on Shopify ─────────────
//
// The beta Catalog API accepts `sources` inside the `search_catalog` catalog
// object. External brands come back in the same response, with
// `eligible.native_checkout: false`, a `gid://catalog/ExternalVariant/…`
// variant and a `gid://catalog/ExternalMerchant/…` seller — so they must never
// be handed to the Shopify Cart MCP, and their product URL is the brand's own
// page. Fixtures below mirror a real response captured 2026-12-09.

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  searchShopifyProducts,
  searchShopifyWithExternalMerchants,
  convertShopifyToUnified,
} from '@/lib/shopify';
import { rankedProductToUnified } from '@/lib/ranked-products';
import {
  isExternalShopifySellerId,
  isExternalShopifyVariantId,
  SHOPIFY_SOURCES_MERCHANTS_ONLY,
  SHOPIFY_SOURCES_WITH_EXTERNAL,
} from '@/types/shopify';
import type { ShopifyProduct } from '@/types/shopify';
import type { RankedProduct } from '@/search/types';

function jsonRpcResponse(structuredContent: unknown) {
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent } }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

function catalogOf(fetchMock: ReturnType<typeof vi.fn>) {
  const call = fetchMock.mock.calls.find(([url]) =>
    String(url).includes('catalog.shopify.com')
  );
  expect(call).toBeDefined();
  const [, init] = call as unknown as [string, { body: string }];
  return JSON.parse(init.body).params.arguments.catalog;
}

const externalProduct: ShopifyProduct = {
  id: 'gid://shopify/p/7JCbTws6r0SLHXE3UsOHfw',
  title: 'Adizero Evo SL Running Shoe',
  description: { plain: 'A road racing shoe.' },
  url: 'https://www.backcountry.com/adidas-adizero-evo-sl-running-shoe-mens',
  price_range: { min: { amount: 18000, currency: 'USD' }, max: { amount: 18000, currency: 'USD' } },
  media: [{ type: 'image', url: 'https://cdn.shopify.com/backcountry.jpg' }],
  variants: [
    {
      id: 'gid://catalog/ExternalVariant/01df5e1e0977d796bb010f039f1fded2',
      title: 'Default Title',
      url: 'https://www.backcountry.com/adidas-adizero-evo-sl-running-shoe-mens',
      price: { amount: 18000, currency: 'USD' },
      condition: ['new'],
      eligible: { native_checkout: false },
      availability: { available: true, status: 'in_stock' },
      options: [],
      source: 'external',
      seller: {
        id: 'gid://catalog/ExternalMerchant/ed031456828692b90e594d29163a63ec',
        name: 'Backcountry',
        domain: 'www.backcountry.com',
        url: 'https://backcountry.com',
      },
    },
  ],
};

const shopifyProduct: ShopifyProduct = {
  id: 'gid://shopify/p/ABC123',
  title: 'Trail Runner',
  description: { plain: 'A trail shoe.' },
  price_range: { min: { amount: 9000, currency: 'USD' }, max: { amount: 9000, currency: 'USD' } },
  media: [{ type: 'image', url: 'https://cdn.shopify.com/trail.jpg' }],
  variants: [
    {
      id: 'gid://shopify/ProductVariant/42',
      title: 'Default Title',
      url: 'https://shop.example.com/products/trail-runner',
      price: { amount: 9000, currency: 'USD' },
      checkout_url: 'https://shop.example.com/cart/42:1',
      condition: ['new'],
      eligible: { native_checkout: false },
      availability: { available: true, status: 'in_stock' },
      options: [],
      source: 'shopify',
      seller: { id: 'gid://shopify/Shop/9', name: 'Example Shop', domain: 'shop.example.com' },
    },
  ],
};

describe('search_catalog sources parameter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends sources inside the catalog object', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonRpcResponse({ ucp: { version: '2026-08-25' }, products: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await searchShopifyProducts({
      query: 'running shoes',
      sources: SHOPIFY_SOURCES_WITH_EXTERNAL,
    });

    expect(catalogOf(fetchMock).sources).toEqual(['shopify', 'external']);
  });

  it('omits sources when the caller did not ask for any, keeping the old behaviour', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonRpcResponse({ ucp: { version: '2026-08-25' }, products: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await searchShopifyProducts({ query: 'running shoes' });

    expect(catalogOf(fetchMock)).not.toHaveProperty('sources');
  });

  it('can restrict a search to Shopify merchants only', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonRpcResponse({ ucp: { version: '2026-08-25' }, products: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await searchShopifyProducts({
      query: 'running shoes',
      sources: SHOPIFY_SOURCES_MERCHANTS_ONLY,
    });

    expect(catalogOf(fetchMock).sources).toEqual(['shopify']);
  });
});

describe('external brand detection', () => {
  it('recognises the external GID namespaces', () => {
    expect(
      isExternalShopifyVariantId('gid://catalog/ExternalVariant/01df5e')
    ).toBe(true);
    expect(isExternalShopifyVariantId('gid://shopify/ProductVariant/42')).toBe(false);
    expect(
      isExternalShopifySellerId('gid://catalog/ExternalMerchant/ed03145682')
    ).toBe(true);
    expect(isExternalShopifySellerId('gid://shopify/Shop/9')).toBe(false);
    expect(isExternalShopifyVariantId(undefined)).toBe(false);
  });
});

describe('convertShopifyToUnified with external brands', () => {
  it('marks an external offer and drops the Shopify cart identity', () => {
    const [product] = convertShopifyToUnified([externalProduct]);

    expect(product.shopifySource).toBe('external');
    // No Shopify checkout exists for this offer: the Cart MCP would reject it.
    expect(product.variantId).toBeUndefined();
    expect(product.checkoutUrl).toBeUndefined();
    // The shopper still needs the merchant and a way to reach the brand's page.
    expect(product.sellerName).toBe('Backcountry');
    expect(product.sellerDomain).toBe('www.backcountry.com');
    expect(product.productUrl).toBe(
      'https://www.backcountry.com/adidas-adizero-evo-sl-running-shoe-mens'
    );
    expect(product.price).toBe(180);
  });

  it('keeps a Shopify merchant offer addable to a Shopify cart', () => {
    const [product] = convertShopifyToUnified([shopifyProduct]);

    expect(product.shopifySource).toBe('shopify');
    expect(product.variantId).toBe('gid://shopify/ProductVariant/42');
    expect(product.checkoutUrl).toBe('https://shop.example.com/cart/42:1');
  });

  it('treats an external seller id as external even without a variant source flag', () => {
    // A projection can drop the per-variant `source`; the GID namespace must
    // still be enough to keep the offer out of the Shopify cart.
    const withoutSourceFlag = JSON.parse(
      JSON.stringify(externalProduct)
    ) as ShopifyProduct;
    delete withoutSourceFlag.variants[0].source;

    const [product] = convertShopifyToUnified([withoutSourceFlag]);

    expect(product.shopifySource).toBe('external');
    expect(product.variantId).toBeUndefined();
  });
});

describe('rankedProductToUnified with external brands', () => {
  function ranked(variantId: string, sellerId: string): RankedProduct {
    return {
      rank: 1,
      productScore: 1,
      bestOffer: {
        offerScore: 1,
        offer: {
          offerId: 'shopify:1',
          providerId: 'shopify',
          providerProductId: 'gid://shopify/p/1',
          title: 'Thing',
          condition: 'new',
          price: { amount: 12, currency: 'USD' },
          productUrl: 'https://brand.example.com/p/1',
          comparableVariant: { id: variantId, selectedOptions: [], comparability: 'unknown' },
          seller: { id: sellerId, name: 'Brand', type: 'retailer', domain: 'brand.example.com' },
          evidence: { fieldsProvided: [], sourceSearches: [] },
          uncertaintyFlags: [],
        },
      },
      alternateOffers: [],
      product: {
        canonicalId: 'canon-1',
        title: 'Thing',
        offers: [],
        sourceProviders: ['shopify'],
        sourceSearches: [],
        matchedFeatures: [],
        missingData: [],
        warnings: [],
        identity: {
          title: 'Thing',
          confidence: 'low',
          matchMethod: 'unmatched',
        },
        imageUrls: [],
      },
      reasonsToChoose: [],
      tradeoffs: [],
      uncertaintyFlags: [],
      relevance: 1,
    } as unknown as RankedProduct;
  }

  it('does not hand an external variant GID to the cart', () => {
    const product = rankedProductToUnified(
      ranked('gid://catalog/ExternalVariant/01df5e', 'gid://catalog/ExternalMerchant/ed03')
    );

    expect(product.shopifySource).toBe('external');
    expect(product.variantId).toBeUndefined();
    expect(product.sellerName).toBe('Brand');
    expect(product.productUrl).toBe('https://brand.example.com/p/1');
  });

  it('keeps the variant GID for a Shopify merchant', () => {
    const product = rankedProductToUnified(
      ranked('gid://shopify/ProductVariant/42', 'gid://shopify/Shop/9')
    );

    expect(product.shopifySource).toBe('shopify');
    expect(product.variantId).toBe('gid://shopify/ProductVariant/42');
  });
});

// ── Two-call merge (sources cannot be mixed in one page) ─────────────────
//
// Measured against the live endpoint 2026-12-09 ("running shoes", limit 50):
// `sources: ['shopify','external']` page 1 contained 0 external products and
// page 2 contained 1-2, while an external-only page returned 38-41 of 41. So
// the sources are fetched separately and merged, merchants first.

function routedCatalogFetch(handlers: {
  merchants?: () => Promise<Response>;
  external?: () => Promise<Response>;
}) {
  return vi.fn(async (url: string, init?: { body?: string }) => {
    if (!String(url).includes('catalog.shopify.com')) {
      return new Response(JSON.stringify({ access_token: 'test-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const sources: string[] =
      JSON.parse(init?.body ?? '{}')?.params?.arguments?.catalog?.sources ?? [];
    const respond = sources.includes('external') ? handlers.external : handlers.merchants;
    return (
      respond ??
      (async () =>
        jsonRpcResponse({ ucp: { version: '2026-08-25' }, products: [] }))
    )();
  });
}

function catalogCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls
    .filter(([url]) => String(url).includes('catalog.shopify.com'))
    .map(([, init]) =>
      JSON.parse((init as { body: string }).body).params.arguments.catalog
    );
}

describe('searchShopifyWithExternalMerchants', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches each source separately and merges merchants first', async () => {
    const fetchMock = routedCatalogFetch({
      merchants: async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [shopifyProduct],
          pagination: { cursor: 'merchant-cursor', has_next_page: true, total_count: 500 },
        }),
      external: async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [externalProduct],
          pagination: { has_next_page: true, total_count: 900 },
        }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchShopifyWithExternalMerchants({
      query: 'running shoes',
      pagination: { limit: 50 },
    });

    const catalogs = catalogCalls(fetchMock);
    expect(catalogs.map((c) => c.sources)).toEqual([['shopify'], ['external']]);
    // Cursor paging belongs to the merchant page; the external slice is a top-up.
    expect(catalogs[0].pagination).toEqual({ limit: 50 });
    expect(catalogs[1].pagination).toEqual({ limit: 50 });

    expect(result?.products.map((p) => p.id)).toEqual([
      shopifyProduct.id,
      externalProduct.id,
    ]);
    expect(result?.pagination.cursor).toBe('merchant-cursor');
    expect(result?.pagination.has_next_page).toBe(true);
    expect(result?.pagination.total_count).toBe(1400);
  });

  it('keeps merchant results when the external beta call fails', async () => {
    const fetchMock = routedCatalogFetch({
      merchants: async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [shopifyProduct],
          pagination: { cursor: 'c', has_next_page: false, total_count: 500 },
        }),
      external: async () => new Response('beta unavailable', { status: 500 }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchShopifyWithExternalMerchants({
      query: 'running shoes',
      pagination: { limit: 25 },
    });

    expect(result?.products.map((p) => p.id)).toEqual([shopifyProduct.id]);
    expect(result?.pagination.total_count).toBe(500);
  });

  it('does not ask the catalogue for ships_from on the external source', async () => {
    // The external catalogue drops merchants with no declared origin when
    // `ships_from` is set (live: The Home Depot 40/400 → 0/400), so locality
    // must ride on `ships_to` plus the adapter's host/origin checks instead.
    const fetchMock = routedCatalogFetch({
      merchants: async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [shopifyProduct],
          pagination: { has_next_page: false, total_count: 1 },
        }),
      external: async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [externalProduct],
          pagination: { has_next_page: false, total_count: 1 },
        }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await searchShopifyWithExternalMerchants({
      query: 'roof sealant',
      filters: { ships_to: { country: 'US', postal_code: '10001' } },
      pagination: { limit: 50 },
    });

    const catalogs = catalogCalls(fetchMock);
    const external = catalogs.find((c) => c.sources?.includes('external'));
    expect(external?.filters?.ships_to).toEqual({ country: 'US', postal_code: '10001' });
    expect(external?.filters?.ships_from).toBeUndefined();
  });

  it('de-duplicates a product that both sources return', async () => {
    const same = async () =>
      jsonRpcResponse({
        ucp: { version: '2026-08-25' },
        products: [shopifyProduct],
        pagination: { has_next_page: false, total_count: 1 },
      });
    const fetchMock = routedCatalogFetch({ merchants: same, external: same });
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchShopifyWithExternalMerchants({
      query: 'running shoes',
      pagination: { limit: 10 },
    });

    expect(result?.products).toHaveLength(1);
  });
});

// ── External walk depth ─────────────────────────────────────────────────
//
// Measured against the live endpoint 2026-12-13 ("coffee table", 974 external
// matches, limit 50): page 1 held two Wayfair rows — positions 19 and 29 — and
// the next two pages held six more (positions 68, 124, 187, 260, 267, 292).
// A mid-tail merchant is therefore invisible from one page, so the external
// source is walked for three pages and merged after the merchant page.

function externalProductWith(id: string, sellerName: string, domain?: string): ShopifyProduct {
  const variant = externalProduct.variants?.[0];
  if (!variant) throw new Error('fixture has no variant');
  const sellerDomain = domain ?? variant.seller?.domain;
  const sellerSlug = sellerName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return {
    ...externalProduct,
    id,
    title: `Product ${id}`,
    variants: [
      {
        ...variant,
        seller: {
          id: `gid://catalog/ExternalMerchant/${sellerSlug}`,
          name: sellerName,
          ...(sellerDomain ? { domain: sellerDomain } : {}),
        },
      },
    ],
  };
}

function pagedExternalFetch(
  externalPages: Array<() => Promise<Response>>,
  merchantPage: () => Promise<Response> = async () =>
    jsonRpcResponse({
      ucp: { version: '2026-08-25' },
      products: [shopifyProduct],
      pagination: { cursor: 'merchant-cursor', has_next_page: true, total_count: 500 },
    })
) {
  let page = 0;
  const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
    if (!String(url).includes('catalog.shopify.com')) {
      return new Response(JSON.stringify({ access_token: 'test-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const sources: string[] =
      JSON.parse(init?.body ?? '{}')?.params?.arguments?.catalog?.sources ?? [];
    if (!sources.includes('external')) return merchantPage();
    const respond = externalPages[Math.min(page, externalPages.length - 1)];
    page += 1;
    return respond();
  });
  return fetchMock;
}

function externalCallCursors(fetchMock: ReturnType<typeof vi.fn>) {
  return catalogCalls(fetchMock)
    .filter((catalog) => catalog.sources?.includes('external'))
    .map((catalog) => catalog.pagination?.cursor);
}

describe('external walk depth', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('walks external pages, following the cursor, and merges them after the merchants', async () => {
    const wayfair = externalProductWith('gid://shopify/p/wayfair', 'Wayfair', 'www.wayfair.com');
    const fetchMock = pagedExternalFetch([
      async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [externalProduct],
          pagination: { cursor: 'external-page-2', has_next_page: true, total_count: 974 },
        }),
      async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [wayfair],
          pagination: { cursor: 'external-page-3', has_next_page: true, total_count: 974 },
        }),
      async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [externalProductWith('gid://shopify/p/third', 'Overstock')],
          pagination: { cursor: 'external-page-4', has_next_page: true, total_count: 974 },
        }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchShopifyWithExternalMerchants({
      query: 'coffee table',
      pagination: { limit: 50 },
    });

    // Page 4 repeats the page-3 fixture, so the walk stops when it adds nothing.
    expect(externalCallCursors(fetchMock)).toEqual([
      undefined,
      'external-page-2',
      'external-page-3',
      'external-page-4',
    ]);
    expect(result?.products.map((p) => p.id)).toEqual([
      shopifyProduct.id,
      externalProduct.id,
      wayfair.id,
      'gid://shopify/p/third',
    ]);
    // The merged page still describes the merchant page, so the caller's own
    // cursor paging is unaffected by how deep the external walk went.
    expect(result?.pagination.cursor).toBe('merchant-cursor');
    expect(result?.pagination.total_count).toBe(500 + 974);
  });

  it('stops walking when a page reports no next page', async () => {
    const fetchMock = pagedExternalFetch([
      async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [externalProduct],
          pagination: { cursor: 'external-page-2', has_next_page: true, total_count: 60 },
        }),
      async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [externalProductWith('gid://shopify/p/last', 'Wayfair')],
          pagination: { has_next_page: false, total_count: 60 },
        }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchShopifyWithExternalMerchants({
      query: 'coffee table',
      pagination: { limit: 50 },
    });

    expect(externalCallCursors(fetchMock)).toHaveLength(2);
    expect(result?.products.map((p) => p.id)).toContain('gid://shopify/p/last');
  });

  it('keeps the pages already fetched when a later page fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const wayfair = externalProductWith('gid://shopify/p/wayfair', 'Wayfair');
    const fetchMock = pagedExternalFetch([
      async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [wayfair],
          pagination: { cursor: 'external-page-2', has_next_page: true, total_count: 974 },
        }),
      async () => new Response('beta unavailable', { status: 500 }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchShopifyWithExternalMerchants({
      query: 'coffee table',
      pagination: { limit: 50 },
    });

    expect(result?.products.map((p) => p.id)).toEqual([shopifyProduct.id, wayfair.id]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('walks up to eight external pages while fresh products keep arriving', async () => {
    const pages = Array.from({ length: 8 }, (_, index) => async () =>
      jsonRpcResponse({
        ucp: { version: '2026-08-25' },
        products: [externalProductWith(`gid://shopify/p/page-${index + 1}`, `Seller ${index + 1}`)],
        pagination: {
          cursor: `external-page-${index + 2}`,
          has_next_page: index < 7,
          total_count: 400,
        },
      })
    );
    const fetchMock = pagedExternalFetch(pages);
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchShopifyWithExternalMerchants({
      query: 'coffee table',
      pagination: { limit: 50 },
    });

    expect(externalCallCursors(fetchMock)).toEqual([
      undefined,
      'external-page-2',
      'external-page-3',
      'external-page-4',
      'external-page-5',
      'external-page-6',
      'external-page-7',
      'external-page-8',
    ]);
    expect(result?.products).toHaveLength(9);
  });

  it('interleaves external sellers and caps how many offers one seller can flood', async () => {
    const reseller = Array.from({ length: 8 }, (_, index) =>
      externalProductWith(`gid://shopify/p/reseller-${index + 1}`, 'Reseller Feed')
    );
    const wayfair = [
      externalProductWith('gid://shopify/p/wayfair-1', 'Wayfair'),
      externalProductWith('gid://shopify/p/wayfair-2', 'Wayfair'),
    ];
    const crate = externalProductWith('gid://shopify/p/crate-1', 'Crate & Barrel');
    const fetchMock = pagedExternalFetch([
      async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [...reseller, ...wayfair, crate],
          pagination: { has_next_page: false, total_count: 11 },
        }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchShopifyWithExternalMerchants({
      query: 'coffee table',
      pagination: { limit: 50 },
    });

    const ids = result?.products.map((p) => p.id) ?? [];
    expect(ids).toEqual([
      shopifyProduct.id,
      'gid://shopify/p/reseller-1',
      'gid://shopify/p/wayfair-1',
      'gid://shopify/p/crate-1',
      'gid://shopify/p/reseller-2',
      'gid://shopify/p/wayfair-2',
      'gid://shopify/p/reseller-3',
      'gid://shopify/p/reseller-4',
      'gid://shopify/p/reseller-5',
      'gid://shopify/p/reseller-6',
    ]);
    expect(ids).not.toContain('gid://shopify/p/reseller-7');
    expect(ids).not.toContain('gid://shopify/p/reseller-8');
  });

  it('keeps a store-scoped external shelf uncapped and to three pages', async () => {
    const pages = Array.from({ length: 4 }, (_, pageIndex) => async () =>
      jsonRpcResponse({
        ucp: { version: '2026-08-25' },
        products: Array.from({ length: 4 }, (_, productIndex) =>
          externalProductWith(
            `gid://shopify/p/wayfair-${pageIndex * 4 + productIndex + 1}`,
            'Wayfair'
          )
        ),
        pagination: {
          cursor: `scoped-page-${pageIndex + 2}`,
          has_next_page: true,
          total_count: 200,
        },
      })
    );
    const fetchMock = pagedExternalFetch(pages);
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchShopifyWithExternalMerchants(
      {
        query: 'coffee table wayfair',
        pagination: { limit: 50 },
      },
      { externalQuery: 'coffee table wayfair' }
    );

    expect(externalCallCursors(fetchMock)).toHaveLength(3);
    // All twelve Wayfair offers survive; the unscoped six-per-seller cap and
    // the eight-page walk must not shrink a store's own shelf.
    expect(result?.products).toHaveLength(13);
  });

  it('drops duplicate products that appear on two external pages', async () => {
    const fetchMock = pagedExternalFetch([
      async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [externalProduct],
          pagination: { cursor: 'external-page-2', has_next_page: true, total_count: 974 },
        }),
      async () =>
        jsonRpcResponse({
          ucp: { version: '2026-08-25' },
          products: [externalProduct],
          pagination: { cursor: 'external-page-3', has_next_page: true, total_count: 974 },
        }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const result = await searchShopifyWithExternalMerchants({
      query: 'coffee table',
      pagination: { limit: 50 },
    });

    expect(result?.products.map((p) => p.id)).toEqual([shopifyProduct.id, externalProduct.id]);
    // A page that adds nothing ends the walk rather than paying for the next one.
    expect(externalCallCursors(fetchMock)).toHaveLength(2);
  });
});
