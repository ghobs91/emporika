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
    expect(getFeatureFacets(products)).toEqual([{ value: 'Roller Mop', count: 2 }]);
  });

  it('drops one-off feature tags and tags that repeat a brand or store name', () => {
    const noisy = [
      makeProduct({
        id: 'a',
        brand: 'PowerSmart',
        source: 'shopify',
        sellerName: 'Tractor Supply Company',
        features: ['PowerSmart', 'Tractor Supply Company', 'Steel', 'One Off'],
      }),
      makeProduct({
        id: 'b',
        brand: 'Toro',
        source: 'shopify',
        sellerName: 'Tractor Supply Company',
        features: ['PowerSmart', 'Tractor Supply Company', 'Steel'],
      }),
    ];
    expect(getFeatureFacets(noisy)).toEqual([{ value: 'Steel', count: 2 }]);
  });

  it('caps the feature list to the most common repeated facets', () => {
    const many = Array.from({ length: 30 }, (_, index) => `Feature ${index}`);
    const products = [
      makeProduct({ id: 'a', features: many }),
      makeProduct({ id: 'b', features: many }),
    ];
    const facets = getFeatureFacets(products);
    expect(facets).toHaveLength(24);
    expect(facets.every((facet) => facet.count === 2)).toBe(true);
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

  it('normalizes equivalent feature spellings and treats selected features as alternatives', () => {
    const staged = [
      makeProduct({ id: 'a', features: ['Two-stage', 'Self-Emptying'] }),
      makeProduct({ id: 'b', features: ['2-Stage'] }),
      makeProduct({ id: 'c', features: ['Electric'] }),
    ];
    expect(
      applyProductFilters(staged, {
        features: ['2 Stage', 'Self-Emptying'],
      }).map((p) => p.id)
    ).toEqual(['a', 'b']);
  });

  it('offers only concise feature labels as facets, not pasted product titles', () => {
    const noisy = [
      makeProduct({
        id: 'a',
        features: [
          'Two-stage',
          'Ariens Deluxe 24-in Two-stage Self-propelled Gas Snow Blower',
          'Two-stage snow blower for efficient clearing',
        ],
      }),
      makeProduct({ id: 'b', features: ['Two-stage'] }),
    ];
    expect(getFeatureFacets(noisy)).toEqual([{ value: 'Two-stage', count: 2 }]);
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

  it('states every recognised store that offers a product, not just the cheapest offer', () => {
    // A product merged from a Walmart offer and a Wayfair offer is sold by both;
    // counting only the winning offer hid the merchant this filter is for.
    const merged = makeProduct({
      id: 'merged-1',
      source: 'shopify',
      sellerName: 'Walmart',
      sellerDomain: 'www.walmart.com',
      merchants: [
        { name: 'Walmart', domain: 'www.walmart.com' },
        { name: 'Wayfair', domain: 'www.wayfair.com' },
      ],
    });
    expect(getMerchantFacets([merged])).toEqual([
      { value: 'Walmart', count: 1, domain: 'www.walmart.com' },
      { value: 'Wayfair', count: 1, domain: 'www.wayfair.com' },
    ]);
    expect(applyProductFilters([merged], { merchants: ['Wayfair'] }).map((p) => p.id)).toEqual([
      'merged-1',
    ]);
  });

  it('counts a product once per store even when it lists the same store twice', () => {
    const product = makeProduct({
      id: 'dup-1',
      source: 'shopify',
      sellerName: 'Wayfair',
      merchants: [{ name: 'Wayfair' }, { name: 'wayfair' }],
    });
    expect(getMerchantFacets([product])).toEqual([{ value: 'Wayfair', count: 1 }]);
  });

  it('recognizes a known store whether it spells the ampersand as "and"', () => {
    const facets = getMerchantFacets([
      makeProduct({ id: 'crate-1', source: 'shopify', sellerName: 'Crate and Barrel' }),
      makeProduct({ id: 'crate-2', source: 'shopify', sellerName: 'Crate & Barrel' }),
      makeProduct({ id: 'barnes-1', source: 'shopify', sellerName: 'Barnes & Noble' }),
    ]);
    expect(facets).toEqual([
      { value: 'Crate & Barrel', count: 2 },
      { value: 'Barnes & Noble', count: 1 },
    ]);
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

// ── Specification facets ───────────────────────────────────────────────

describe('specification filters', () => {
  const spec = (label: string, value: string) => ({ label, value });
  const products = [
    makeProduct({
      id: 'round-1',
      specifications: [spec('Shape', 'Round'), spec('Height', '16"')],
    }),
    makeProduct({
      id: 'round-2',
      specifications: [spec('Shape', 'Round'), spec('Height', '18 in')],
    }),
    makeProduct({
      id: 'square-1',
      specifications: [spec('Shape', 'Square'), spec('Height', '40 cm')],
    }),
    makeProduct({ id: 'unknown', specifications: [] }),
  ];

  it('ORs values inside one spec key', () => {
    expect(applyProductFilters(products, { specs: { shape: ['Round'] } }).map((p) => p.id))
      .toEqual(['round-1', 'round-2']);
    expect(
      applyProductFilters(products, { specs: { shape: ['Round', 'Square'] } }).map((p) => p.id)
    ).toEqual(['round-1', 'round-2', 'square-1']);
  });

  it('matches a different spelling of the same value', () => {
    expect(matchesProductFilters(products[0], { specs: { shape: ['round'] } })).toBe(true);
  });

  it('excludes a product that never stated the spec', () => {
    const result = applyProductFilters(products, { specs: { shape: ['Round'] } });
    expect(result.map((p) => p.id)).not.toContain('unknown');
  });

  it('ANDs two different spec keys', () => {
    const result = applyProductFilters(products, {
      specs: { shape: ['Round'] },
      specRanges: { height: { min: 17, max: 20, unit: 'in' } },
    });
    // 18 in matches; 16" is below the bound; 40 cm ≈ 15.75 in is below too.
    expect(result.map((p) => p.id)).toEqual(['round-2']);
  });

  it('applies a numeric bound to the canonical unit', () => {
    const result = applyProductFilters(products, {
      specRanges: { height: { min: 15, max: 16 } },
    });
    // 16" (16) and 40 cm (15.75) qualify; 18 in does not.
    expect(result.map((p) => p.id)).toEqual(['round-1', 'square-1']);
  });

  it('counts each spec key once, however many values it holds', () => {
    expect(
      countActiveFilters({
        specs: { shape: ['Round', 'Square'] },
        specRanges: { height: { min: 12 } },
      })
    ).toBe(2);
    // A range with no bounds narrows nothing, so it is not counted.
    expect(countActiveFilters({ specRanges: { height: {} } })).toBe(0);
  });
});
