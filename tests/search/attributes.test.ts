// ── Product attribute extraction tests ─────────────────────────────────

import { describe, it, expect } from 'vitest';
import { withProductAttributes } from '@/types/unified';
import {
  decodeHtmlEntities,
  descriptionToText,
  extractProductAttributes,
  parseSpecifications,
  resolveProductBrand,
} from '@/search/attributes';

const WALMART_DESCRIPTION = [
  '<b>Brand</b>: Roborock',
  '<b>Model</b>: Qrevo Curv',
  '<b>Mop Type</b>: Roller',
  '<b>Features</b>: Self-emptying, Mop washing, App control',
  '<b>Assembled Product Dimensions (L x W x H)</b>: 13.5 x 13.9 x 4.3 Inches',
].join('<br>');

describe('HTML description handling', () => {
  it('decodes the entities retailers actually emit', () => {
    expect(decodeHtmlEntities('Roborock&#39;s Qrevo &amp; Mop &quot;Plus&quot; &nbsp;')).toBe(
      "Roborock's Qrevo & Mop \"Plus\"  "
    );
    expect(decodeHtmlEntities('Caf&eacute;')).toBe('Caf&eacute;');
    expect(decodeHtmlEntities('5 &#x2605;')).toBe('5 ★');
  });

  it('turns block markup into lines and strips tags', () => {
    const text = descriptionToText('<p>Roborock Qrevo.</p><ul><li>Roller mop</li></ul>');
    expect(text).toBe('Roborock Qrevo.\n• Roller mop');
  });

  it('returns undefined for an empty description', () => {
    expect(descriptionToText('')).toBeUndefined();
    expect(descriptionToText(undefined)).toBeUndefined();
  });
});

describe('Specifications', () => {
  it('parses the label/value block Walmart puts in shortDescription', () => {
    const specs = parseSpecifications(descriptionToText(WALMART_DESCRIPTION));
    // "Features" is the container of the tags below, not a spec itself.
    expect(specs.map((spec) => spec.label)).toEqual([
      'Brand',
      'Model',
      'Mop Type',
      'Assembled Product Dimensions (L x W x H)',
    ]);
    expect(specs.find((spec) => spec.label === 'Mop Type')?.value).toBe('Roller');
  });

  it('keeps the first value when a label is repeated', () => {
    const specs = parseSpecifications('Brand: Roborock\nBrand: Not Roborock');
    expect(specs).toHaveLength(1);
    expect(specs[0].value).toBe('Roborock');
  });

  it('does not treat prose sentences as specs', () => {
    const prose =
      'This vacuum cleaner features a large dust bin: 1 liter, and a washable filter: easy to clean.';
    const specs = parseSpecifications(prose);
    expect(specs).toHaveLength(0);
  });

  it('lets provider-supplied specs win over text', () => {
    const specs = parseSpecifications('Color: White', [{ label: 'Color', value: 'Black' }]);
    expect(specs).toEqual([{ label: 'Color', value: 'Black' }]);
  });
});

describe('Brand resolution', () => {
  it('uses the retailer brand field first', () => {
    const extracted = extractProductAttributes({
      title: 'Qrevo Curv Robot Vacuum',
      brand: 'Roborock',
      description: '<b>Brand</b>: Somebody Else',
    });
    expect(extracted.brand).toBe('Roborock');
  });

  it('falls back to an explicit Brand spec', () => {
    const extracted = extractProductAttributes({
      title: 'Qrevo Curv Robot Vacuum',
      description: '<b>Brand</b>: Roborock',
    });
    expect(extracted.brand).toBe('Roborock');
    expect(extracted.attributes.brand).toBe('Roborock');
  });

  it('accepts a known brand that opens the title, preserving its casing', () => {
    expect(resolveProductBrand({ title: 'Roborock Qrevo Curv Robot Vacuum' })).toBe(
      'Roborock'
    );
    expect(resolveProductBrand({ title: 'Instant Pot Duo 6 Quart' })).toBe('Instant Pot');
    expect(resolveProductBrand({ title: 'Restored Apple iPhone 15 Pro' })).toBe('Apple');
  });

  it('does not take a brand mentioned for compatibility', () => {
    expect(
      resolveProductBrand({ title: 'Replacement Filter for Roborock Qrevo' })
    ).toBeUndefined();
  });

  it('never promotes an unrecognised first word to a brand', () => {
    expect(resolveProductBrand({ title: 'Waterproof Robotic Vacuum Cleaner' })).toBeUndefined();
    expect(resolveProductBrand({ title: 'Unbranded Qrevo Clone' })).toBeUndefined();
  });

  it('rejects placeholder brand values', () => {
    expect(resolveProductBrand({ title: 'Mop', brand: 'Unknown' })).toBeUndefined();
    expect(resolveProductBrand({ title: 'Mop', brand: 'N/A' })).toBeUndefined();
  });
});

describe('extractProductAttributes', () => {
  it('labels the product brand and its properties from the description', () => {
    const extracted = extractProductAttributes({
      title: 'Roborock Qrevo Curv Robot Vacuum and Mop',
      description: WALMART_DESCRIPTION,
    });

    expect(extracted.brand).toBe('Roborock');
    expect(extracted.attributes).toMatchObject({
      brand: 'Roborock',
      model: 'Qrevo Curv',
      'mop-type': 'Roller',
    });
    // The property itself is a feature, and the named form too.
    expect(extracted.features).toEqual(
      expect.arrayContaining(['Roller', 'Roller Mop', 'Self-emptying', 'Mop washing', 'App control'])
    );
    // Dimensions are a spec, never a feature tag.
    expect(extracted.features.join(' ')).not.toContain('13.5');
  });

  it('mines feature bullets when no labelled specs exist', () => {
    const extracted = extractProductAttributes({
      title: 'Roborock Qrevo Robot Vacuum',
      description: '• Self-emptying base • Roller mop • 180 min runtime',
    });
    expect(extracted.specifications).toEqual([]);
    expect(extracted.features).toEqual([
      'Self-emptying base',
      'Roller mop',
      '180 min runtime',
    ]);
  });

  it('mines the bullet list Best Buy and Shopify publish', () => {
    // Verbatim shape from a live /api/search response.
    const description =
      'The Roborock Qrevo Series Robot Vacuum and Mop is an automated cleaning system. ' +
      'Key Features: - Advanced cleaning technology for efficient performance ' +
      '- Powerful 10,000Pa suction for deep cleaning - Anti-tangle brush for smooth operation ' +
      '- Self-emptying base Technical Details: Weight: 8 lb';

    const extracted = extractProductAttributes({
      title: 'Roborock Qrevo Series Robot Vacuum & Mop',
      description,
    });

    expect(extracted.features).toEqual([
      'Advanced cleaning technology for efficient performance',
      'Powerful 10,000Pa suction for deep cleaning',
      'Anti-tangle brush for smooth operation',
      'Self-emptying base',
    ]);
  });

  it('rejects marketing headings that look like specs', () => {
    // Also verbatim: Walmart ships section headings with paragraph values.
    const description =
      'Roborock Q10 X5+ Robot Vacuum and Mop The Roborock Q10 X5+ boasts impressive suction. ' +
      'Designed for Homes with Pets and Kids: The Dual Anti-Tangle System keeps hair from ' +
      'wrapping around the brushes — less mess, fewer clogs, and no need to stop and clean. ' +
      'Mops and Vacuums in One Simple Step: Save time in a single pass, vacuum and mop together.';

    const extracted = extractProductAttributes({
      title: 'Roborock Q10 X5+ Robot Vacuum and Mop',
      description,
    });

    expect(extracted.specifications).toEqual([]);
    expect(extracted.features).toEqual([]);
  });

  it('drops the half-sentence left by the description length cap', () => {
    const padding = 'Intro prose about the product. '.repeat(40);
    const description =
      `${padding}\nKey features: - Powerful suction for deep cleaning - Self-emptying base` +
      `${' - Extra item name here'.repeat(20)} - Truncated wor`;

    const extracted = extractProductAttributes({ title: 'Robot Vacuum', description });

    expect(extracted.features).toEqual(
      expect.arrayContaining(['Powerful suction for deep cleaning', 'Self-emptying base'])
    );
    expect(extracted.features.join(' ')).not.toContain('Truncated');
  });

  it('parses a technical-spec list written with dash separators', () => {
    // Verbatim shape from a live Shopify listing description.
    const description =
      'Key features: - 8,000Pa suction for deep cleaning - Combines vacuuming and mopping functions ' +
      'Technical specifications: - Brand: roborock - Model: Q7 L5 - Product type: Robot vacuum and mop combo ' +
      '- Suction power: 8,000Pa - Cleaning modes: Vacuuming and mopping';

    const extracted = extractProductAttributes({ title: 'Roborock Q7 L5', description });

    expect(extracted.brand).toBe('Roborock');
    // The brand resolves from the spec but is not repeated in the spec grid.
    expect(extracted.specifications).toEqual([
      { label: 'Model', value: 'Q7 L5' },
      { label: 'Product type', value: 'Robot vacuum and mop combo' },
      { label: 'Suction power', value: '8,000Pa' },
      { label: 'Cleaning modes', value: 'Vacuuming and mopping' },
    ]);
    expect(extracted.attributes).toMatchObject({
      brand: 'Roborock',
      model: 'Q7 L5',
      'suction-power': '8,000Pa',
    });
    // "Product type" is already the tag; appending the property name to it
    // would read "Robot vacuum and mop combo Product".
    expect(extracted.features).not.toContain('Robot vacuum and mop combo Product');
    expect(extracted.features).toEqual(
      expect.arrayContaining(['Vacuuming and mopping', 'Robot vacuum and mop combo'])
    );
  });

  it('reads properties out of a title-only listing', () => {
    // Verbatim eBay-style title: no description at all, properties inline.
    const extracted = extractProductAttributes({
      title:
        'Roborock Q7 SERIES Robot Vacuum and Mop Combo, 8000Pa Suction, ' +
        'Self-Emptying, Hands-Free Cleaning',
    });

    expect(extracted.brand).toBe('Roborock');
    expect(extracted.features).toEqual([
      '8000Pa Suction',
      'Self-Emptying',
      'Hands-Free Cleaning',
    ]);
  });

  it('merges the title property segments a description does not repeat', () => {
    const extracted = extractProductAttributes({
      title: 'Roborock Q7 L5 Robot Vacuum and Mop Combo, 8,000Pa Suction',
      description: 'Brand: roborock\nFeatures: Self-emptying, Mop washing',
    });

    expect(extracted.features).toEqual(
      expect.arrayContaining(['Self-emptying', 'Mop washing'])
    );
    // The description never mentions suction, so the title's own statement of
    // it is kept — with the thousands separator intact.
    expect(extracted.features).toContain('8,000Pa Suction');
    expect(extracted.features).not.toContain('000Pa Suction');
    // The identity segment ("Robot Vacuum and Mop Combo") is not a property.
    expect(extracted.features).not.toContain('Robot Vacuum and Mop Combo');
  });

  it('renders one casings for a brand the payloads spell three ways', () => {
    const shouty = extractProductAttributes({
      title: 'Mini Fridge',
      brand: 'STANLEY',
    });
    const lower = extractProductAttributes({ title: 'Mini Fridge', brand: 'stanley' });
    const acronym = extractProductAttributes({ title: 'Gaming Laptop', brand: 'MSI' });
    const jeans = extractProductAttributes({ title: 'LEVIS 505 Regular Fit Jeans' });

    expect(shouty.brand).toBe('Stanley');
    expect(lower.brand).toBe('Stanley');
    expect(acronym.brand).toBe('MSI');
    expect(jeans.brand).toBe("Levi's");
  });

  it('splits a dash-separated spec value into separate features', () => {
    const description =
      'Brand: Roborock\nFunctions: Vacuuming and mopping - Suitable for hard floors and low-pile carpets';

    const extracted = extractProductAttributes({ title: 'Roborock Qrevo S5V', description });

    expect(extracted.features).toEqual(
      expect.arrayContaining([
        'Vacuuming and mopping',
        'Suitable for hard floors and low-pile carpets',
      ])
    );
  });

  it('reads a flattened Target spec table where labels sit above their values', () => {
    // Verbatim shape from a Shopify external merchant (Target) description.
    const description = [
      'Overview',
      '• Brand: eufy',
      '• Model Name: E28',
      '• Special Feature: Auto Mop Washing, Obstacle Avoidance, Self-Emptying',
      '• Color: Black',
      '• Surface Recommendation',
      'Hard Floor, Carpet, Wood, Tile: Controller Type',
      'App Control, Button Control, Voice Control',
    ].join('\n');

    const extracted = extractProductAttributes({ title: 'eufy Robot Vacuum E28', description });

    expect(extracted.specifications).toEqual([
      { label: 'Model Name', value: 'E28' },
      { label: 'Special Feature', value: 'Auto Mop Washing, Obstacle Avoidance, Self-Emptying' },
      { label: 'Color', value: 'Black' },
      { label: 'Surface Recommendation', value: 'Hard Floor, Carpet, Wood, Tile' },
      { label: 'Controller Type', value: 'App Control, Button Control, Voice Control' },
    ]);
    // A multi-value property yields one tag per value, never "Color: Black".
    expect(extracted.features).toEqual([
      'Auto Mop Washing',
      'Obstacle Avoidance',
      'Self-Emptying',
      'Hard Floor',
      'Carpet',
      'Wood',
      'Tile',
      'App Control',
      'Button Control',
      'Voice Control',
    ]);
    expect(extracted.brand).toBe('Eufy');
  });

  it('keeps a dash inside a spec value when it does not open a label', () => {
    const extracted = extractProductAttributes({
      title: 'Roborock Qrevo',
      description: 'Functions: Vacuuming and mopping - Suitable for hard floors and low-pile carpets',
    });

    expect(extracted.specifications).toEqual([
      { label: 'Functions', value: 'Vacuuming and mopping - Suitable for hard floors and low-pile carpets' },
    ]);
    expect(extracted.features).toEqual([
      'Vacuuming and mopping',
      'Suitable for hard floors and low-pile carpets',
    ]);
  });

  it('tags the title properties a description never repeats', () => {
    const description = [
      '• Brand: eufy',
      '• Color: Black',
      '• Surface Recommendation',
      'Hard Floor, Carpet, Wood, Tile',
    ].join('\n');

    const extracted = extractProductAttributes({
      title: 'eufy Robot Vacuum E28, Portable Carpet Deep Cleaner, HydroJet System with Roller Mop, 20,000 Pa Suction',
      description,
    });

    // "20,000 Pa Suction" must survive the comma in the number.
    expect(extracted.features).toContain('20,000 Pa Suction');
    expect(extracted.features).toContain('HydroJet System with Roller Mop');
    // Identity segments ("… Cleaner") are not properties.
    expect(extracted.features).not.toContain('Portable Carpet Deep Cleaner');
  });

  it('mines bullets that follow an empty Features label', () => {
    const description =
      'Brand: roborock\nColor: Black\nFeatures:\n• Dual anti-tangle brushes: prevents hair wrap\n' +
      '• Vacuum and mop in one go: 270 ml water tank';

    const extracted = extractProductAttributes({ title: 'Roborock Q7 L5', description });

    expect(extracted.features).toEqual([
      'Dual anti-tangle brushes: prevents hair wrap',
      'Vacuum and mop in one go: 270 ml water tank',
    ]);
    // Colour and size stay attributes, never feature tags.
    expect(extracted.attributes).toMatchObject({ color: 'Black' });
  });

  it('normalises a lowercase brand from the title to display casing', () => {
    const extracted = extractProductAttributes({
      title: 'roborock 2026 New Qrevo S Pro Robot Vacuum and Mop, 18,500Pa Suction',
    });
    expect(extracted.brand).toBe('Roborock');
    expect(extracted.attributes.brand).toBe('Roborock');
  });

  it('keeps the plain-text description for the modal', () => {
    const extracted = extractProductAttributes({
      title: 'Roborock Qrevo',
      description: '<p>Roborock Qrevo<br><b>Brand</b>: Roborock</p>',
    });
    expect(extracted.description).toBe('Roborock Qrevo\nBrand: Roborock');
  });
});

describe('withProductAttributes', () => {
  const base = {
    id: 'shopify-1',
    image: 'https://cdn.example/e28.jpg',
    productUrl: 'https://www.target.com/p/e28',
    source: 'shopify' as const,
  };

  it('decodes the entities a retailer title carries as markup', () => {
    const product = withProductAttributes({
      ...base,
      name: 'DREAME Aqua10 Ultra Roller Robot Vacuum and Mop &amp; Self-Cleaning',
    });

    expect(product.name).toBe(
      'DREAME Aqua10 Ultra Roller Robot Vacuum and Mop & Self-Cleaning'
    );
  });

  it('leaves an ampersand that is already text alone', () => {
    const product = withProductAttributes({
      ...base,
      name: 'Bed Bath & Beyond Robe',
    });

    expect(product.name).toBe('Bed Bath & Beyond Robe');
  });
});
