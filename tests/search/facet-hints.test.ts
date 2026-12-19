import { describe, expect, it } from 'vitest';
import {
  facetHintsFromArguments,
  mergeResolvedFacetFilters,
  resolveFacetHints,
} from '@/lib/webllm/facet-hints';
import type { UnifiedProduct } from '@/types/unified';

function makeProduct(overrides: Partial<UnifiedProduct> = {}): UnifiedProduct {
  return {
    id: 'p1',
    name: 'Test Product',
    price: 10,
    image: '',
    productUrl: '#',
    source: 'walmart',
    ...overrides,
  };
}

const products = [
  makeProduct({
    id: 'a',
    brand: 'Nespresso',
    features: ['Decaffeinated for a smooth finish', 'Vertuo compatible'],
    attributes: { color: 'Black/White', size: '10' },
  }),
  makeProduct({
    id: 'b',
    brand: 'Brew It Boutique',
    features: ['Decaf', 'Full-bodied decaf coffee'],
    attributes: { color: 'White', size: '10.5' },
  }),
  makeProduct({ id: 'c', brand: 'Nespresso', features: ['Dark roast'] }),
];

describe('resolveFacetHints', () => {
  it('turns a brand+product-line hint into the actual brand facet', () => {
    const resolved = resolveFacetHints(products, {
      brands: ['Nespresso Vertuo'],
    });
    expect(resolved.brands).toEqual(['Nespresso']);
  });

  it('matches a feature qualifier against every decaf feature option', () => {
    const resolved = resolveFacetHints(products, {
      requiredFeatures: ['decaf'],
    });
    expect(resolved.features).toHaveLength(3);
    expect(resolved.features).toEqual(
      expect.arrayContaining([
        'Decaffeinated for a smooth finish',
        'Decaf',
        'Full-bodied decaf coffee',
      ])
    );
  });

  it('matches composite colours and exact sizes', () => {
    const resolved = resolveFacetHints(products, {
      color: 'black',
      size: '10',
    });
    expect(resolved.colors).toEqual(['Black/White']);
    expect(resolved.sizes).toEqual(['10']);
  });

  it('drops unmatched hints instead of creating empty-result filters', () => {
    const resolved = resolveFacetHints(products, {
      brands: ['DeLonghi'],
      requiredFeatures: ['stainless steel'],
      color: 'purple',
      size: '99',
    });
    expect(resolved).toEqual({});
  });

  it('extracts hints only from the facet-relevant arguments', () => {
    expect(
      facetHintsFromArguments({
        query: 'nespresso',
        brands: ['Nespresso'],
        required_features: ['decaf'],
        color: 'black',
        size: '10',
        condition: 'new',
        retailers: ['ebay'],
      })
    ).toEqual({
      brands: ['Nespresso'],
      requiredFeatures: ['decaf'],
      color: 'black',
      size: '10',
    });
  });
});

describe('mergeResolvedFacetFilters', () => {
  it('unions resolved values with existing selections without duplicates', () => {
    const merged = mergeResolvedFacetFilters(
      {
        brands: ['Nespresso'],
        features: ['Dark roast'],
        colors: ['white'],
        sizes: ['10'],
        maxPrice: 80,
      },
      {
        brands: ['Nespresso'],
        features: ['Decaf'],
        colors: ['White'],
        sizes: ['10'],
      }
    );
    expect(merged).toEqual({
      brands: ['Nespresso'],
      features: ['Dark roast', 'Decaf'],
      colors: ['white'],
      sizes: ['10'],
      maxPrice: 80,
    });
  });
});
