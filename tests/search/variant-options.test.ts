// ── Colour and size variant helpers ────────────────────────────────────
// Retailers name the variant axes differently: Shopify options ("Color",
// "Size"), eBay localizedAspects, Walmart attributes and spec text. These
// helpers are the single mapping onto the colour/size axes the filter panel
// and the modal share, and must never confuse "Screen Size" with apparel size.

import { describe, it, expect } from 'vitest';
import {
  axisOfOptionName,
  colorSwatchBackground,
  getProductColorValues,
  getProductSizeValues,
  isLightSwatch,
  matchesVariantFilters,
  normalizeAxisValue,
  sortSizeValues,
} from '@/lib/variant-options';
import { getColorFacets, getSizeFacets, matchesProductFilters } from '@/lib/filters';
import type { UnifiedProduct, UnifiedVariant } from '@/types/unified';

function makeProduct(overrides: Partial<UnifiedProduct> = {}): UnifiedProduct {
  return {
    id: 'p1',
    name: 'Cotton Tee',
    image: 'https://example.com/tee.jpg',
    productUrl: 'https://example.com/p1',
    source: 'shopify',
    ...overrides,
  };
}

function makeVariant(
  id: string,
  options: Array<{ name: string; value: string }>,
  overrides: Partial<UnifiedVariant> = {}
): UnifiedVariant {
  return {
    id,
    source: 'shopify',
    selectedOptions: options,
    availability: 'in_stock',
    ...overrides,
  };
}

describe('axisOfOptionName', () => {
  it('maps colour and size labels to their axes', () => {
    expect(axisOfOptionName('Color')).toBe('color');
    expect(axisOfOptionName('colour')).toBe('color');
    expect(axisOfOptionName('Primary Color')).toBe('color');
    expect(axisOfOptionName('Shade')).toBe('color');
    expect(axisOfOptionName('Size')).toBe('size');
    expect(axisOfOptionName('Clothing Size')).toBe('size');
    expect(axisOfOptionName('Shoe Size (US)')).toBe('size');
  });

  it('ignores non-variant labels such as screen and product size', () => {
    expect(axisOfOptionName('Screen Size')).toBeUndefined();
    expect(axisOfOptionName('Product Size')).toBeUndefined();
    expect(axisOfOptionName('Assembled Product Dimensions')).toBeUndefined();
    expect(axisOfOptionName('Type')).toBeUndefined();
  });
});

describe('variant and attribute values', () => {
  it('reads colours and sizes from variants first', () => {
    const product = makeProduct({
      variants: [
        makeVariant('v1', [{ name: 'Color', value: 'Red' }, { name: 'Size', value: 'M' }]),
        makeVariant('v2', [{ name: 'Colour', value: 'Blue' }, { name: 'Size', value: 'S' }]),
      ],
      attributes: { color: 'Green' },
    });
    expect(getProductColorValues(product)).toEqual(['Red', 'Blue']);
    expect(getProductSizeValues(product)).toEqual(['M', 'S']);
  });

  it('falls back to attributes and specifications when a retailer has no variants', () => {
    const product = makeProduct({
      attributes: { color: 'Navy, Black' },
      specifications: [{ label: 'Size', value: 'XL' }],
    });
    expect(getProductColorValues(product)).toEqual(['Navy', 'Black']);
    expect(getProductSizeValues(product)).toEqual(['XL']);
  });

  it('keeps only the colour itself from descriptive or list-shaped colour specs', () => {
    const descriptive = makeProduct({
      attributes: { color: 'Black - Ideal for use on asphalt roofs' },
    });
    expect(getProductColorValues(descriptive)).toEqual(['Black']);
    expect(matchesVariantFilters(descriptive, ['Black'], undefined)).toBe(true);

    const list = makeProduct({
      specifications: [{ label: 'Color', value: 'White,Black,Transparent color' }],
    });
    expect(getProductColorValues(list)).toEqual(['White', 'Black', 'Transparent']);

    const prose = makeProduct({
      attributes: {
        color:
          'Black - Compatible with flat, metal, and low slope roofs, foundations, gutters, and more.',
      },
    });
    expect(getProductColorValues(prose)).toEqual(['Black']);
  });
});

describe('matchesVariantFilters', () => {
  const shirt = makeProduct({
    variants: [
      makeVariant('v1', [{ name: 'Color', value: 'Red' }, { name: 'Size', value: 'M' }]),
      makeVariant('v2', [{ name: 'Color', value: 'Blue' }, { name: 'Size', value: 'S' }]),
    ],
  });

  it('matches any selected value within an axis, case-insensitively', () => {
    expect(matchesVariantFilters(shirt, ['red'], undefined)).toBe(true);
    expect(matchesVariantFilters(shirt, ['RED', 'Green'], undefined)).toBe(true);
    expect(matchesVariantFilters(shirt, ['Green'], undefined)).toBe(false);
    expect(matchesVariantFilters(shirt, undefined, ['s'])).toBe(true);
    expect(matchesVariantFilters(shirt, undefined, ['L'])).toBe(false);
  });

  it('requires the same variant to satisfy colour and size together', () => {
    expect(matchesVariantFilters(shirt, ['Red'], ['M'])).toBe(true);
    expect(matchesVariantFilters(shirt, ['Red'], ['S'])).toBe(false);
    expect(matchesVariantFilters(shirt, ['Blue'], ['S'])).toBe(true);
  });

  it('falls back to stated attributes/specifications for products without variants', () => {
    const mug = makeProduct({
      attributes: { color: 'Navy' },
      specifications: [{ label: 'Size', value: '12 oz' }],
    });
    expect(matchesVariantFilters(mug, ['navy'], ['12 oz'])).toBe(true);
    expect(matchesVariantFilters(mug, ['navy'], ['16 oz'])).toBe(false);
    expect(matchesVariantFilters(mug, ['red'], undefined)).toBe(false);
  });
});

describe('colour and size facets', () => {
  it('counts distinct values per product, not per variant', () => {
    const products = [
      makeProduct({
        id: 'a',
        variants: [
          makeVariant('a1', [{ name: 'Color', value: 'Red' }, { name: 'Size', value: 'M' }]),
          makeVariant('a2', [{ name: 'Color', value: 'Red' }, { name: 'Size', value: 'L' }]),
        ],
      }),
      makeProduct({
        id: 'b',
        variants: [makeVariant('b1', [{ name: 'Color', value: 'blue' }, { name: 'Size', value: 'S' }])],
      }),
    ];

    expect(getColorFacets(products)).toEqual([
      { value: 'blue', count: 1 },
      { value: 'Red', count: 1 },
    ]);
    expect(getSizeFacets(products).map((facet) => facet.value)).toEqual(['S', 'M', 'L']);
    expect(matchesProductFilters(products[0], { colors: ['red'], sizes: ['M'] })).toBe(true);
    expect(matchesProductFilters(products[0], { colors: ['red'], sizes: ['S'] })).toBe(false);
  });
});

describe('size ordering and swatches', () => {
  it('orders sizes from small to large then numeric', () => {
    expect(sortSizeValues(['XL', 'S', 'M', '2XL', '10', '2', 'XS', 'One Size'])).toEqual([
      'XS',
      'S',
      'M',
      'XL',
      '2XL',
      'One Size',
      '2',
      '10',
    ]);
  });

  it('renders known colours, light colours, split colours and unknown fallbacks', () => {
    expect(colorSwatchBackground('Red')).toBe('#dc2626');
    expect(colorSwatchBackground('Black/White')).toContain('linear-gradient');
    expect(colorSwatchBackground('Mystery')).toContain('repeating-linear-gradient');
    expect(colorSwatchBackground('Transparent')).toContain('repeating-conic-gradient');
    expect(isLightSwatch('White')).toBe(true);
    expect(isLightSwatch('Black')).toBe(false);
    expect(normalizeAxisValue('  Dark   Blue ')).toBe('dark blue');
  });
});
