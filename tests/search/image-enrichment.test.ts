import { describe, expect, it, vi } from 'vitest';
import type {
  CanonicalProduct,
  NormalizedOffer,
  RankedProduct,
} from '@/search/types';
import {
  enrichRankedProductImages,
  isExternalShopifyOffer,
} from '@/search/image-enrichment';

function offer(overrides: Partial<NormalizedOffer> = {}): NormalizedOffer {
  return {
    offerId: 'offer-1',
    providerId: 'shopify',
    providerProductId: 'gid://shopify/p/abc',
    providerOfferId: 'gid://catalog/ExternalVariant/abc',
    title: 'Robot Vacuum',
    condition: 'new',
    productUrl: 'https://www.lowes.com/pd/robot-vacuum/9583977',
    evidence: { fieldsProvided: [], sourceSearches: [] },
    uncertaintyFlags: [],
    ...overrides,
  };
}

function ranked(offers: NormalizedOffer[], canonicalImageUrls?: string[]): RankedProduct {
  const product: CanonicalProduct = {
    canonicalId: 'cp-1',
    identity: {
      title: 'Robot Vacuum',
      confidence: 'high',
      matchMethod: 'unmatched',
    },
    title: 'Robot Vacuum',
    imageUrls: canonicalImageUrls,
    offers,
    sourceProviders: ['shopify'],
    sourceSearches: [],
    matchedFeatures: [],
    missingData: [],
    warnings: [],
  };
  return {
    product,
    rank: 1,
    productScore: 1,
    bestOffer: {
      offer: offers[0],
      offerScore: 1,
      reasonsToChoose: [],
      tradeoffs: [],
      uncertaintyFlags: [],
    },
    alternateOffers: [],
    reasonsToChoose: [],
    tradeoffs: [],
    uncertaintyFlags: [],
  };
}

describe('isExternalShopifyOffer', () => {
  it('recognises external variant and seller ids', () => {
    expect(isExternalShopifyOffer(offer())).toBe(true);
    expect(
      isExternalShopifyOffer(
        offer({
          providerOfferId: 'gid://shopify/ProductVariant/1',
          seller: { id: 'gid://catalog/ExternalMerchant/9', name: 'Lowe\'s' },
        })
      )
    ).toBe(true);
    expect(
      isExternalShopifyOffer(
        offer({
          providerOfferId: 'gid://shopify/ProductVariant/1',
          seller: { id: 'gid://shopify/Shop/1', name: 'A Shopify shop' },
        })
      )
    ).toBe(false);
  });
});

describe('enrichRankedProductImages', () => {
  it('fills a missing external thumbnail on both the offer and canonical product', async () => {
    const external = offer();
    const result = ranked([external]);
    const resolveImage = vi.fn(async () => 'https://cdn.example.com/product.jpg');

    await enrichRankedProductImages([result], { resolveImage });

    expect(resolveImage).toHaveBeenCalledWith(
      'https://www.lowes.com/pd/robot-vacuum/9583977',
      { timeoutMs: 2000 }
    );
    expect(result.product.imageUrls).toEqual(['https://cdn.example.com/product.jpg']);
    expect(external.imageUrls).toEqual(['https://cdn.example.com/product.jpg']);
  });

  it('skips products that already have an image', async () => {
    const result = ranked([offer()], ['https://cdn.shopify.com/existing.jpg']);
    const resolveImage = vi.fn(async () => 'https://cdn.example.com/product.jpg');

    await enrichRankedProductImages([result], { resolveImage });

    expect(resolveImage).not.toHaveBeenCalled();
    expect(result.product.imageUrls).toEqual(['https://cdn.shopify.com/existing.jpg']);
  });

  it('does not enrich non-external Shopify offers', async () => {
    const result = ranked([
      offer({
        providerOfferId: 'gid://shopify/ProductVariant/1',
        seller: { id: 'gid://shopify/Shop/1', name: 'A Shopify shop' },
        productUrl: 'https://shop.example.com/products/x',
      }),
    ]);
    const resolveImage = vi.fn(async () => 'https://cdn.example.com/product.jpg');

    await enrichRankedProductImages([result], { resolveImage });

    expect(resolveImage).not.toHaveBeenCalled();
    expect(result.product.imageUrls).toBeUndefined();
  });

  it('honours the task limit and keeps a failed lookup empty', async () => {
    const first = ranked([offer({ offerId: 'a', productUrl: 'https://a.example.com/p' })]);
    const second = ranked([offer({ offerId: 'b', productUrl: 'https://b.example.com/p' })]);
    second.product.canonicalId = 'cp-2';
    const resolveImage = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue('https://cdn.example.com/b.jpg');

    await enrichRankedProductImages([first, second], {
      limit: 1,
      resolveImage,
    });

    expect(resolveImage).toHaveBeenCalledTimes(1);
    expect(first.product.imageUrls).toBeUndefined();
    expect(second.product.imageUrls).toBeUndefined();
  });
});
