import { describe, expect, it } from 'vitest';
import { ensureProviderCoverage } from '@/search/orchestrator';
import type { RankedProduct } from '@/search/types';

/** Minimal ranked result: only the fields coverage looks at. */
function result(id: string, providerId: string): RankedProduct {
  return {
    product: { canonicalId: id, title: id },
    outcomes: [],
    bestOffer: { offer: { providerId } },
    alternateOffers: [],
  } as unknown as RankedProduct;
}

function providersOf(results: RankedProduct[]): string[] {
  return results.map((result) => String(result.bestOffer?.offer.providerId));
}

describe('ensureProviderCoverage', () => {
  it('leaves the ranking untouched when coverage is off', () => {
    const ranked = [result('a', 'ebay'), result('b', 'shopify'), result('c', 'walmart')];
    expect(providersOf(ensureProviderCoverage(ranked, 2, 0))).toEqual(['ebay', 'shopify']);
  });

  it('promotes a retailer that the window cut off entirely', () => {
    // Best Buy ranks 5th of 5 but is the only retailer with a relevant product.
    const ranked = [
      result('e1', 'ebay'),
      result('e2', 'ebay'),
      result('s1', 'shopify'),
      result('s2', 'shopify'),
      result('b1', 'bestbuy'),
    ];

    expect(providersOf(ensureProviderCoverage(ranked, 4, 1))).toEqual([
      'ebay',
      'ebay',
      'shopify',
      'bestbuy',
    ]);
  });

  it('gives each retailer its quota, swapping out the deepest catalogue', () => {
    const ranked = [
      result('s1', 'shopify'),
      result('s2', 'shopify'),
      result('s3', 'shopify'),
      result('s4', 'shopify'),
      result('s5', 'shopify'),
      result('b1', 'bestbuy'),
      result('b2', 'bestbuy'),
      result('w1', 'walmart'),
    ];

    const covered = ensureProviderCoverage(ranked, 4, 2);

    expect(providersOf(covered)).toEqual(['shopify', 'shopify', 'bestbuy', 'bestbuy']);
    expect(new Set(covered.map((entry) => entry.product.canonicalId)).size).toBe(4);
  });

  it('keeps the window size and never invents a result', () => {
    const ranked = Array.from({ length: 6 }, (_, index) => result(`e${index}`, 'ebay'));
    expect(ensureProviderCoverage(ranked, 3, 2)).toHaveLength(3);
  });

  it('returns the short window unchanged when it is not full', () => {
    const ranked = [result('b1', 'bestbuy'), result('b2', 'bestbuy')];
    expect(providersOf(ensureProviderCoverage(ranked, 10, 2))).toEqual(['bestbuy', 'bestbuy']);
  });

  it('does not drop a retailer below one result to satisfy another', () => {
    // Every retailer already sits at the quota, so nothing can be swapped out.
    const ranked = [result('e1', 'ebay'), result('s1', 'shopify'), result('b1', 'bestbuy')];
    expect(providersOf(ensureProviderCoverage(ranked, 3, 2))).toEqual(['ebay', 'shopify', 'bestbuy']);
  });
});
