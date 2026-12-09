// ── Product-type taxonomy tests ─────────────────────────────────────────
//
// The taxonomy exists because "which department" is too coarse to build a row
// from: a department is a shelf of many product types, and the home page's
// failure ("electronics is all headphones") was a type problem, not a
// department problem. These tests pin the two properties the rows rely on:
// every real product resolves to a specific type, and accessories win over the
// product they attach to.

import { describe, it, expect } from 'vitest';
import {
  classifyProductType,
  getProductTypeRule,
  OTHER_PRODUCT_TYPE,
  PRODUCT_TYPE_RULES,
  productTypeOf,
} from '@/search/product-type';

describe('classifyProductType', () => {
  it('classifies the products that filled the broken rows', () => {
    expect(productTypeOf({ name: 'Sony WH-1000XM5 Wireless Headphones' })).toBe('headphones');
    expect(productTypeOf({ name: 'Nike Air Zoom Pegasus Running Shoes' })).toBe('shoes');
  });

  it('separates the types a department row is meant to mix', () => {
    expect(productTypeOf({ name: 'Apple MacBook Air 13" Laptop' })).toBe('laptops');
    expect(productTypeOf({ name: 'Samsung 65" OLED Smart TV' })).toBe('tvs');
    expect(productTypeOf({ name: 'JBL Flip 6 Bluetooth Speaker' })).toBe('speakers');
    expect(productTypeOf({ name: 'Levi\'s 501 Original Jeans' })).toBe('pants');
    expect(productTypeOf({ name: 'Ray-Ban Wayfarer Sunglasses' })).toBe('sunglasses');
    expect(productTypeOf({ name: 'Leather Tote Handbag' })).toBe('handbags');
  });

  it('treats a carrier as the product even when it names the device it carries', () => {
    // Live failure: "Laptop Backpack — Portland Leather" led the electronics row
    // because the laptops rule was matched before the bags rule.
    expect(productTypeOf({ name: 'Laptop Backpack — Portland Leather' })).toBe('backpacks');
    expect(productTypeOf({ name: 'Terra 26L Laptop Duffel Backpack — CALPAK' })).toBe('backpacks');
    expect(productTypeOf({ name: 'Dell XPS 13 Laptop' })).toBe('laptops');
  });

  it('prefers the accessory type over the product it attaches to', () => {
    // "case for iPhone" must not be filed as a phone, or a department row would
    // fill with accessories for one device.
    expect(productTypeOf({ name: 'Silicone Phone Case for iPhone 15' })).toBe('phone-cases');
    expect(productTypeOf({ name: 'Full Motion TV Wall Mount Bracket' })).toBe('tv-mounts');
    expect(productTypeOf({ name: 'Replacement Insoles for Running Shoes' })).toBe('shoe-care');
  });

  it('falls back to the description, then to the category path', () => {
    const fromDescription = classifyProductType({
      name: 'WH-1000XM5',
      description: 'Industry-leading noise cancelling headphones with 30h battery',
    });
    expect(fromDescription.type).toBe('headphones');
    expect(fromDescription.source).toBe('description');

    // An unrecognised category path still becomes a *type* (its slug), because
    // capping repeats per type is what keeps a row varied — but it stays
    // department-less rather than guessing one from a slug.
    const fromCategory = classifyProductType({ name: 'Mystery item', category: 'Home & Kitchen' });
    expect(fromCategory.source).toBe('category');
    expect(fromCategory.type).toBe('home-and-kitchen');
    expect(fromCategory.department).toBe('all');
  });

  it('classifies brand-only audio titles from the brand alone', () => {
    // Shopify shopfronts title products by model, not noun: "Crusher® ANC 2".
    // Left at `other`, twelve of those counted as twelve product types and the
    // per-type cap saw a diverse shelf where a shopper saw a wall of headphones.
    expect(classifyProductType({ name: 'Skullcandy Crusher ANC 2' }).type).toBe('headphones');
    expect(classifyProductType({ name: 'Skullcandy Hesh 360' }).type).toBe('headphones');
    expect(classifyProductType({ name: 'Raycon Fitness' }).type).toBe('headphones');
  });

  it('returns `other` rather than guessing', () => {
    const classified = classifyProductType({ name: 'Zzqx unlabelled widget' });
    expect(classified.type).toBe(OTHER_PRODUCT_TYPE);
    expect(classified.department).toBe('all');
    expect(classified.source).toBe('none');
  });

  it('only emits department names the rows know about', () => {
    for (const rule of PRODUCT_TYPE_RULES) {
      expect(['electronics', 'home', 'fashion', 'sports', 'toys']).toContain(rule.department);
      expect(rule.type).toBe(rule.type.toLowerCase());
      expect(rule.patterns.length).toBeGreaterThan(0);
    }
  });

  it('exposes a rule for every declared type id', () => {
    for (const rule of PRODUCT_TYPE_RULES) {
      expect(getProductTypeRule(rule.type)?.department).toBe(rule.department);
    }
    expect(getProductTypeRule('not-a-type')).toBeUndefined();
  });
});
