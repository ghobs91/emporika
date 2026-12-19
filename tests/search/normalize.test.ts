// ── Candidate normalization tests ─────────────────────────────────────────

import { describe, it, expect } from 'vitest';
import { normalizeCandidate } from '@/search/normalize';
import type { ProviderProductCandidate } from '@/search/types';

function makeCandidate(overrides: Partial<ProviderProductCandidate> = {}): ProviderProductCandidate {
  return {
    providerId: 'walmart',
    providerProductId: 'w-123',
    title: 'Test Product',
    price: { amount: 49.99, currency: 'USD' },
    rawFieldAvailability: { name: true, price: true },
    sourceSearches: ['test'],
    ...overrides,
  };
}

describe('normalizeCandidate identity hints', () => {
  it('carries first GTIN/UPC/EAN/MPN values and brand/model forward', () => {
    const offer = normalizeCandidate(
      makeCandidate({
        brand: 'Sony',
        canonicalProductHints: {
          gtin: ['027242923012'],
          upc: ['027242923012'],
          mpn: ['WH1000XM5'],
          brand: 'Sony',
          model: 'WH-1000XM5',
        },
      }),
      'test'
    );

    expect(offer.identityHints).toEqual({
      gtin: '027242923012',
      upc: '027242923012',
      mpn: 'WH1000XM5',
      brand: 'Sony',
      model: 'WH-1000XM5',
    });
  });

  it('falls back to the candidate brand when hints carry none', () => {
    const offer = normalizeCandidate(makeCandidate({ brand: 'Salomon' }), 'test');
    expect(offer.identityHints).toEqual({ brand: 'Salomon' });
  });

  it('omits identityHints when there is nothing to carry', () => {
    const offer = normalizeCandidate(makeCandidate(), 'test');
    expect(offer.identityHints).toBeUndefined();
  });
});

describe('normalizeCandidate variants', () => {
  it('carries retailer variants forward and drops blank options', () => {
    const offer = normalizeCandidate(
      makeCandidate({
        variants: [
          {
            providerVariantId: 'v1',
            title: 'Red / M',
            selectedOptions: [
              { name: 'Color', value: 'Red' },
              { name: ' ', value: 'blank' },
              { name: 'Size', value: 'M' },
            ],
            availability: 'in_stock',
            imageUrl: 'https://example.com/red.jpg',
            price: { amount: 20, currency: 'USD' },
          },
        ],
      }),
      'test'
    );
    expect(offer.variants).toHaveLength(1);
    expect(offer.variants?.[0].selectedOptions).toEqual([
      { name: 'Color', value: 'Red' },
      { name: 'Size', value: 'M' },
    ]);
    expect(offer.variants?.[0].availability).toBe('in_stock');
  });
});

describe('normalizeCandidate product attributes', () => {
  it('mines the brand and properties from the retailer description', () => {
    const offer = normalizeCandidate(
      makeCandidate({
        title: 'Roborock Qrevo Curv Robot Vacuum and Mop',
        description:
          '<b>Brand</b>: Roborock<br><b>Mop Type</b>: Roller<br><b>Features</b>: Self-emptying, Mop washing',
      }),
      'roborock'
    );

    // Brand was never in the API's brand field; it is stated in the description.
    expect(offer.identityHints?.brand).toBe('Roborock');
    expect(offer.uncertaintyFlags).not.toContain('brand_missing');
    // The brand is a product property, not a repeating row in the spec grid.
    expect(offer.specifications).toEqual([{ label: 'Mop Type', value: 'Roller' }]);
    expect(offer.attributes).toMatchObject({
      brand: 'Roborock',
      'mop-type': 'Roller',
    });
    expect(offer.features).toEqual(
      expect.arrayContaining(['Roller Mop', 'Self-emptying', 'Mop washing'])
    );
    expect(offer.description).toBe(
      'Brand: Roborock\nMop Type: Roller\nFeatures: Self-emptying, Mop washing'
    );
    expect(offer.evidence.fieldsProvided).toEqual(
      expect.arrayContaining(['brand', 'description', 'specifications'])
    );
  });

  it('still refuses to invent a brand from the first title word', () => {
    const offer = normalizeCandidate(
      makeCandidate({ title: 'Waterproof Robotic Vacuum Cleaner' }),
      'vacuum'
    );
    expect(offer.identityHints).toBeUndefined();
    expect(offer.uncertaintyFlags).toContain('brand_missing');
  });
});
