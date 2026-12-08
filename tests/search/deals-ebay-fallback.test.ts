import { describe, expect, it } from 'vitest';
import { isFallbackQuality } from '@/search/deals/sources/ebay';

/**
 * eBay's Browse fallback gate.
 *
 * The labels here are the ones eBay actually returned on 2026-12-08 across 12
 * brand queries: 97 markdowns as `New` and 8 as `Brand New`, both with
 * `conditionId 1000`, plus 59 as `Open box` (id 1500) which the server-side
 * `conditions:{NEW}` filter does not remove.
 */
function listing(overrides: Record<string, unknown> = {}) {
  return {
    condition: 'New',
    conditionId: '1000',
    title: 'Sony WH-1000XM5 Wireless Headphones',
    price: { value: '279.99' },
    marketingPrice: { originalPrice: { value: '399.99' } },
    seller: { username: 'soundstore', feedbackPercentage: '99.8', feedbackScore: 42000 },
    ...overrides,
  } as Parameters<typeof isFallbackQuality>[0];
}

describe('isFallbackQuality', () => {
  it('accepts a new, well-reviewed markdown', () => {
    expect(isFallbackQuality(listing())).toBe(true);
  });

  it('accepts the `Brand New` label eBay sends with conditionId 1000', () => {
    expect(isFallbackQuality(listing({ condition: 'Brand New' }))).toBe(true);
  });

  it('accepts a canonical new condition id even when the label is unexpected', () => {
    expect(isFallbackQuality(listing({ condition: 'Neu' }))).toBe(true);
  });

  it('rejects open-box listings the NEW filter let through', () => {
    expect(isFallbackQuality(listing({ condition: 'Open box', conditionId: '1500' }))).toBe(false);
  });

  it('rejects a markdown below the 10% floor', () => {
    expect(isFallbackQuality(listing({ price: { value: '389.99' } }))).toBe(false);
  });

  it('rejects an invented-looking markdown above 60%', () => {
    expect(isFallbackQuality(listing({ price: { value: '99.99' } }))).toBe(false);
  });

  it('rejects a seller without a near-perfect feedback record', () => {
    expect(
      isFallbackQuality(
        listing({ seller: { username: 'drop', feedbackPercentage: '97.1', feedbackScore: 9000 } })
      )
    ).toBe(false);
    expect(
      isFallbackQuality(
        listing({ seller: { username: 'new', feedbackPercentage: '100', feedbackScore: 12 } })
      )
    ).toBe(false);
  });

  it('rejects blocklisted titles', () => {
    expect(isFallbackQuality(listing({ title: 'Adult toy bundle' }))).toBe(false);
  });

  it('rejects a listing with no comparison price', () => {
    expect(isFallbackQuality(listing({ marketingPrice: undefined }))).toBe(false);
  });
});
