import { describe, expect, it } from 'vitest';
import type { SaleSignal, UnifiedProduct } from '@/types/unified';
import {
  DEFAULT_DEAL_LIMIT,
  DEFAULT_MAX_PER_BRAND,
  DEFAULT_MAX_PER_CATEGORY,
  DEFAULT_MAX_PER_SOURCE,
  interleaveBySource,
  selectDeals,
  titleKey,
  toDealCandidate,
} from '@/search/deals/select';

function makeProduct(overrides: Partial<UnifiedProduct> = {}): UnifiedProduct {
  return {
    id: 'p1',
    name: 'Test Product',
    price: 10,
    image: 'https://example.com/p.jpg',
    productUrl: 'https://example.com/p',
    source: 'walmart',
    availableOnline: true,
    // Unknown brand by default, so the review evidence is what lets these
    // fixtures through the quality bar (see deals-brands tests for the rest).
    reviewCount: 500,
    customerRating: 4.5,
    ...overrides,
  };
}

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
  overrides: Partial<UnifiedProduct> = {},
  saleOverrides: Partial<SaleSignal> = {}
): UnifiedProduct {
  return makeProduct({ price: 60, sale: sale(saleOverrides), ...overrides });
}

describe('toDealCandidate', () => {
  it('rejects a product with no merchant sale signal, even with a higher originalPrice', () => {
    // This is the rule the whole feed exists for: a list price above the sale
    // price is normal retail, not a promotion.
    const product = makeProduct({ originalPrice: 100, price: 60 });
    expect(toDealCandidate(product)).toBeNull();
  });

  it('accepts a merchant-declared markdown that clears both floors', () => {
    const candidate = toDealCandidate(deal());
    expect(candidate).not.toBeNull();
    expect(candidate!.savings).toBeCloseTo(40);
    expect(candidate!.discountPct).toBeCloseTo(0.4);
    expect(candidate!.category).toBe('all');
  });

  it('rejects savings below the dollar floor', () => {
    const candidate = toDealCandidate(
      deal({ price: 18 }, { wasPrice: 20 })
    );
    expect(candidate).toBeNull();
  });

  it('rejects discounts below the percentage floor', () => {
    const candidate = toDealCandidate(
      deal({ price: 92 }, { wasPrice: 100 })
    );
    expect(candidate).toBeNull();
  });

  it('accepts a standalone clearance flag with no published comparison price', () => {
    const candidate = toDealCandidate(
      deal({ price: 60 }, { kind: 'clearance', label: 'Clearance', wasPrice: undefined })
    );
    expect(candidate).not.toBeNull();
    // No invented savings: the merchant declared the markdown but no "was" price.
    expect(candidate!.savings).toBe(0);
    expect(candidate!.discountPct).toBe(0);
  });

  it('rejects an on-sale flag with no published comparison price', () => {
    const candidate = toDealCandidate(
      deal({ price: 60 }, { kind: 'on-sale', wasPrice: undefined })
    );
    expect(candidate).toBeNull();
  });

  it('rejects products that are unavailable or have no image', () => {
    expect(toDealCandidate(deal({ availableOnline: false }))).toBeNull();
    expect(toDealCandidate(deal({ image: '' }))).toBeNull();
  });

  it('rejects a was price at or below the current price', () => {
    expect(toDealCandidate(deal({ price: 60 }, { wasPrice: 60 }))).toBeNull();
  });

  it('rejects an implausible markdown above the 75% ceiling', () => {
    // "was $200, now $30" on unbranded stock is the signature of an invented
    // comparison price, not a deal.
    expect(toDealCandidate(deal({ price: 30 }, { wasPrice: 200 }))).toBeNull();
  });

  it('rejects accessory-priced listings', () => {
    expect(toDealCandidate(deal({ price: 4 }, { wasPrice: 20 }))).toBeNull();
  });

  it('rejects an unknown brand without review evidence', () => {
    const product = deal({ reviewCount: 3, customerRating: 5, name: 'Yelomin Magnetic Power Bank' });
    expect(toDealCandidate(product)).toBeNull();
  });

  it('rejects an unknown-brand clearance flag with no reviews and no price', () => {
    const product = deal(
      { price: 30, reviewCount: 0, customerRating: undefined, name: 'Solar Fence Light 8 Pack' },
      { kind: 'clearance', label: 'Clearance', wasPrice: undefined }
    );
    expect(toDealCandidate(product)).toBeNull();
  });

  it('accepts a recognised brand even with no reviews', () => {
    const product = deal({ brand: 'Sony', reviewCount: 0, customerRating: undefined });
    expect(toDealCandidate(product)).not.toBeNull();
  });

  it('honours an explicitly supplied category', () => {
    const candidate = toDealCandidate(deal(), 'electronics');
    expect(candidate!.category).toBe('electronics');
  });
});

describe('selectDeals', () => {
  it('dedupes by product id', () => {
    const product = deal();
    const selected = selectDeals([toDealCandidate(product)!, toDealCandidate(product)!]);
    expect(selected).toHaveLength(1);
  });

  it('dedupes near-identical titles from different ids', () => {
    const first = toDealCandidate(deal({ id: 'a', name: 'Sony WH-1000XM5 Wireless Headphones Black' }))!;
    const second = toDealCandidate(deal({ id: 'b', name: 'Sony WH-1000XM5 Wireless Headphones Silver' }))!;
    expect(titleKey(first.product.name)).toBe(titleKey(second.product.name));
    expect(selectDeals([first, second])).toHaveLength(1);
  });

  it('ranks the deepest discount first', () => {
    const shallow = toDealCandidate(
      deal({ id: 'shallow', name: 'Shallow alpha deal', price: 80 }, { wasPrice: 100 })
    )!;
    const deep = toDealCandidate(
      deal({ id: 'deep', name: 'Deep beta deal', price: 30 }, { wasPrice: 100 })
    )!;
    const selected = selectDeals([shallow, deep]);
    expect(selected.map((candidate) => candidate.product.id)).toEqual(['deep', 'shallow']);
  });

  it('caps each merchant, then tops up from others', () => {
    const candidates = [
      ...Array.from({ length: 12 }, (_, i) =>
        toDealCandidate(deal({ id: `w${i}`, name: `Walmart deal ${i}x test`, source: 'walmart', price: 30 }))!
      ),
      ...Array.from({ length: 8 }, (_, i) =>
        toDealCandidate(deal({ id: `b${i}`, name: `Best Buy deal ${i}x test`, source: 'bestbuy' }))!
      ),
    ];

    const selected = selectDeals(candidates, {
      limit: 12,
      maxPerSource: 8,
      maxPerCategory: 36,
    });
    const walmart = selected.filter((candidate) => candidate.product.source === 'walmart');
    expect(walmart).toHaveLength(8);
    expect(selected).toHaveLength(12);
  });

  it('caps each category when the page can be filled without it', () => {
    const electronics = Array.from({ length: 15 }, (_, i) =>
      toDealCandidate(
        deal({ id: `e${i}`, name: `Electronics deal ${i}x test`, source: 'walmart' }, { wasPrice: 100 }),
        'electronics'
      )!
    );
    const home = Array.from({ length: 5 }, (_, i) =>
      toDealCandidate(
        deal({ id: `h${i}`, name: `Home deal ${i}x test`, source: 'bestbuy' }, { wasPrice: 100 }),
        'home'
      )!
    );

    const selected = selectDeals([...electronics, ...home], {
      limit: 12,
      maxPerSource: 36,
      maxPerCategory: 10,
    });

    expect(selected.filter((candidate) => candidate.category === 'electronics')).toHaveLength(10);
    expect(selected.filter((candidate) => candidate.category === 'home')).toHaveLength(2);
    expect(selected).toHaveLength(12);
  });

  it('alternates merchants at the top of the page', () => {
    const candidates = [
      toDealCandidate(deal({ id: 'w1', name: 'Walmart alpha deal', source: 'walmart', price: 30 }, { wasPrice: 100 }))!,
      toDealCandidate(deal({ id: 'b1', name: 'Best Buy beta deal', source: 'bestbuy', price: 40 }, { wasPrice: 100 }))!,
      toDealCandidate(deal({ id: 'w2', name: 'Walmart gamma deal', source: 'walmart', price: 50 }, { wasPrice: 100 }))!,
      toDealCandidate(deal({ id: 'b2', name: 'Best Buy delta deal', source: 'bestbuy', price: 60 }, { wasPrice: 100 }))!,
    ];

    const sources = selectDeals(candidates).map((candidate) => candidate.product.source);
    expect(sources.slice(0, 2)).toEqual(['walmart', 'bestbuy']);
    expect(sources.slice(2, 4)).toEqual(['walmart', 'bestbuy']);
  });

  it('is deterministic regardless of input order', () => {
    const candidates = [
      toDealCandidate(deal({ id: 'a', name: 'Alpha deal', source: 'walmart' }))!,
      toDealCandidate(deal({ id: 'b', name: 'Beta deal', source: 'bestbuy', price: 40 }, { wasPrice: 100 }))!,
      toDealCandidate(deal({ id: 'c', name: 'Gamma deal', source: 'ebay', price: 50 }, { wasPrice: 100 }))!,
    ];
    const forward = selectDeals(candidates).map((candidate) => candidate.product.id);
    const backward = selectDeals([...candidates].reverse()).map((candidate) => candidate.product.id);
    expect(forward).toEqual(backward);
  });

  it('uses the documented defaults', () => {
    expect(DEFAULT_DEAL_LIMIT).toBe(36);
    expect(DEFAULT_MAX_PER_SOURCE).toBe(8);
    expect(DEFAULT_MAX_PER_CATEGORY).toBe(10);
    expect(DEFAULT_MAX_PER_BRAND).toBe(2);
  });

  it('caps a single brand even when it always claims 80% off', () => {
    const candidates = Array.from({ length: 5 }, (_, i) =>
      toDealCandidate(
        deal({ id: `s${i}`, name: `Sonance MAG${i} In-Ceiling Speaker`, brand: 'Sonance' })
      )!
    );

    const selected = selectDeals(candidates, { limit: 12, maxPerSource: 36, maxPerCategory: 36 });
    expect(selected).toHaveLength(DEFAULT_MAX_PER_BRAND);
  });
});

describe('interleaveBySource', () => {
  it('round-robins while preserving per-merchant order', () => {
    const candidates = [
      toDealCandidate(deal({ id: 'w1', name: 'Walmart one', source: 'walmart' }))!,
      toDealCandidate(deal({ id: 'w2', name: 'Walmart two', source: 'walmart' }))!,
      toDealCandidate(deal({ id: 'e1', name: 'eBay one', source: 'ebay' }))!,
    ];
    expect(interleaveBySource(candidates).map((candidate) => candidate.product.id)).toEqual([
      'w1',
      'e1',
      'w2',
    ]);
  });
});

describe('titleKey', () => {
  it('normalizes punctuation and ignores short words', () => {
    expect(titleKey('Sony WH-1000XM5, Wireless Headphones!')).toBe('sony wh 1000xm5 wireless headphones');
  });
});

describe('syndicated deal posts', () => {
  it('admits a partner post with no review history, because the partner vetted it', () => {
    const product = makeProduct({
      id: 'slickdeals-1x',
      source: 'slickdeals',
      name: 'Acme Unbranded Gadget Pro',
      price: 40,
      reviewCount: undefined,
      customerRating: undefined,
      sale: sale({
        kind: 'deal-feed',
        evidence: 'syndication-feed',
        declaredBy: 'slickdeals',
        wasPrice: undefined,
        label: 'Hot deal',
      }),
    });

    const candidate = toDealCandidate(product);
    expect(candidate).not.toBeNull();
    // No published comparison price, so no invented saving.
    expect(candidate?.savings).toBe(0);
    expect(candidate?.discountPct).toBe(0);
  });

  it('still applies the price gate to partner posts', () => {
    const cheap = makeProduct({
      id: 'slickdeals-2x',
      source: 'slickdeals',
      name: 'Acme Unbranded Gadget',
      price: 4,
      reviewCount: undefined,
      customerRating: undefined,
      sale: sale({ kind: 'deal-feed', evidence: 'syndication-feed', wasPrice: undefined }),
    });
    expect(toDealCandidate(cheap)).toBeNull();
  });

  it('allows the editorial feed more slots than a retailer gets', () => {
    const posts = Array.from({ length: 14 }, (_, i) =>
      makeProduct({
        id: `slickdeals-${i}x`,
        source: 'slickdeals',
        name: `Post number ${i}x`,
        price: 40,
        reviewCount: undefined,
        customerRating: undefined,
        sale: sale({ kind: 'deal-feed', evidence: 'syndication-feed', declaredBy: 'slickdeals' }),
      })
    );
    const candidates = posts
      .map((product) => toDealCandidate(product))
      .filter((candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate));

    // Category cap raised too: these fixtures all land in the same bucket.
    const selected = selectDeals(candidates, { limit: 36, maxPerSource: 8, maxPerCategory: 36 });
    expect(selected.filter((deal) => deal.product.source === 'slickdeals')).toHaveLength(14);
  });
});

describe('toDealCandidate — freebies', () => {
  const at = new Date('2026-12-02T18:00:00.000Z');
  it('admits a free product below the price floor', () => {
    const candidate = toDealCandidate(
      makeProduct({
        price: 0,
        sale: { kind: 'freebie', label: 'Free', declaredBy: 'slickdeals', evidence: 'syndication-feed' },
      }),
      'electronics',
      at
    );

    expect(candidate).not.toBeNull();
    expect(candidate!.product.price).toBe(0);
    expect(candidate!.savings).toBe(0);
  });

  it('still rejects a $0 product that is not flagged free', () => {
    const candidate = toDealCandidate(
      makeProduct({
        price: 0,
        sale: { kind: 'on-sale', label: 'On sale', wasPrice: 40, declaredBy: 'bestbuy', evidence: 'merchant-flag' },
      }),
      'electronics',
      at
    );

    expect(candidate).toBeNull();
  });
});
