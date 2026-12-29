import { describe, expect, it } from 'vitest';
import {
  facetHintsFromArguments,
  mergeResolvedFacetFilters,
  parseSpecRangeHint,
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
  makeProduct({ id: 'c', brand: 'Nespresso', features: ['Dark roast', 'Decaf'] }),
];

const btuProducts = [
  makeProduct({
    id: 'btu-1',
    name: 'Ductless Mini Split A',
    specifications: [{ label: 'Cooling Capacity', value: '9000 BTU' }],
  }),
  makeProduct({
    id: 'btu-2',
    name: 'Ductless Mini Split B',
    specifications: [{ label: 'Cooling Capacity', value: '12000 BTU' }],
  }),
  makeProduct({
    id: 'btu-3',
    name: 'Ductless Mini Split C',
    specifications: [{ label: 'Cooling Capacity', value: '18000 BTU' }],
  }),
];

describe('resolveFacetHints', () => {
  it('turns a brand+product-line hint into the actual brand facet', () => {
    const resolved = resolveFacetHints(products, {
      brands: ['Nespresso Vertuo'],
    });
    expect(resolved.brands).toEqual(['Nespresso']);
  });

  it('matches only a feature whose label fits inside the hint', () => {
    const resolved = resolveFacetHints(products, {
      requiredFeatures: ['decaf'],
    });
    // A feature tag must not be selected just because one hint word occurs
    // inside it; only the feature whose whole label is the hint matches.
    expect(resolved.features).toEqual(['Decaf']);
  });

  it('picks concise discovered filters from the query without selecting gas/start lookalikes', () => {
    const snowblowers = [
      makeProduct({
        id: 'gas',
        name: 'Gas Two-Stage Snowblower',
        features: [
          'Two-stage',
          'Electric start',
          '212cc engine',
          'Two-stage snow blower for efficient clearing',
        ],
      }),
      makeProduct({
        id: 'electric',
        name: 'Electric Two-Stage Snowblower',
        features: ['Two-stage', 'Electric'],
      }),
      makeProduct({
        id: 'single',
        name: 'Electric Single-Stage Snowblower',
        features: ['Single-stage', 'Electric'],
      }),
      makeProduct({
        id: 'battery',
        name: 'Battery Two-Stage Snowblower',
        features: ['Two-stage', '56V'],
      }),
    ];
    const resolved = resolveFacetHints(
      snowblowers,
      { requiredFeatures: ['two stage', 'electric'] },
      'two stage electric snowblower'
    );
    expect(resolved.features).toEqual(['Two-stage', 'Electric']);
  });

  it('does not match a composite facet by prefix', () => {
    const productsWithComposite = [
      makeProduct({ id: 'e1', features: ['Electric'] }),
      makeProduct({ id: 'e2', features: ['Electric', 'Electric Snow'] }),
      makeProduct({ id: 't1', features: ['Two-stage', 'Electric Snow'] }),
      makeProduct({ id: 't2', features: ['Two-stage'] }),
    ];
    const resolved = resolveFacetHints(
      productsWithComposite,
      { requiredFeatures: ['two stage', 'electric'] },
      'two stage electric snowblower'
    );
    // "Electric Snow" does not fit the query word "snowblower" (no prefix
    // matching), while the exact facets "Electric" and "Two-stage" do.
    expect(resolved.features).toEqual(['Electric', 'Two-stage']);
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

  it('does not auto-apply a query-word facet that collapses the grid', () => {
    const roofProducts = Array.from({ length: 60 }, (_, index) =>
      makeProduct({
        id: `roof-${index}`,
        name: `Roof Leak Repair Sealant ${index}`,
        features: index < 2 ? ['Roofs'] : ['Waterproof'],
        attributes: {
          color:
            index === 0
              ? 'Black - Ideal for use on asphalt roofs'
              : index % 2
                ? 'White'
                : 'Clear',
        },
      })
    );
    const resolved = resolveFacetHints(
      roofProducts,
      {},
      'Roof Leak Repair Sealant'
    );
    expect(resolved).toEqual({});
  });

  it('turns a numeric comparison hint into a discovered spec range', () => {
    const resolved = resolveFacetHints(btuProducts, {
      requiredFeatures: ['less than 10000 BTU'],
    });
    expect(resolved).toEqual({
      specRanges: {
        'cooling-capacity': { max: 10000, unit: 'BTU' },
      },
    });
  });

  it('parses units and comparators in spec range hints', () => {
    expect(parseSpecRangeHint('less than 10000 BTU')).toEqual({
      max: 10000,
      unit: 'BTU',
    });
    expect(parseSpecRangeHint('at least 20,000 Pa')).toEqual({
      min: 20000,
      unit: 'Pa',
    });
    expect(parseSpecRangeHint('between 16 and 24 inches')).toEqual({
      min: 16,
      max: 24,
      unit: 'in',
    });
    expect(parseSpecRangeHint('wireless')).toBeNull();
  });

  it('drops a numeric hint when the results state no matching unit facet', () => {
    const resolved = resolveFacetHints(products, {
      requiredFeatures: ['less than 10000 BTU'],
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
  it('merges resolved spec ranges without widening the shopper bounds', () => {
    const merged = mergeResolvedFacetFilters(
      { maxPrice: 80, specRanges: { 'cooling-capacity': { min: 6000, max: 15000, unit: 'BTU' } } },
      { specRanges: { 'cooling-capacity': { max: 10000, unit: 'BTU' } } }
    );
    expect(merged.specRanges).toEqual({
      'cooling-capacity': { min: 6000, max: 10000, unit: 'BTU' },
    });
  });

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
