// ── Specification facets ───────────────────────────────────────────────
// Retailer payloads state properties ("Shape: Round", "Height: 16""), and the
// panel offers the ones that can narrow the result set: values at least two
// listings share, and numeric dimensions as a min/max bound in one canonical
// unit. Everything that cannot narrow anything stays out.

import { describe, it, expect } from 'vitest';
import {
  formatSpecRange,
  getSpecFacets,
  matchesSpecRange,
  matchesSpecValues,
  normalizeSpecValue,
  parseDimensions,
  parseSpecNumber,
  specKeyLabel,
  specKeyOf,
  specNumberFor,
  specValueFor,
  specificationAxes,
} from '@/lib/spec-facets';
import type { UnifiedProduct } from '@/types/unified';

let nextId = 0;

function makeProduct(
  specs: Record<string, string>,
  overrides: Partial<UnifiedProduct> = {}
): UnifiedProduct {
  nextId += 1;
  return {
    id: `p${nextId}`,
    name: 'Test Product',
    price: 10,
    image: '',
    productUrl: '#',
    source: 'walmart',
    specifications: Object.entries(specs).map(([label, value]) => ({ label, value })),
    attributes: Object.fromEntries(
      Object.entries(specs).map(([label, value]) => [specKeyOf(label), value])
    ),
    ...overrides,
  };
}

describe('specKeyOf / normalizeSpecValue', () => {
  it('slugs a label the way the attribute map does', () => {
    expect(specKeyOf('Diameter of Tabletop')).toBe('diameter-of-tabletop');
    expect(specKeyOf('POLISHED  SURFACE FINISH')).toBe('polished-surface-finish');
  });

  it('merges the plural spellings retailers disagree about', () => {
    expect(specKeyOf('Materials')).toBe(specKeyOf('Material'));
    expect(specKeyOf('Product Color')).toBe(specKeyOf('Color'));
  });

  it('treats case, spacing, trailing dots and primes as the same value', () => {
    expect(normalizeSpecValue('  24″ ')).toBe(normalizeSpecValue('24"'));
    expect(normalizeSpecValue('Round.')).toBe(normalizeSpecValue('round'));
  });

  it('title-cases a shouted label for display', () => {
    expect(specKeyLabel('polished-surface-finish')).toBe('Polished Surface Finish');
    expect(specKeyLabel('diameter-of-tabletop')).toBe('Diameter of Tabletop');
  });
});

describe('parseSpecNumber', () => {
  it('reads a single measurement and its unit', () => {
    expect(parseSpecNumber('16"')).toMatchObject({ value: 16, family: 'length', canonical: 16 });
    expect(parseSpecNumber('24 in')).toMatchObject({ canonical: 24 });
    expect(parseSpecNumber('~250 lbs')).toMatchObject({ canonical: 250, family: 'weight' });
  });

  it('refuses a value that only starts with a number', () => {
    expect(parseSpecNumber('75 lbs including packaging')).toBeNull();
  });

  it('converts a metric measurement into the canonical unit', () => {
    expect(parseSpecNumber('40 cm')?.canonical).toBeCloseTo(15.748, 2);
    expect(parseSpecNumber('2 kg')?.canonical).toBeCloseTo(4.409, 2);
  });

  it('prefers the measurement over a parenthesised conversion', () => {
    expect(parseSpecNumber('24" (610mm)')?.canonical).toBe(24);
  });

  it('refuses a composite size, which is three numbers in one string', () => {
    expect(parseSpecNumber('35" W x 35" D x 16" H')).toBeNull();
    expect(parseSpecNumber('13.5 H x 31.5 W x 15.75 D')).toBeNull();
  });

  it('reads a bare number as a count, not a dimension', () => {
    expect(parseSpecNumber('3')).toMatchObject({ value: 3, family: 'count', canonical: 3 });
  });

  it('reads a thousands separator and a unit it has no table for', () => {
    // The shape a vacuum listing writes suction power in: the number is
    // grouped, the unit is Pascal, and neither has a place in the table above.
    expect(parseSpecNumber('15,000 Pa')).toMatchObject({
      value: 15000,
      family: 'unit:pa',
      canonical: 15000,
      unit: 'Pa',
    });
    expect(parseSpecNumber('2000Pa')).toMatchObject({ canonical: 2000, family: 'unit:pa' });
    expect(parseSpecNumber('20,000Pa')?.canonical).toBe(20000);
    // A rate and a two-word unit are one token each, not prose.
    expect(parseSpecNumber('1.5 gal/min')?.unit).toBe('gal/min');
    expect(parseSpecNumber('12 sq ft')?.unit).toBe('sq ft');
    // Prose after the number is still refused.
    expect(parseSpecNumber('2 including packaging')).toBeNull();
  });

  it('takes the measurement and ignores the bullets a retailer appends', () => {
    // Walmart and eBay both state the number and then the feature list inside
    // the same "Suction Power" spec value.
    expect(parseSpecNumber('18500Pa - Includes main and side brushes - Compatible with app control')).toMatchObject({
      canonical: 18500,
      unit: 'Pa',
    });
    expect(parseSpecNumber('up to 30,000Pa - Self-cleaning OZMO Roller 3.0 - Auto-empty')).toMatchObject({
      canonical: 30000,
      unit: 'Pa',
    });
    // The tail is not a unit, so an unquantified value stays refused.
    expect(parseSpecNumber('10x stronger than standard vacuums - Compatible with Alexa')).toBeNull();
    expect(parseSpecNumber('2-in-1 sweeping and mopping')).toBeNull();
  });

  it('reads through a qualifier and merges the same unit written two ways', () => {
    // Both shapes a vacuum listing uses: "Up to 6000 Pa" states a number, and
    // "10,000Pascal" is the same unit as "Pa".
    expect(parseSpecNumber('Up to 6000 Pa')).toMatchObject({ canonical: 6000, unit: 'Pa' });
    expect(parseSpecNumber('10,000Pascal')).toMatchObject({ family: 'unit:pa', unit: 'Pa' });
    expect(parseSpecNumber('at least 2 hours')?.unit).toBe('hr');
  });
});

describe('parseDimensions', () => {
  it('splits a labelled size block into its axes', () => {
    // The exact shape the bug report showed: one text block under
    // "Dimensions", three axes inside it, prose after the measurements.
    expect(
      parseDimensions(
        '24" H x 10" W x 13.75" D - Built-in power cord with on/off switch, no batteries needed. - Available in multiple sizes for versatile placement.'
      )
    ).toEqual({ height: 24, width: 10, depth: 13.75 });
  });

  it('reads the axis letter in either order and without quotes', () => {
    expect(parseDimensions('16 x 24 x 36 in')).toBeNull();
    expect(parseDimensions('24H x 10W x 13.75D')).toEqual({ height: 24, width: 10, depth: 13.75 });
    expect(parseDimensions('24" H x 10" W x 13.75" D')).toEqual({
      height: 24,
      width: 10,
      depth: 13.75,
    });
  });

  it('applies a unit stated once to every axis', () => {
    expect(parseDimensions('35 W x 30 D x 16 H')).toEqual({ width: 35, depth: 30, height: 16 });
    expect(parseDimensions('60 x 30 x 24 cm')).toBeNull();
  });

  it('converts metric components into inches', () => {
    const axes = parseDimensions('60 cm H x 30 cm W x 24 cm D');
    expect(axes?.height).toBeCloseTo(23.622, 2);
    expect(axes?.width).toBeCloseTo(11.811, 2);
    expect(axes?.depth).toBeCloseTo(9.449, 2);
  });

  it('uses the order the label declares when the values are unlabelled', () => {
    expect(parseDimensions('35 x 35 x 16 in', 'Assembled Product Dimensions (L x W x H)')).toEqual({
      length: 35,
      width: 35,
      height: 16,
    });
  });

  it('refuses to guess an unlabelled axis', () => {
    expect(parseDimensions('35 x 35 x 16 in')).toBeNull();
    expect(parseDimensions('24" H')).toBeNull();
    expect(parseDimensions('Queen')).toBeNull();
  });
});

describe('specificationAxes', () => {
  it('mines the axes out of a composite size spec', () => {
    const product = makeProduct({ Dimensions: '24" H x 10" W x 13.75" D' });
    expect(specificationAxes(product)).toEqual({ height: 24, width: 10, depth: 13.75 });
  });

  it('lets a stated axis win over the same axis inside the size block', () => {
    const product = makeProduct({ Height: '18 in', Dimensions: '24" H x 10" W x 13.75" D' });
    expect(specNumberFor(product, 'height')).toBe(18);
    // The axes with no spec of their own still come from the block.
    expect(specNumberFor(product, 'width')).toBe(10);
  });

  it('filters a product that only states a size block', () => {
    const compact = makeProduct({ Dimensions: '12" H x 10" W x 12" D' });
    const tall = makeProduct({ Dimensions: '24" H x 10" W x 13.75" D' });
    expect(matchesSpecRange(compact, 'height', { max: 20 })).toBe(true);
    expect(matchesSpecRange(tall, 'height', { max: 20 })).toBe(false);
    // A product with no dimensions at all never matches a bounds filter.
    expect(matchesSpecRange(makeProduct({ Material: 'Marble' }), 'height', { max: 20 })).toBe(
      false
    );
  });
});

describe('getSpecFacets', () => {
  it('offers the values at least two listings share', () => {
    const products = [
      makeProduct({ Shape: 'Round' }),
      makeProduct({ Shape: 'Round' }),
      makeProduct({ Shape: 'round' }),
      makeProduct({ Shape: 'Rectangular' }),
      makeProduct({ Shape: 'Rectangular' }),
      // A one-off spelling of the same fact is not an option: it removes
      // nothing another option does not already remove.
      makeProduct({ Shape: 'Round - Suitable for living rooms' }),
    ];
    const [facet] = getSpecFacets(products);
    expect(facet).toMatchObject({ key: 'shape', label: 'Shape', kind: 'values' });
    expect(facet.values).toEqual([
      { value: 'Round', count: 3 },
      { value: 'Rectangular', count: 2 },
    ]);
  });

  it('drops a spec only one listing states', () => {
    const products = [
      makeProduct({ Finish: 'Gold' }),
      makeProduct({ Shape: 'Round' }),
      makeProduct({ Shape: 'Round' }),
      makeProduct({ Shape: 'Square' }),
      makeProduct({ Shape: 'Square' }),
    ];
    expect(getSpecFacets(products).map((facet) => facet.key)).toEqual(['shape']);
  });

  it('offers a numeric dimension as a range in one canonical unit', () => {
    const products = [
      makeProduct({ Height: '16"' }),
      makeProduct({ Height: '16 in' }),
      makeProduct({ Height: '45 cm' }),
    ];
    const [facet] = getSpecFacets(products);
    expect(facet).toMatchObject({ key: 'height', kind: 'range', range: { unit: 'in' } });
    expect(facet.range?.min).toBeCloseTo(16, 3);
    expect(facet.range?.max).toBeCloseTo(17.717, 2);
    // Bounds are raw, so the listing that produced the minimum still passes.
    expect(matchesSpecRange(products[0], 'height', facet.range!)).toBe(true);
  });

  it('does not build a range from composite dimension strings', () => {
    const products = [
      makeProduct({ Dimensions: '35" W x 35" D x 16" H' }),
      makeProduct({ Dimensions: '30" W x 30" D x 18" H' }),
      makeProduct({ Dimensions: '40" W x 40" D x 12" H' }),
    ];
    // "35 W x 35 D x 16 H" is three numbers: no single bound describes it.
    expect(getSpecFacets(products).map((facet) => facet.key)).not.toContain('dimensions');
    // Its labelled axes are filterable dimensions of their own.
    expect(getSpecFacets(products).map((facet) => facet.key)).toEqual([
      'height',
      'width',
      'depth',
    ]);
  });

  it('does not turn mixed dimensions into a range', () => {
    const products = [
      makeProduct({ Dimension: '12"' }),
      makeProduct({ Dimension: '3 lb' }),
      makeProduct({ Dimension: '18 in' }),
    ];
    // Different families cannot share bounds, and no value repeats, so no facet.
    expect(getSpecFacets(products)).toEqual([]);
  });

  it('offers a range for a quantifiable property whose unit it does not know', () => {
    const products = [
      makeProduct({ 'Suction Power': '15,000 Pa' }),
      makeProduct({ 'Suction Power': '20,000 Pa' }),
      makeProduct({ 'Suction Power': '30000Pa' }),
      makeProduct({ 'Suction Power': '2000Pa' }),
    ];
    const [facet] = getSpecFacets(products);
    expect(facet).toMatchObject({
      key: 'suction-power',
      label: 'Suction Power',
      kind: 'range',
      range: { min: 2000, max: 30000, unit: 'Pa' },
    });
    // "at least 20,000 Pa" keeps the 30,000 Pa listing and drops the rest.
    expect(matchesSpecRange(products[0], 'suction-power', { min: 20000, unit: 'Pa' })).toBe(false);
    expect(matchesSpecRange(products[2], 'suction-power', { min: 20000, unit: 'Pa' })).toBe(true);
    expect(specNumberFor(products[1], 'suction-power')).toBe(20000);
  });

  it('lets bare numbers join the one unit the key states', () => {
    const products = [
      makeProduct({ 'Suction Power': '15,000 Pa' }),
      makeProduct({ 'Suction Power': '15000' }),
      makeProduct({ 'Suction Power': '25,000 Pa' }),
    ];
    const [facet] = getSpecFacets(products);
    expect(facet).toMatchObject({ kind: 'range', range: { min: 15000, max: 25000, unit: 'Pa' } });
  });

  it('never merges two stated units into one bound', () => {
    // 8 kPa is 8,000 Pa; without a conversion the numbers are not comparable,
    // so the property is offered as values (or not at all), never as a range.
    const products = [
      makeProduct({ 'Suction Power': '15,000 Pa' }),
      makeProduct({ 'Suction Power': '8 kPa' }),
      makeProduct({ 'Suction Power': '20,000 Pa' }),
    ];
    const facet = getSpecFacets(products).find((entry) => entry.key === 'suction-power');
    expect(facet?.kind).not.toBe('range');
  });

  it('builds one range when the same unit is spelled differently', () => {
    const products = [
      makeProduct({ 'Suction power': '2000 Pa' }),
      makeProduct({ 'Suction Power': '10,000Pascal' }),
      makeProduct({ 'Suction Power': 'Up to 22,000Pa' }),
    ];
    const [facet] = getSpecFacets(products);
    expect(facet).toMatchObject({
      key: 'suction-power',
      kind: 'range',
      range: { min: 2000, max: 22000, unit: 'Pa' },
    });
    expect(matchesSpecRange(products[2], 'suction-power', { min: 20000, unit: 'Pa' })).toBe(true);
    expect(matchesSpecRange(products[0], 'suction-power', { min: 20000, unit: 'Pa' })).toBe(false);
  });

  it('keeps identifier and already-faceted keys out of the panel', () => {
    const products = [
      makeProduct({ UPC: '012345', Brand: 'Sony', Condition: 'New' }),
      makeProduct({ UPC: '067890', Brand: 'Sony', Condition: 'New' }),
    ];
    expect(getSpecFacets(products)).toEqual([]);
  });

  it('rejects sentence values and heading artefacts', () => {
    const products = [
      makeProduct({ 'Hidden Ample Storage Space': 'This coffee table has a unique design.' }),
      makeProduct({ 'Hidden Ample Storage Space': 'This coffee table has a unique design.' }),
      makeProduct({ Safavieh: 'Collection' }),
      makeProduct({ Safavieh: 'Collection' }),
    ];
    expect(getSpecFacets(products)).toEqual([]);
  });

  it('requires two distinct values before offering a facet', () => {
    const products = [
      makeProduct({ Assembly: 'Yes' }),
      makeProduct({ Assembly: 'Yes' }),
      makeProduct({ Assembly: 'Yes' }),
    ];
    expect(getSpecFacets(products)).toEqual([]);
  });

  it('merges labels that mean the same thing', () => {
    const products = [
      makeProduct({ Material: 'Marble' }),
      makeProduct({ Materials: 'Marble' }),
      makeProduct({ Material: 'Wood' }),
      makeProduct({ Materials: 'Wood' }),
    ];
    const [facet] = getSpecFacets(products);
    expect(facet.key).toBe('material');
    expect(facet.values).toEqual([
      { value: 'Marble', count: 2 },
      { value: 'Wood', count: 2 },
    ]);
  });

  it('leads with the specs that describe the most listings', () => {
    const products = [
      makeProduct({ Shape: 'Round', Style: 'Modern' }),
      makeProduct({ Shape: 'Round', Style: 'Modern' }),
      makeProduct({ Shape: 'Square', Style: 'Rustic' }),
      makeProduct({ Shape: 'Square', Style: 'Rustic' }),
      makeProduct({ Shape: 'Round' }),
    ];
    const facets = getSpecFacets(products);
    // Shape describes 5 listings, style 4.
    expect(facets.map((facet) => facet.key)).toEqual(['shape', 'style']);
  });

  it('reads attributes when a product arrived without a spec list', () => {
    const bare = (id: string, shape: string): UnifiedProduct => ({
      id,
      name: 'Table',
      image: '',
      productUrl: '#',
      source: 'shopify',
      attributes: { shape },
    });
    const [facet] = getSpecFacets([
      bare('a', 'Round'),
      bare('b', 'Round'),
      bare('c', 'Square'),
      bare('d', 'Square'),
    ]);
    expect(facet.values.map((value) => value.value)).toEqual(['Round', 'Square']);
  });
});

describe('spec matching', () => {
  const product = makeProduct({ Shape: 'Round', Height: '40 cm' });

  it('reads a stated value and its number in canonical units', () => {
    expect(specValueFor(product, 'shape')).toBe('Round');
    expect(specNumberFor(product, 'height')).toBeCloseTo(15.748, 2);
  });

  it('ORs values inside one key', () => {
    expect(matchesSpecValues(product, 'shape', ['Round'])).toBe(true);
    expect(matchesSpecValues(product, 'shape', ['Square', 'round'])).toBe(true);
    expect(matchesSpecValues(product, 'shape', ['Square'])).toBe(false);
  });

  it('excludes a product that never stated the spec', () => {
    expect(matchesSpecValues(makeProduct({}), 'shape', ['Round'])).toBe(false);
    expect(matchesSpecRange(makeProduct({}), 'height', { min: 1 })).toBe(false);
  });

  it('applies both bounds to a converted measurement', () => {
    expect(matchesSpecRange(product, 'height', { min: 15, max: 16 })).toBe(true);
    expect(matchesSpecRange(product, 'height', { min: 16 })).toBe(false);
    expect(matchesSpecRange(product, 'height', { max: 15 })).toBe(false);
  });
});

describe('formatSpecRange', () => {
  it('states each bound shape with its unit', () => {
    expect(formatSpecRange({ min: 12, max: 36, unit: 'in' })).toBe('12–36 in');
    expect(formatSpecRange({ min: 12, unit: 'in' })).toBe('≥ 12 in');
    expect(formatSpecRange({ max: 36, unit: 'in' })).toBe('≤ 36 in');
    expect(formatSpecRange({})).toBe('');
  });
});
