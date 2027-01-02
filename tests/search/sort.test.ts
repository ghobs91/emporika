// ── Server-side result ordering tests ────────────────────────────────────
//
// The requested sort must be applied BEFORE `maxResults` is sliced, so a
// cheap-but-unpopular provider cannot crowd a popular one out of the payload
// entirely (the original Costco-vs-Walmart bug).

import { describe, it, expect } from 'vitest';
import { assembleRanked } from '@/search/orchestrator';
import type { NormalizedOffer, SearchPlan } from '@/search/types';

function offer(overrides: Partial<NormalizedOffer>): NormalizedOffer {
  return {
    offerId: `offer-${Math.random().toString(36).slice(2, 8)}`,
    providerId: 'walmart',
    providerProductId: `p-${Math.random().toString(36).slice(2, 8)}`,
    title: 'Generic Product',
    condition: 'new',
    availability: 'in_stock',
    price: { amount: 100, currency: 'USD' },
    evidence: { fieldsProvided: ['title', 'price'], sourceSearches: ['tv stand'] },
    uncertaintyFlags: [],
    ...overrides,
  };
}

// Relevance = price only, so the cheap item outranks the popular one.
const plan: SearchPlan = {
  version: '1',
  canonicalIntent: 'tv stand',
  searches: [{ query: 'tv stand', purpose: 'broad' }],
  sourceStrategy: { searchMode: 'all_eligible' },
  hardFilters: {},
  ranking: [{ criterion: 'price', weight: 1 }],
  confidence: 1,
};

const cheap = () =>
  offer({
    providerId: 'walmart',
    providerProductId: 'w-1',
    title: 'Cheap Television Stand Alpha',
    price: { amount: 100, currency: 'USD' },
    rating: 4.1,
    reviewCount: 50,
  });

const popular = () =>
  offer({
    providerId: 'shopify',
    providerProductId: 'c-1',
    title: 'Popular Entertainment Console Beta',
    price: { amount: 600, currency: 'USD' },
    rating: 4.8,
    reviewCount: 5000,
  });

describe('assembleRanked ordering', () => {
  it('relevance (no sort) keeps the price-ranked order', () => {
    const result = assembleRanked([cheap(), popular()], plan, undefined, 1);
    expect(result.ranked[0].product.title).toBe('Cheap Television Stand Alpha');
  });

  it('most-popular is applied before the cap and renumbers ranks', () => {
    const result = assembleRanked([cheap(), popular()], plan, undefined, 1, 'most-popular');
    expect(result.ranked).toHaveLength(1);
    expect(result.ranked[0].product.title).toBe('Popular Entertainment Console Beta');
    expect(result.ranked[0].rank).toBe(1);
  });

  it('most-popular weaves reviewless offers through instead of burying them', () => {
    const unreviewed = () =>
      offer({
        providerId: 'shopify',
        providerProductId: 'ext-1',
        title: 'External Television Stand Alpha',
        price: { amount: 80, currency: 'USD' },
        reviewCount: undefined,
        rating: undefined,
      });
    const reviewedCheap = () =>
      offer({
        providerId: 'walmart',
        providerProductId: 'w-2',
        title: 'Cheap Television Stand Alpha',
        price: { amount: 100, currency: 'USD' },
        rating: 4.1,
        reviewCount: 50,
      });
    const reviewedPopular = () =>
      offer({
        providerId: 'bestbuy',
        providerProductId: 'b-1',
        title: 'Popular Television Stand Alpha',
        price: { amount: 600, currency: 'USD' },
        rating: 4.8,
        reviewCount: 5000,
      });

    const result = assembleRanked(
      [unreviewed(), reviewedCheap(), reviewedPopular()],
      plan,
      undefined,
      3,
      'most-popular'
    );

    expect(result.ranked.map((r) => r.product.title)).toEqual([
      'Popular Television Stand Alpha',
      'External Television Stand Alpha',
      'Cheap Television Stand Alpha',
    ]);
    expect(result.ranked.map((r) => r.rank)).toEqual([1, 2, 3]);
  });

  it('price-asc still selects the cheapest before the cap', () => {
    const result = assembleRanked([cheap(), popular()], plan, undefined, 1, 'price-asc');
    expect(result.ranked[0].product.title).toBe('Cheap Television Stand Alpha');
  });

  it('rating-desc orders by product rating', () => {
    const result = assembleRanked([cheap(), popular()], plan, undefined, 2, 'rating-desc');
    expect(result.ranked[0].product.title).toBe('Popular Entertainment Console Beta');
    expect(result.ranked[0].rank).toBe(1);
    expect(result.ranked[1].rank).toBe(2);
  });
});

describe('explicit price ordering is global', () => {
  const pricePlan: SearchPlan = {
    ...plan,
    canonicalIntent: 'robot vacuum',
    searches: [{ query: 'robot vacuum', purpose: 'broad' }],
  };

  const relevantDear = () =>
    offer({
      providerId: 'walmart',
      providerProductId: 'w-relevant',
      title: 'Robot Vacuum Cleaner Alpha',
      price: { amount: 120, currency: 'USD' },
    });

  const irrelevantCheap = () =>
    offer({
      providerId: 'ebay',
      providerProductId: 'e-cheap',
      title: 'Replacement Filter Kit Beta',
      price: { amount: 100, currency: 'USD' },
    });

  it('relevance keeps the more relevant product first', () => {
    const result = assembleRanked([irrelevantCheap(), relevantDear()], pricePlan, undefined, 2);
    expect(result.ranked[0].product.title).toBe('Robot Vacuum Cleaner Alpha');
  });

  it('price-asc puts a cheap lower-relevance match ahead of a dearer one', () => {
    const result = assembleRanked(
      [relevantDear(), irrelevantCheap()],
      pricePlan,
      undefined,
      2,
      'price-asc'
    );
    expect(result.ranked.map((r) => r.bestOffer?.offer.price?.amount)).toEqual([100, 120]);
  });

  it('price-desc puts a dearer lower-relevance match ahead of a cheaper one', () => {
    const result = assembleRanked(
      [irrelevantCheap(), relevantDear()],
      pricePlan,
      undefined,
      2,
      'price-desc'
    );
    expect(result.ranked.map((r) => r.bestOffer?.offer.price?.amount)).toEqual([120, 100]);
  });

  it('explicit sort disables provider coverage so the top-N stays the cheapest N', () => {
    const cheap1 = () => offer({ providerId: 'walmart', providerProductId: 'w1', title: 'Robot Vacuum One', price: { amount: 10, currency: 'USD' } });
    const cheap2 = () => offer({ providerId: 'walmart', providerProductId: 'w2', title: 'Robot Vacuum Two', price: { amount: 20, currency: 'USD' } });
    const cheap3 = () => offer({ providerId: 'walmart', providerProductId: 'w3', title: 'Robot Vacuum Three', price: { amount: 30, currency: 'USD' } });
    const dear = () => offer({ providerId: 'bestbuy', providerProductId: 'b1', title: 'Robot Vacuum Four', price: { amount: 400, currency: 'USD' } });

    const result = assembleRanked(
      [cheap1(), cheap2(), cheap3(), dear()],
      pricePlan,
      { providerCoverage: 1 },
      3,
      'price-asc'
    );
    expect(result.ranked.map((r) => r.bestOffer?.offer.price?.amount)).toEqual([10, 20, 30]);
  });
});
