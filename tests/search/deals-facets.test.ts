import { describe, expect, it } from 'vitest';
import { buildFacets, PRICE_BUCKETS } from '@/search/deals/facets';
import type { DealCandidate } from '@/search/deals/types';
import type { SaleSignal, UnifiedProduct } from '@/types/unified';

function sale(overrides: Partial<SaleSignal> = {}): SaleSignal {
  return {
    kind: 'on-sale',
    label: 'On sale',
    wasPrice: 100,
    declaredBy: 'bestbuy',
    evidence: 'merchant-flag',
    ...overrides,
  };
}

function deal(
  id: string,
  price: number,
  saleOverrides: Partial<SaleSignal> = {}
): DealCandidate {
  const product: UnifiedProduct = {
    id,
    name: `Product ${id}x`,
    price,
    image: 'https://example.com/p.jpg',
    productUrl: 'https://example.com/p',
    source: 'slickdeals',
    availableOnline: true,
    reviewCount: 500,
    customerRating: 4.5,
    sale: sale(saleOverrides),
  };

  return { product, category: 'electronics', savings: 100 - price, discountPct: 0.5, score: 10 };
}

describe('buildFacets — price buckets', () => {
  it('treats ceilings as inclusive', () => {
    const facets = buildFacets([deal('exactly25', 25), deal('over', 25.01)]);

    expect(facets.price.under25).toEqual(['exactly25']);
    expect(facets.price.under50).toEqual(['exactly25', 'over']);
  });

  it('puts a cheap deal in every higher bucket too', () => {
    const facets = buildFacets([deal('tiny', 12)]);

    expect(facets.price.under25).toEqual(['tiny']);
    expect(facets.price.under50).toEqual(['tiny']);
    expect(facets.price.under100).toEqual(['tiny']);
  });

  it('orders each bucket cheapest first, ignoring our score', () => {
    const facets = buildFacets([deal('b', 20), deal('a', 5), deal('c', 15)]);

    expect(facets.price.under25).toEqual(['a', 'c', 'b']);
  });

  it('exposes the ceilings in display order', () => {
    expect(PRICE_BUCKETS.map((bucket) => bucket.max)).toEqual([25, 50, 100]);
  });
});

describe('buildFacets — categories of deal', () => {
  it('collects clearance from the merchant flag only', () => {
    const facets = buildFacets([
      deal('clear', 40, { kind: 'clearance', label: 'Clearance' }),
      deal('sale', 40),
    ]);

    expect(facets.clearance).toEqual(['clear']);
  });

  it('collects deals that carry an explicit code', () => {
    const facets = buildFacets([
      deal('coded', 40, { couponCode: 'SAVE20' }),
      deal('plain', 40),
    ]);

    expect(facets.coupons).toEqual(['coded']);
  });

  it('collects freebies and does not treat a $0 non-freebie as one', () => {
    const facets = buildFacets([
      deal('free', 0, { kind: 'freebie', label: 'Free', wasPrice: undefined }),
      deal('coded', 40, { couponCode: 'SAVE20' }),
    ]);

    expect(facets.freebies).toEqual(['free']);
    expect(facets.coupons).toEqual(['coded']);
  });

  it('returns empty facets for an empty feed', () => {
    expect(buildFacets([])).toEqual({
      price: { under25: [], under50: [], under100: [] },
      clearance: [],
      coupons: [],
      freebies: [],
    });
  });

  it('lets one deal belong to several facets at once', () => {
    const facets = buildFacets([deal('multi', 19, { kind: 'clearance', couponCode: 'TAKE10' })]);

    expect(facets.price.under25).toEqual(['multi']);
    expect(facets.clearance).toEqual(['multi']);
    expect(facets.coupons).toEqual(['multi']);
  });
});
