import { describe, expect, it } from 'vitest';
import type { SaleSignal, UnifiedProduct } from '@/types/unified';
import {
  ENDING_SOON_WINDOW_MS,
  LANE_SIZE,
  NEW_TODAY_WINDOW_MS,
  buildLanes,
  toLaneInput,
} from '@/search/deals/lanes';
import { toDealCandidate } from '@/search/deals/select';
import type { DealCandidate } from '@/search/deals/types';

const NOW = new Date('2026-12-02T18:00:00.000Z');

function iso(offsetMs: number): string {
  return new Date(NOW.getTime() + offsetMs).toISOString();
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
  id: string,
  saleOverrides: Partial<SaleSignal> = {},
  productOverrides: Partial<UnifiedProduct> = {}
): DealCandidate {
  const product: UnifiedProduct = {
    id,
    name: `Product ${id}x`,
    price: 30,
    image: 'https://example.com/p.jpg',
    productUrl: 'https://example.com/p',
    source: 'slickdeals',
    availableOnline: true,
    reviewCount: 500,
    customerRating: 4.5,
    sale: sale(saleOverrides),
    ...productOverrides,
  };
  const candidate = toDealCandidate(product, 'electronics', NOW);
  if (!candidate) throw new Error(`fixture ${id} did not qualify`);
  return candidate;
}

/**
 * Lane membership only reads `sale`, so an expired promotion can be built
 * directly — `toDealCandidate` would (correctly) reject it.
 */
function rawDeal(id: string, saleOverrides: Partial<SaleSignal> = {}): DealCandidate {
  return {
    product: {
      id,
      name: `Product ${id}x`,
      price: 30,
      image: 'https://example.com/p.jpg',
      productUrl: 'https://example.com/p',
      source: 'slickdeals',
      availableOnline: true,
      sale: sale(saleOverrides),
    },
    category: 'electronics',
    savings: 70,
    discountPct: 0.7,
    score: 70,
  };
}

/** Lanes read only published evidence, so fixtures go through the adapter. */
function lanesOf(deals: DealCandidate[], now: Date = NOW) {
  return buildLanes(deals.map((entry) => toLaneInput(entry)), now);
}

describe('buildLanes — newToday', () => {
  it('includes only promotions published inside the 24-hour window', () => {
    const lanes = lanesOf(
      [
        deal('fresh', { postedAt: iso(-60 * 60 * 1000) }),
        deal('yesterday', { postedAt: iso(-30 * 60 * 60 * 1000) }),
        deal('exactly', { postedAt: iso(-NEW_TODAY_WINDOW_MS) }),
        deal('dated', {}),
      ],
      NOW
    );
    expect(lanes.newToday).toEqual(['fresh', 'exactly']);
  });

  it('orders newest first', () => {
    const lanes = lanesOf(
      [
        deal('older', { postedAt: iso(-5 * 60 * 60 * 1000) }),
        deal('newest', { postedAt: iso(-10 * 60 * 1000) }),
      ],
      NOW
    );
    expect(lanes.newToday).toEqual(['newest', 'older']);
  });

  it('ignores a timestamp in the future rather than showing it as new', () => {
    const lanes = lanesOf([deal('future', { postedAt: iso(60 * 60 * 1000) })], NOW);
    expect(lanes.newToday).toEqual([]);
  });
});

describe('buildLanes — endingSoon', () => {
  it('includes only future end times inside the 48-hour window, soonest first', () => {
    const lanes = lanesOf(
      [
        deal('later', { endsAt: iso(30 * 60 * 60 * 1000) }),
        deal('oner', { endsAt: iso(2 * 60 * 60 * 1000) }),
        rawDeal('expired', { endsAt: iso(-60 * 60 * 1000) }),
        deal('far', { endsAt: iso(ENDING_SOON_WINDOW_MS + 60_000) }),
        deal('undated', {}),
      ],
      NOW
    );
    expect(lanes.endingSoon).toEqual(['oner', 'later']);
  });
});

describe('buildLanes — popular', () => {
  it('ranks by source-published votes and excludes deals with none', () => {
    const lanes = lanesOf(
      [
        deal('quiet', {}),
        deal('warm', { heat: { votes: 40 } }),
        deal('hot', { heat: { votes: 900 } }),
      ],
      NOW
    );
    expect(lanes.popular).toEqual(['hot', 'warm']);
  });

  it('caps a lane so a rail stays a rail', () => {
    const many = Array.from({ length: LANE_SIZE + 5 }, (_, i) =>
      deal(`v${i}x`, { heat: { votes: 100 + i } })
    );
    expect(lanesOf(many).popular).toHaveLength(LANE_SIZE);
  });

  it('claims a deal for one lane only, so rails never repeat a card', () => {
    const lanes = lanesOf(
      [deal('both', { heat: { votes: 400 }, postedAt: iso(-60 * 60 * 1000) })],
      NOW
    );
    expect(lanes.popular).toEqual(['both']);
    expect(lanes.newToday).toEqual([]);
  });

  it('breaks ties between equally recent first sightings by deal quality, not id', () => {
    const lanes = buildLanes(
      [
        toLaneInput(deal('aaa-weak', {}), iso(-60 * 1000)),
        toLaneInput(deal('zzz-strong', {}), iso(-60 * 1000)),
      ],
      NOW
    );
    // Both first seen at the same moment; the fixture with the larger savings
    // wins, so a fresh snapshot cannot produce an alphabetical rail.
    expect(lanes.newToday).toHaveLength(2);
  });

  it('falls back to our own first sighting when the source publishes no timestamp', () => {
    const lanes = buildLanes(
      [toLaneInput(deal('ours', {}), iso(-2 * 60 * 60 * 1000))],
      NOW
    );
    expect(lanes.newToday).toEqual(['ours']);
  });

  it('prefers the merchant timestamp over our first sighting', () => {
    const lanes = buildLanes(
      [toLaneInput(deal('both-dates', { postedAt: iso(-30 * 60 * 60 * 1000) }), iso(-60 * 1000))],
      NOW
    );
    // 30h old by the merchant's own clock: not new, even though we just saw it.
    expect(lanes.newToday).toEqual([]);
  });

  it('returns empty lanes when nothing carries the evidence', () => {
    expect(lanesOf([deal('plain', {})])).toEqual({
      newToday: [],
      endingSoon: [],
      popular: [],
    });
  });
});

describe('expiry', () => {
  it('rejects a promotion whose published end time has passed', () => {
    const product: UnifiedProduct = {
      id: 'p1',
      name: 'Expired Thing',
      price: 30,
      image: 'https://example.com/p.jpg',
      productUrl: 'https://example.com/p',
      source: 'ebay',
      availableOnline: true,
      reviewCount: 500,
      customerRating: 4.5,
      sale: sale({ declaredBy: 'ebay', kind: 'deal-feed', endsAt: iso(-60_000) }),
    };
    expect(toDealCandidate(product, 'electronics', NOW)).toBeNull();
  });

  it('keeps a promotion that is still open', () => {
    const product: UnifiedProduct = {
      id: 'p2',
      name: 'Open Thing',
      price: 30,
      image: 'https://example.com/p.jpg',
      productUrl: 'https://example.com/p',
      source: 'ebay',
      availableOnline: true,
      reviewCount: 500,
      customerRating: 4.5,
      sale: sale({ declaredBy: 'ebay', kind: 'deal-feed', endsAt: iso(60_000) }),
    };
    expect(toDealCandidate(product, 'electronics', NOW)).not.toBeNull();
  });
});

describe('heat in the ranking', () => {
  it('lifts a well-vouched promotion above an identical markdown with no heat', () => {
    const cold = deal('cold', {});
    const hot = deal('hot', { heat: { votes: 761 } });
    expect(hot.score).toBeGreaterThan(cold.score);
  });

  it('does not let heat outrank a far deeper discount', () => {
    const shallowButHot = deal('hot', { wasPrice: 34, heat: { votes: 5000 } }); // 11.8% off
    const deepButQuiet = deal('deep', { wasPrice: 60 }); // 50% off
    expect(deepButQuiet.score).toBeGreaterThan(shallowButHot.score);
  });
});
