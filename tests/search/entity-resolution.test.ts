// ── Entity resolution tests ────────────────────────────────────────────

import { describe, it, expect } from 'vitest';
import { resolveEntities } from '@/search/entity-resolution';
import type { NormalizedOffer } from '@/search/types';

function makeOffer(overrides: Partial<NormalizedOffer> = {}): NormalizedOffer {
  return {
    offerId: `offer-${Math.random().toString(36).slice(2, 8)}`,
    providerId: 'walmart',
    providerProductId: `prod-${Math.random().toString(36).slice(2, 8)}`,
    title: 'Sony WH-1000XM5 Wireless Headphones',
    condition: 'new',
    availability: 'in_stock',
    price: { amount: 299.99, currency: 'USD' },
    evidence: {
      fieldsProvided: ['title', 'price', 'availability'],
      sourceSearches: ['test headphones'],
    },
    uncertaintyFlags: [],
    ...overrides,
  };
}

describe('Entity resolution', () => {
  it('keeps single offer as its own canonical product', () => {
    const offers = [makeOffer()];
    const products = resolveEntities(offers);
    expect(products).toHaveLength(1);
    expect(products[0].offers).toHaveLength(1);
  });

  it('matches offers with highly similar titles', () => {
    const offerA = makeOffer({
      title: 'Waterproof Trail Running Shoes Size 10',
      providerId: 'walmart',
    });
    const offerB = makeOffer({
      title: 'Waterproof Trail Running Shoes - Size 10',
      providerId: 'bestbuy',
    });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(1);
    expect(products[0].offers).toHaveLength(2);
  });

  it('does NOT merge completely different products', () => {
    const offerA = makeOffer({ title: 'Wireless Headphones Black' });
    const offerB = makeOffer({ title: 'Running Shoes Waterproof Size 12' });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(2);
  });

  it('does NOT merge different model years/generations', () => {
    const offerA = makeOffer({ title: 'Sony WH-1000XM4 Headphones' });
    const offerB = makeOffer({ title: 'Sony WH-1000XM5 Headphones' });

    const products = resolveEntities([offerA, offerB]);

    // XM4 and XM5 carry disjoint model tokens — different generations stay separate
    expect(products).toHaveLength(2);
  });

  it('keeps weak matches separate', () => {
    const offerA = makeOffer({ title: 'Sony Headphones Black' });
    const offerB = makeOffer({ title: 'Sony Earbuds White' });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(2);
  });

  it('merges variants from matched offers and tags each variant with its source', () => {
    const offerA = makeOffer({
      providerId: 'shopify',
      title: 'Cotton Tee',
      variants: [
        {
          providerVariantId: 'v1',
          selectedOptions: [{ name: 'Color', value: 'Red' }],
          availability: 'in_stock',
        },
      ],
    });
    const offerB = makeOffer({
      providerId: 'ebay',
      title: 'Cotton Tee',
      variants: [
        {
          providerVariantId: 'v2',
          selectedOptions: [{ name: 'Color', value: 'Blue' }],
          availability: 'out_of_stock',
        },
      ],
    });
    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(1);
    expect(products[0].variants).toEqual([
      expect.objectContaining({ providerVariantId: 'v1', source: 'shopify' }),
      expect.objectContaining({ providerVariantId: 'v2', source: 'ebay' }),
    ]);
  });

  it('handles empty input', () => {
    const products = resolveEntities([]);
    expect(products).toHaveLength(0);
  });

  it('merges cross-retailer offers on exact GTIN with high confidence', () => {
    const offerA = makeOffer({
      providerId: 'walmart',
      providerProductId: 'w1',
      title: 'Sony WH-1000XM5 Wireless Noise Canceling Headphones',
      identityHints: { gtin: '027242923012', brand: 'Sony' },
    });
    const offerB = makeOffer({
      providerId: 'bestbuy',
      providerProductId: 'b1',
      title: 'Sony - WH1000XM5 Wireless Noise-Canceling Headphones - Black',
      identityHints: { gtin: '027242923012', brand: 'Sony' },
    });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(1);
    expect(products[0].identity.matchMethod).toBe('gtin');
    expect(products[0].identity.confidence).toBe('high');
    expect(products[0].brand).toBe('Sony');
  });

  it('merges on exact UPC across retailers', () => {
    const offerA = makeOffer({
      providerId: 'walmart',
      providerProductId: 'w1',
      title: 'Logitech MX Master 3S Mouse',
      identityHints: { upc: '097855176300' },
    });
    const offerB = makeOffer({
      providerId: 'bestbuy',
      providerProductId: 'b1',
      title: 'Logitech - MX Master 3S Wireless Mouse',
      identityHints: { upc: '097855176300' },
    });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(1);
    expect(products[0].identity.matchMethod).toBe('upc');
  });

  it('does NOT merge when both brands are known and differ', () => {
    const offerA = makeOffer({
      title: 'Wireless Noise Canceling Headphones Black',
      identityHints: { brand: 'Sony' },
    });
    const offerB = makeOffer({
      title: 'Wireless Noise Canceling Headphones Black',
      providerId: 'bestbuy',
      identityHints: { brand: 'Bose' },
    });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(2);
  });

  it('still merges when only one side reports a brand', () => {
    const offerA = makeOffer({
      title: 'Waterproof Trail Running Shoes Size 10',
      identityHints: { brand: 'Salomon' },
    });
    const offerB = makeOffer({
      title: 'Waterproof Trail Running Shoes - Size 10',
      providerId: 'bestbuy',
    });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(1);
    expect(products[0].brand).toBe('Salomon');
  });

  it('treats dash-variant model tokens as agreeing', () => {
    const offerA = makeOffer({ title: 'Sony WH-1000XM5 Headphones' });
    const offerB = makeOffer({
      title: 'Sony WH1000XM5 Headphones',
      providerId: 'bestbuy',
    });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(1);
  });

  it('does NOT merge different storage variants', () => {
    const offerA = makeOffer({ title: 'Apple iPhone 15 Pro 128GB Natural Titanium' });
    const offerB = makeOffer({
      title: 'Apple iPhone 15 Pro 256GB Natural Titanium',
      providerId: 'bestbuy',
    });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(2);
  });

  it('aggregates rating from the most-reviewed offer and max review count', () => {
    const offerA = makeOffer({
      providerId: 'walmart',
      providerProductId: 'w1',
      identityHints: { gtin: '111' },
      rating: 4.2,
      reviewCount: 10,
    });
    const offerB = makeOffer({
      providerId: 'bestbuy',
      providerProductId: 'b1',
      identityHints: { gtin: '111' },
      rating: 4.8,
      reviewCount: 500,
    });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(1);
    expect(products[0].rating).toBe(4.8);
    expect(products[0].reviewCount).toBe(500);
  });

  it('populates canonical category from the leaf of the offer category path', () => {
    const offer = makeOffer({ categoryPath: ['Electronics', 'Headphones'] });
    const products = resolveEntities([offer]);
    expect(products[0].category).toBe('Headphones');
  });

  it('takes the leaf segment of a slash-delimited category path', () => {
    const offer = makeOffer({ categoryPath: ['Electronics/Computers/Laptops'] });
    const products = resolveEntities([offer]);
    expect(products[0].category).toBe('Laptops');
  });

  it('falls back to another offer when the primary has no category', () => {
    const offerA = makeOffer({
      providerId: 'walmart',
      providerProductId: 'w1',
      title: 'Sony WH-1000XM5 Wireless Headphones',
      identityHints: { gtin: '222' },
    });
    const offerB = makeOffer({
      providerId: 'bestbuy',
      providerProductId: 'b1',
      title: 'Sony WH1000XM5 Wireless Headphones',
      identityHints: { gtin: '222' },
      categoryPath: ['Audio', 'Headphones'],
    });

    const products = resolveEntities([offerA, offerB]);
    expect(products).toHaveLength(1);
    expect(products[0].category).toBe('Headphones');
  });
});

describe('Entity resolution — generation separation', () => {
  // Regression: "PlayStation 5 Slim" and "PlayStation 4 Slim" merged into one
  // canonical product because bare generation numbers were not model tokens.
  // The result was a card showing the PS5's title and image with the PS4's
  // price and link.
  it('never merges different console generations', () => {
    const ps5 = makeOffer({
      providerId: 'backmarket',
      title: 'PlayStation 5 Slim • Unlocked',
      price: { amount: 449, currency: 'USD' },
    });
    const ps4 = makeOffer({
      providerId: 'backmarket',
      title: 'PlayStation 4 Slim • Unlocked',
      price: { amount: 170, currency: 'USD' },
    });

    const products = resolveEntities([ps5, ps4]);
    expect(products).toHaveLength(2);
    for (const product of products) {
      expect(product.offers).toHaveLength(1);
    }
  });

  it('never merges different phone generations', () => {
    const newer = makeOffer({ title: 'Apple iPhone 15 128GB' });
    const older = makeOffer({ title: 'Apple iPhone 14 128GB' });
    expect(resolveEntities([newer, older])).toHaveLength(2);
  });

  it('still merges the same generation across providers', () => {
    const a = makeOffer({ providerId: 'walmart', title: 'PlayStation 5 Slim Console' });
    const b = makeOffer({ providerId: 'bestbuy', title: 'PlayStation 5 Slim Console' });
    expect(resolveEntities([a, b])).toHaveLength(1);
  });
});

describe('Canonical product attributes', () => {
  it('keeps the primary description and merges unique properties across offers', () => {
    const walmart = makeOffer({
      providerId: 'walmart',
      providerProductId: 'w1',
      title: 'Roborock Qrevo Curv Robot Vacuum',
      identityHints: { brand: 'Roborock' },
      description: 'Roborock Qrevo Curv with self-emptying base.',
      specifications: [{ label: 'Mop Type', value: 'Roller' }],
      attributes: { brand: 'Roborock', 'mop-type': 'Roller' },
      features: ['Roller Mop', 'Self-emptying'],
    });
    const bestbuy = makeOffer({
      providerId: 'bestbuy',
      providerProductId: 'b1',
      title: 'Roborock Qrevo Curv Robot Vacuum',
      identityHints: { brand: 'Roborock' },
      description: 'Best Buy says something else.',
      specifications: [
        { label: 'Mop Type', value: 'Different' },
        { label: 'Battery Type', value: 'Lithium Ion' },
      ],
      attributes: { 'battery-type': 'Lithium Ion' },
      features: ['App control'],
    });

    const products = resolveEntities([walmart, bestbuy]);
    expect(products).toHaveLength(1);
    expect(products[0].description).toBe('Roborock Qrevo Curv with self-emptying base.');
    // First value per label wins, and a property only another retailer states
    // is still carried.
    expect(products[0].specifications).toEqual([
      { label: 'Mop Type', value: 'Roller' },
      { label: 'Battery Type', value: 'Lithium Ion' },
    ]);
    expect(products[0].attributes).toMatchObject({
      brand: 'Roborock',
      'mop-type': 'Roller',
      'battery-type': 'Lithium Ion',
    });
    expect(products[0].features).toEqual(['Roller Mop', 'Self-emptying', 'App control']);
  });
});
