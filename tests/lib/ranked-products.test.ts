// ── Ranked-product projection tests ─────────────────────────────────────

import { describe, it, expect } from 'vitest';
import {
  mergeSupplemental,
  productIdentity,
  rankedProductToUnified,
  supplementalEntry,
} from '@/lib/ranked-products';
import type { NormalizedOffer, RankedProduct } from '@/search/types';

function makeOffer(overrides: Partial<NormalizedOffer> = {}): NormalizedOffer {
  return {
    offerId: 'offer-1',
    providerId: 'bestbuy',
    providerProductId: 'b1',
    title: 'Test Product',
    condition: 'new',
    availability: 'in_stock',
    price: { amount: 100, currency: 'USD' },
    evidence: { fieldsProvided: ['title', 'price'], sourceSearches: ['test'] },
    uncertaintyFlags: [],
    ...overrides,
  };
}

function makeRanked(overrides: Partial<RankedProduct> = {}): RankedProduct {
  return {
    product: {
      canonicalId: 'cp-1',
      identity: { title: 'Test Product', confidence: 'high', matchMethod: 'unmatched' },
      title: 'Test Product',
      offers: [],
      sourceProviders: ['bestbuy'],
      sourceSearches: ['test'],
      matchedFeatures: [],
      missingData: [],
      warnings: [],
    },
    rank: 1,
    productScore: 0.5,
    alternateOffers: [],
    reasonsToChoose: [],
    tradeoffs: [],
    uncertaintyFlags: [],
    ...overrides,
  };
}

describe('rankedProductToUnified', () => {
  it('maps the best offer into filterable unified fields', () => {
    const ranked = makeRanked({
      product: {
        ...makeRanked().product,
        brand: 'Sony',
        category: 'Headphones',
        rating: 4.5,
        reviewCount: 120,
      },
      bestOffer: {
        offer: makeOffer({
          condition: 'refurbished',
          listPrice: { amount: 150, currency: 'USD' },
          fulfillment: { shippingCost: { amount: 0, currency: 'USD' } },
        }),
        offerScore: 1,
        reasonsToChoose: [],
        tradeoffs: [],
        uncertaintyFlags: [],
      },
    });

    const product = rankedProductToUnified(ranked);
    expect(product.brand).toBe('Sony');
    expect(product.category).toBe('Headphones');
    expect(product.condition).toBe('refurbished');
    expect(product.originalPrice).toBe(150);
    expect(product.freeShipping).toBe(true);
    expect(product.availableOnline).toBe(true);
    expect(product.customerRating).toBe(4.5);
    expect(product.reviewCount).toBe(120);
  });

  it('carries the Shopify variant GID and merchant domain for Cart MCP', () => {
    const ranked = makeRanked({
      bestOffer: {
        offer: makeOffer({
          providerId: 'shopify',
          providerProductId: 'gid://shopify/Product/1',
          seller: {
            name: 'Allbirds',
            type: 'retailer',
            domain: 'weareallbirds.myshopify.com',
          },
          comparableVariant: {
            id: 'gid://shopify/ProductVariant/33191200751696',
            selectedOptions: [],
            comparability: 'unknown',
          },
        }),
        offerScore: 1,
        reasonsToChoose: [],
        tradeoffs: [],
        uncertaintyFlags: [],
      },
    });

    const product = rankedProductToUnified(ranked);
    expect(product.variantId).toBe('gid://shopify/ProductVariant/33191200751696');
    expect(product.sellerDomain).toBe('weareallbirds.myshopify.com');
    expect(product.sellerName).toBe('Allbirds');
  });

  it('carries every store offering the product, best offer first', () => {
    const ranked = makeRanked({
      bestOffer: {
        offer: makeOffer({
          providerId: 'shopify',
          seller: { name: 'Walmart', domain: 'www.walmart.com' } as never,
        }),
        offerScore: 1,
        reasonsToChoose: [],
        tradeoffs: [],
        uncertaintyFlags: [],
      },
      alternateOffers: [
        {
          offer: makeOffer({
            providerId: 'shopify',
            seller: { name: 'Wayfair', domain: 'www.wayfair.com' } as never,
          }),
          offerScore: 0.5,
          reasonsToChoose: [],
          tradeoffs: [],
          uncertaintyFlags: [],
        },
      ],
    });

    const product = rankedProductToUnified(ranked);
    expect(product.sellerName).toBe('Walmart');
    expect(product.merchants).toEqual([
      { name: 'Walmart', domain: 'www.walmart.com' },
      { name: 'Wayfair', domain: 'www.wayfair.com' },
    ]);
  });

  it('does not attach a variant id for non-Shopify offers', () => {
    const ranked = makeRanked({
      bestOffer: {
        offer: makeOffer({
          providerId: 'ebay',
          comparableVariant: {
            id: 'ebay-variant-1',
            selectedOptions: [],
            comparability: 'unknown',
          },
        }),
        offerScore: 1,
        reasonsToChoose: [],
        tradeoffs: [],
        uncertaintyFlags: [],
      },
    });

    expect(rankedProductToUnified(ranked).variantId).toBeUndefined();
  });

  it('omits condition when the offer condition is unknown', () => {
    const ranked = makeRanked({
      bestOffer: {
        offer: makeOffer({ condition: 'unknown' }),
        offerScore: 1,
        reasonsToChoose: [],
        tradeoffs: [],
        uncertaintyFlags: [],
      },
    });
    expect(rankedProductToUnified(ranked).condition).toBeUndefined();
  });

  it('marks out-of-stock offers as not available online', () => {
    const ranked = makeRanked({
      bestOffer: {
        offer: makeOffer({ availability: 'out_of_stock' }),
        offerScore: 1,
        reasonsToChoose: [],
        tradeoffs: [],
        uncertaintyFlags: [],
      },
    });
    expect(rankedProductToUnified(ranked).availableOnline).toBe(false);
  });
});

// ── Joining a store's separately fetched shelf ──────────────────────────
//
// The server numbers `canonicalId` per response, so the same id names a
// different product in a different answer. Anything that joins two responses
// has to key on something stable, or the join silently drops rows and React
// renders duplicate keys.

function makeUnified(overrides: Partial<ReturnType<typeof rankedProductToUnified>> = {}) {
  return {
    id: 'cp-1',
    name: 'Test Product',
    image: '',
    productUrl: 'https://example.com/p/1',
    source: 'shopify' as const,
    ...overrides,
  };
}

/**
 * A ranked row shaped like one the store-scoped request returns: the server's
 * own per-response id, a listing URL, and a seller name.
 */
function makeShelfRanked(productUrl: string): RankedProduct {
  return makeRanked({
    product: {
      ...makeRanked().product,
      canonicalId: 'cp-72',
      title: 'Shelf Product',
    },
    bestOffer: {
      offer: makeOffer({
        productUrl,
        providerId: 'shopify',
        title: 'Shelf Product',
        seller: { name: 'Wayfair' },
      }),
      offerScore: 1,
      reasonsToChoose: [],
      tradeoffs: [],
      uncertaintyFlags: [],
    },
  });
}

describe('productIdentity', () => {
  it('uses the listing URL when the payload has one', () => {
    expect(productIdentity(makeUnified({ id: 'cp-7' }))).toBe('https://example.com/p/1');
  });

  it('falls back to source + name when the offer has no URL', () => {
    expect(
      productIdentity(makeUnified({ id: 'cp-7', productUrl: '#', name: 'LACK table' }))
    ).toBe('shopify|LACK table');
  });

  it('is equal for the same listing across two responses with different ids', () => {
    const fromSearch = makeUnified({ id: 'cp-54' });
    const fromStoreShelf = makeUnified({ id: 'cp-12' });
    expect(productIdentity(fromSearch)).toBe(productIdentity(fromStoreShelf));
  });
});

describe('mergeSupplemental', () => {
  it('returns the base list untouched when there is nothing to add', () => {
    const base = [{ product: makeUnified({ id: 'cp-1' }) }];
    expect(mergeSupplemental(base, [])).toBe(base);
  });

  it('keeps a row both sets contain once', () => {
    const base = [{ product: makeUnified({ id: 'cp-1', productUrl: 'https://example.com/p/1' }) }];
    const shelf = [{ product: makeUnified({ id: 'cp-9', productUrl: 'https://example.com/p/1' }) }];
    expect(mergeSupplemental(base, shelf)).toHaveLength(1);
  });

  it('appends a new row, keyed so the base response cannot shadow it', () => {
    // Both responses number their products from cp-72, for different products.
    const base = [{ product: makeUnified({ id: 'cp-72', productUrl: 'https://example.com/p/a' }) }];
    const shelf = [supplementalEntry(makeShelfRanked('https://example.com/p/b'))];

    const merged = mergeSupplemental(base, shelf);

    expect(merged).toHaveLength(2);
    expect(merged[0].product.id).toBe('cp-72');
    expect(merged[1].product.id).toBe('https://example.com/p/b');
    expect(new Set(merged.map((entry) => entry.product.id)).size).toBe(2);
  });

  it('keeps the ranked entry alongside the product it was projected from', () => {
    const base = [
      {
        ranked: makeRanked(),
        product: makeUnified({ id: 'cp-72', productUrl: 'https://example.com/p/a' }),
      },
    ];
    const shelf = [supplementalEntry(makeShelfRanked('https://example.com/p/b'))];

    const merged = mergeSupplemental(base, shelf);

    expect(merged[1].ranked).toBe(shelf[0].ranked);
    expect(merged[1].product.name).toBe('Shelf Product');
  });
});

describe('supplementalEntry', () => {
  it('re-keys the product and the ranked product to the listing URL', () => {
    const entry = supplementalEntry(makeShelfRanked('https://example.com/p/b'));

    // The server's per-response numbering is gone from both sides, so a React
    // key, a vote and a merchant count all name the same product.
    expect(entry.product.id).toBe('https://example.com/p/b');
    expect(entry.ranked.product.canonicalId).toBe('https://example.com/p/b');
    expect(entry.ranked.product.title).toBe('Shelf Product');
  });

  it('falls back to source + name for a listing with no URL', () => {
    const entry = supplementalEntry(makeShelfRanked('#'));

    expect(entry.product.id).toBe('shopify|Shelf Product');
    expect(entry.ranked.product.canonicalId).toBe('shopify|Shelf Product');
  });
});
