// ── Shipping locality + delivery-speed tests ─────────────────────────────

import { describe, it, expect } from 'vitest';
import {
  countryFromHost,
  extractShippingFromText,
  formatShippingDays,
  isCrossBorderMarketplaceHost,
  normalizeCountryCode,
  parseShippingDays,
  scoreShipping,
  shippingDaysForFulfillment,
  shippingDaysFromDates,
} from '@/search/shipping';
import { applyHardFilters } from '@/search/filter';
import { createFallbackPlan } from '@/search/planner';
import type { CanonicalProduct, ProviderId } from '@/search/types';

const ALL: ProviderId[] = ['walmart', 'bestbuy', 'ebay', 'shopify'];

describe('shipping text parsing', () => {
  it('reads ranges, business days and word numbers', () => {
    expect(parseShippingDays('Ships in 2-3 business days')).toEqual({ minDays: 2, maxDays: 3 });
    expect(parseShippingDays('Delivery in three to five days')).toEqual({ minDays: 3, maxDays: 5 });
    expect(parseShippingDays('Arrives within 7 days')).toEqual({ minDays: 0, maxDays: 7 });
    expect(parseShippingDays('2 weeks')).toEqual({ minDays: 14, maxDays: 14 });
    expect(parseShippingDays('Same-day delivery')).toEqual({ minDays: 0, maxDays: 0 });
    expect(parseShippingDays('2-day shipping')).toEqual({ minDays: 2, maxDays: 2 });
    expect(parseShippingDays('Two-Day Shipping')).toEqual({ minDays: 2, maxDays: 2 });
  });

  it('ignores unrelated day statements in merchant prose', () => {
    expect(
      extractShippingFromText('Battery lasts 30 days. Ships within 3-5 days.')
    ).toMatchObject({
      minDays: 3,
      maxDays: 5,
    });
    expect(extractShippingFromText('Battery lasts 30 days.')).toBeUndefined();
  });

  it('extracts free shipping even without a day estimate', () => {
    expect(extractShippingFromText('Free shipping on all orders.')).toMatchObject({
      freeShipping: true,
    });
    expect(
      extractShippingFromText('<p>Free shipping on orders over $50.</p>')
    ).toBeUndefined();
  });

  it('reads delivery ranges out of HTML merchant copy', () => {
    expect(
      extractShippingFromText('<p>Ships in 4&ndash;7 business days.</p>')
    ).toMatchObject({ minDays: 4, maxDays: 7 });
  });
});

describe('structured shipping estimates', () => {
  it('uses provider day fields over prose and converts delivery dates', () => {
    const now = new Date('2026-12-23T12:00:00Z');
    expect(
      shippingDaysFromDates('2026-12-25', '2026-12-28', now)
    ).toEqual({ minDays: 2, maxDays: 5 });
    expect(
      shippingDaysForFulfillment({
        shippingEstimate: '2-3 day shipping',
        shippingMinDays: 4,
        shippingMaxDays: 6,
      })
    ).toEqual({ minDays: 4, maxDays: 6 });
  });

  it('scores faster delivery above slow delivery and never treats missing info as fast', () => {
    const fast = scoreShipping({ shippingEstimate: '2-day shipping', shippingSupported: true });
    const slow = scoreShipping({ shippingEstimate: '21-30 day delivery', shippingSupported: true });
    const unknown = scoreShipping(undefined);
    expect(fast.raw).toBeGreaterThan(slow.raw);
    expect(fast.raw).toBeGreaterThan(unknown.raw);
    expect(formatShippingDays({ minDays: 2, maxDays: 3 })).toBe('2–3 day delivery');
  });
});

describe('merchant origin', () => {
  it('infers origin from seller hosts and cross-border marketplaces', () => {
    expect(normalizeCountryCode('india')).toBe('IN');
    expect(countryFromHost('https://shop.example.co.in/lamp')).toBe('IN');
    expect(countryFromHost('https://example.com')).toBeUndefined();
    expect(isCrossBorderMarketplaceHost('indonesian.alibaba.com', 'US')).toBe(true);
    expect(isCrossBorderMarketplaceHost('alibaba.com', 'CN')).toBe(false);
  });

  it('drops a product whose known origin is abroad, but keeps unknown origins', () => {
    const plan = {
      ...createFallbackPlan('table lamp', ALL),
      hardFilters: { shipsTo: { country: 'US' } },
    };

    const product = (originCountry?: string): CanonicalProduct => ({
      canonicalId: `cp-${originCountry ?? 'unknown'}`,
      identity: { title: 'Table lamp', confidence: 'high', matchMethod: 'normalized_title' },
      title: 'Table lamp',
      offers: [
        {
          offerId: 'offer-1',
          providerId: 'shopify',
          providerProductId: 'p1',
          title: 'Table lamp',
          condition: 'new',
          availability: 'unknown',
          price: { amount: 59, currency: 'USD' },
          evidence: { fieldsProvided: ['title', 'price'], sourceSearches: ['table lamp'] },
          uncertaintyFlags: [],
          fulfillment: { shippingSupported: true, originCountry },
        },
      ],
      sourceProviders: ['shopify'],
      sourceSearches: ['table lamp'],
      matchedFeatures: [],
      missingData: [],
      warnings: [],
    });

    const foreign = applyHardFilters(product('IN'), plan);
    expect(foreign.passed).toBe(false);
    expect(foreign.reason).toContain('Ships from IN, not US');
    expect(applyHardFilters(product('US'), plan).passed).toBe(true);
    expect(applyHardFilters(product(undefined), plan).passed).toBe(true);
  });
});
