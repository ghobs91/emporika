// ── Facet filter tests ──────────────────────────────────────────────────

import { describe, it, expect } from 'vitest';
import {
  applyProductFilters,
  matchesProductFilters,
  getCategoryFacets,
  getBrandFacets,
  getConditionFacets,
  getFeatureFacets,
  getMerchantFacets,
  countActiveFilters,
} from '@/lib/filters';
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

describe('applyProductFilters facets', () => {
  it('keeps only products in the selected category', () => {
    const products = [
      makeProduct({ id: 'a', category: 'Laptops' }),
      makeProduct({ id: 'b', category: 'Tablets' }),
      makeProduct({ id: 'c' }),
    ];
    const result = applyProductFilters(products, { categories: ['Laptops'] });
    expect(result.map((p) => p.id)).toEqual(['a']);
  });

  it('matches any of multiple selected categories', () => {
    const products = [
      makeProduct({ id: 'a', category: 'Laptops' }),
      makeProduct({ id: 'b', category: 'Tablets' }),
      makeProduct({ id: 'c', category: 'Monitors' }),
    ];
    const result = applyProductFilters(products, { categories: ['Laptops', 'Tablets'] });
    expect(result.map((p) => p.id)).toEqual(['a', 'b']);
  });

  it('filters by brand', () => {
    const products = [
      makeProduct({ id: 'a', brand: 'Sony' }),
      makeProduct({ id: 'b', brand: 'Bose' }),
      makeProduct({ id: 'c' }),
    ];
    const result = applyProductFilters(products, { brands: ['Sony'] });
    expect(result.map((p) => p.id)).toEqual(['a']);
  });

  it('filters by condition', () => {
    const products = [
      makeProduct({ id: 'a', condition: 'new' }),
      makeProduct({ id: 'b', condition: 'used' }),
      makeProduct({ id: 'c', condition: 'refurbished' }),
    ];
    const result = applyProductFilters(products, { conditions: ['used', 'refurbished'] });
    expect(result.map((p) => p.id)).toEqual(['b', 'c']);
  });

  it('combines facets with AND semantics', () => {
    const products = [
      makeProduct({ id: 'a', brand: 'Sony', condition: 'new' }),
      makeProduct({ id: 'b', brand: 'Sony', condition: 'used' }),
      makeProduct({ id: 'c', brand: 'Bose', condition: 'new' }),
    ];
    const result = applyProductFilters(products, {
      brands: ['Sony'],
      conditions: ['new'],
    });
    expect(result.map((p) => p.id)).toEqual(['a']);
  });

  it('does not filter when a facet has no selections', () => {
    const products = [makeProduct({ id: 'a' }), makeProduct({ id: 'b' })];
    expect(applyProductFilters(products, { categories: [] })).toHaveLength(2);
  });

  it('exposes the same predicate used by applyProductFilters', () => {
    expect(matchesProductFilters(makeProduct({ brand: 'Sony' }), { brands: ['Sony'] })).toBe(true);
    expect(matchesProductFilters(makeProduct({ brand: 'Bose' }), { brands: ['Sony'] })).toBe(false);
  });
});

describe('facet counts', () => {
  it('counts categories and orders most common first', () => {
    const products = [
      makeProduct({ id: 'a', category: 'Laptops' }),
      makeProduct({ id: 'b', category: 'Laptops' }),
      makeProduct({ id: 'c', category: 'Tablets' }),
      makeProduct({ id: 'd' }),
    ];
    expect(getCategoryFacets(products)).toEqual([
      { value: 'Laptops', count: 2 },
      { value: 'Tablets', count: 1 },
    ]);
  });

  it('counts brands and conditions, skipping missing values', () => {
    const products = [
      makeProduct({ id: 'a', brand: 'Sony', condition: 'new' }),
      makeProduct({ id: 'b', brand: 'Sony', condition: 'used' }),
      makeProduct({ id: 'c', condition: 'new' }),
    ];
    expect(getBrandFacets(products)).toEqual([{ value: 'Sony', count: 2 }]);
    expect(getConditionFacets(products)).toEqual([
      { value: 'new', count: 2 },
      { value: 'used', count: 1 },
    ]);
  });
});

describe('feature facets', () => {
  const products = [
    makeProduct({ id: 'a', features: ['Roller Mop', 'Self-Emptying', 'Roller Mop'] }),
    makeProduct({ id: 'b', features: ['Roller Mop'] }),
    makeProduct({ id: 'c' }),
  ];

  it('counts each feature once per product, most common first', () => {
    expect(getFeatureFacets(products)).toEqual([
      { value: 'Roller Mop', count: 2 },
      { value: 'Self-Emptying', count: 1 },
    ]);
  });

  it('filters on a feature a payload stated, excluding products without one', () => {
    expect(applyProductFilters(products, { features: ['Roller Mop'] }).map((p) => p.id)).toEqual([
      'a',
      'b',
    ]);
    expect(applyProductFilters(products, { features: ['Self-Emptying'] }).map((p) => p.id)).toEqual([
      'a',
    ]);
  });

  it('counts the feature filter as active', () => {
    expect(countActiveFilters({ features: ['Roller Mop'] })).toBe(1);
  });
});

describe('merchant facets (Shopify external stores)', () => {
  const products = [
    makeProduct({ id: 'target-1', source: 'shopify', sellerName: 'Target' }),
    makeProduct({ id: 'target-2', source: 'shopify', sellerName: 'Target' }),
    makeProduct({ id: 'shopify-native', source: 'shopify' }),
    makeProduct({ id: 'walmart-1', source: 'walmart', sellerName: 'Target' }),
    // Recognised retail names, in the spellings Shopify reports.
    makeProduct({ id: 'lowes-1', source: 'shopify', sellerName: "Lowe's" }),
    makeProduct({ id: 'depot-1', source: 'shopify', sellerName: 'The Home Depot' }),
    makeProduct({ id: 'wayfair-1', source: 'shopify', sellerName: 'Wayfair' }),
    // One-off merchants are not stores a shopper knows.
    makeProduct({ id: 'junk-1', source: 'shopify', sellerName: 'shopabunda' }),
    makeProduct({ id: 'junk-2', source: 'shopify', sellerName: 'PawsDrift' }),
  ];

  it('states a recognised store for a Shopify result, and never one for another retailer', () => {
    expect(getMerchantFacets(products)).toEqual([
      { value: 'Target', count: 2 },
      { value: 'Home Depot', count: 1 },
      { value: "Lowe's", count: 1 },
      { value: 'Wayfair', count: 1 },
    ]);
  });

  it('leaves one-off merchants out of the Stores filter', () => {
    const names = getMerchantFacets(products).map((facet) => facet.value);
    expect(names).not.toContain('shopabunda');
    expect(names).not.toContain('PawsDrift');
  });

  it('narrows to the selected store', () => {
    expect(applyProductFilters(products, { merchants: ['Target'] }).map((p) => p.id)).toEqual([
      'target-1',
      'target-2',
    ]);
  });

  it('counts the merchant filter as active', () => {
    expect(countActiveFilters({ merchants: ['Target'] })).toBe(1);
  });

  it('carries the storefront the merchant icon is served from', () => {
    const facets = getMerchantFacets([
      makeProduct({
        id: 'depot-1',
        source: 'shopify',
        sellerName: 'The Home Depot',
        sellerDomain: 'www.homedepot.com',
      }),
      makeProduct({ id: 'depot-2', source: 'shopify', sellerName: 'Home Depot' }),
    ]);
    expect(facets).toEqual([
      { value: 'Home Depot', count: 2, domain: 'www.homedepot.com' },
    ]);
  });
});
