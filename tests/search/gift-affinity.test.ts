// ── Per-recipient preference learning ──────────────────────────────────
//
// The gift grid has to learn *for the person being shopped for*, not just for
// the shopper. These tests pin the properties that make that possible:
//
//  1. every dimension a vote records is also read back (brand used to be
//     written and never scored, so upvoting a brand changed nothing),
//  2. one vote is worth something — the old fixed 0.45/0.35/0.2 blend meant a
//     dismissal on a dimension worth 0.2 landed at a fifth of its effect,
//  3. a narrow signal cannot own the score (one price-band vote must not wipe
//     out every idea in that band), and the retailer is not a dimension at all —
//     which stores are searched is the shopper's filter, never learned,
//  4. suppression needs a dimension that generalises (kind/search/interest), so
//     two downvotes on a brand never hide it,
//  5. the grid keeps a few slots for kinds the recipient has never voted on,
//     deterministically per day and per recipient.

import { describe, it, expect } from 'vitest';
import {
  emptyLedger,
  evidence,
  recordSignal,
  LEDGER_DIMENSIONS,
  type Ledger,
} from '@/lib/gift/ledger';
import {
  AFFINITY_WEIGHTS,
  priceBandLabel,
  rankGiftIdeas,
  weightAffinity,
  type IdeaInput,
} from '@/lib/gift/rank';
import { applyExploration, planExploration, voteTotals, EXPLORE_MIN_VOTES } from '@/lib/gift/explore';
import { productTypeOf } from '@/search/product-type';
import type { RankedProduct } from '@/search/types';

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function product(
  id: string,
  title: string,
  price: number | undefined,
  options: { providerId?: string; brand?: string } = {}
): RankedProduct {
  return {
    product: {
      canonicalId: id,
      title,
      brand: options.brand,
      identity: { title, confidence: 'high', matchMethod: 'gtin' },
    },
    rank: 1,
    productScore: 1,
    bestOffer:
      price !== undefined
        ? {
            offer: {
              providerId: options.providerId ?? 'walmart',
              price: { amount: price, currency: 'USD' },
            },
          }
        : undefined,
    alternateOffers: [],
    reasonsToChoose: [],
    tradeoffs: [],
    uncertaintyFlags: [],
  } as unknown as RankedProduct;
}

function idea(
  position: number,
  ranked: RankedProduct,
  overrides: Partial<IdeaInput> = {}
): IdeaInput {
  return {
    product: ranked,
    intentId: 'interest/coffee/espresso-machine-0',
    intentQuery: 'espresso machine',
    intentLabel: 'Coffee',
    families: ['interest'],
    why: 'A coffee gift.',
    position,
    ...overrides,
  };
}

function options(overrides: Partial<Parameters<typeof rankGiftIdeas>[1]> = {}) {
  return {
    budgetMax: 200,
    interests: ['coffee'],
    ledger: emptyLedger(),
    recipientId: 'r1',
    now: NOW,
    ...overrides,
  };
}

/** Build a ledger by voting `times` on one dimension/key. */
function voted(
  dimension: 'productKind' | 'brand' | 'intent' | 'interest' | 'priceBand' | 'productType',
  key: string,
  action: 'clicked' | 'saved' | 'dismissed',
  times = 1,
  recipientId = 'r1'
): Ledger {
  let ledger = emptyLedger();
  for (let index = 0; index < times; index += 1) {
    ledger = recordSignal(ledger, { recipientId, dimension, key, action, at: NOW });
  }
  return ledger;
}

const espresso = () =>
  product('espresso', 'Breville Barista Espresso Machine', 180, {
    brand: 'Breville',
    providerId: 'walmart',
  });
const headphones = () =>
  product('headphones', 'Sony Wireless Headphones', 150, {
    brand: 'Sony',
    providerId: 'target',
  });

describe('taxonomy kinds', () => {
  it('recognises the shared kinds the ledger records', () => {
    expect(productTypeOf({ name: 'Breville Barista Espresso Machine' })).toBe('coffee-makers');
    expect(productTypeOf({ name: 'Sony Wireless Headphones' })).toBe('headphones');
    expect(productTypeOf({ name: 'Running Shoes' })).toBe('shoes');
    expect(productTypeOf({ name: 'Smart TV 55 inch' })).toBe('tvs');
  });
});

describe('learned affinity dimensions', () => {
  it('scores a brand vote on other products from that brand', () => {
    const ideas = [
      idea(0, product('breville-oven', 'Breville Smart Oven', 150, { brand: 'Breville' })),
      idea(1, headphones()),
    ];

    const cold = rankGiftIdeas(ideas, options());
    expect(cold.ideas.every((entry) => entry.affinity === 0)).toBe(true);

    // Two saves on the brand lift *another* Breville product, not the brand name.
    const warm = rankGiftIdeas(
      ideas,
      options({ ledger: voted('brand', 'breville', 'saved', 2) })
    );
    const oven = warm.ideas.find((entry) => entry.product.product.canonicalId === 'breville-oven');
    const sony = warm.ideas.find((entry) => entry.product.product.canonicalId === 'headphones');
    expect(oven?.affinity).toBeGreaterThan(0);
    expect(sony?.affinity).toBe(0);
  });

  it('never learns a retailer: other ideas from the same store are untouched', () => {
    // The retailer is deliberately not a ledger dimension — a vote is about a
    // product, not about who sold it, and the only input to which stores are
    // searched is the shopper's own filter. Pin that at both levels: the
    // dimension does not exist, and a dismissal at one store says nothing about
    // another product that store happens to stock.
    expect(LEDGER_DIMENSIONS).not.toContain('retailer');
    expect(Object.keys(AFFINITY_WEIGHTS)).not.toContain('retailer');

    const ledger = recordSignal(emptyLedger(), {
      recipientId: 'r1',
      dimension: 'productKind',
      key: 'coffee-makers',
      action: 'dismissed',
      at: NOW,
    });
    const sameStore = idea(2, product('walmart-lamp', 'Ceramic Table Lamp', 39, { providerId: 'walmart' }));
    const result = rankGiftIdeas([idea(0, espresso()), sameStore], options({ ledger }));
    const lamp = result.ideas.find((entry) => entry.product.product.canonicalId === 'walmart-lamp');
    expect(lamp?.affinity).toBe(0);
  });

  it('scores the price band, using the profile bands', () => {
    // $180 sits in the 100-250 band.
    const result = rankGiftIdeas(
      [idea(0, espresso()), idea(1, headphones())],
      options({ ledger: voted('priceBand', '100-250', 'saved', 2) })
    );
    expect(result.ideas.find((e) => e.product.product.canonicalId === 'espresso')?.affinity).toBeGreaterThan(0);
    // $150 is the same band, so headphones lift too.
    expect(result.ideas.find((e) => e.product.product.canonicalId === 'headphones')?.affinity).toBeGreaterThan(0);
  });

  it('reads every dimension it writes', () => {
    // Signals must have real weights, otherwise a vote on them is dead weight.
    for (const [dimension, weight] of Object.entries(AFFINITY_WEIGHTS)) {
      expect(weight, dimension).toBeGreaterThan(0);
    }
    expect(Object.keys(AFFINITY_WEIGHTS).sort()).toEqual(
      ['brand', 'intent', 'interest', 'priceBand', 'productKind', 'productType'].sort()
    );
  });

  it('lets one kind vote move the score meaningfully', () => {
    // 0.26 of 1.0 weight against a 0.25 prior ≈ 0.51 — half of full strength,
    // versus the old 0.2 multiplication that made a single vote invisible.
    const one = weightAffinity(-0.26, 0.26);
    expect(Math.abs(one)).toBeGreaterThan(0.45);
    expect(Math.abs(one)).toBeLessThan(0.6);

    // Full coverage is stronger but still below 1: no single idea is "certain".
    const full = weightAffinity(-1, 1);
    expect(Math.abs(full)).toBeGreaterThan(Math.abs(one));
    expect(Math.abs(full)).toBeLessThan(1);
  });
});

describe('suppression', () => {
  it('demotes a search on the first no, hides it only on the third', () => {
    const rejected = idea(0, espresso());
    const other = idea(1, headphones(), {
      intentId: 'interest/audio/headphones-0',
      intentLabel: 'Audio',
      families: ['audio'],
    });

    for (const [votes, visible] of [
      [1, 2],
      [2, 2],
      [3, 1],
    ] as const) {
      const result = rankGiftIdeas(
        [rejected, other],
        options({ ledger: voted('intent', rejected.intentId, 'dismissed', votes) })
      );
      expect(result.ideas, `${votes} downvotes`).toHaveLength(visible);
    }

    // ...and the first no still moved it, it just did not hide it.
    const scoreOf = (result: ReturnType<typeof rankGiftIdeas>): number =>
      result.ideas.find((entry) => entry.product.product.canonicalId === 'espresso')?.score ?? NaN;
    const cold = rankGiftIdeas([rejected, other], options());
    const one = rankGiftIdeas(
      [rejected, other],
      options({ ledger: voted('intent', rejected.intentId, 'dismissed', 1) })
    );
    expect(scoreOf(one)).toBeLessThan(scoreOf(cold));
    expect(one.ideas.find((entry) => entry.product.product.canonicalId === 'espresso')?.affinity).toBeLessThan(0);
  });

  it('hides a kind the shopper keeps rejecting', () => {
    const result = rankGiftIdeas(
      [idea(0, headphones()), idea(1, espresso())],
      options({ ledger: voted('productKind', 'headphones', 'dismissed', 3) })
    );
    const hidden = result.ideas.find((entry) => entry.product.product.canonicalId === 'headphones');
    expect(hidden).toBeUndefined();
    expect(result.hidden.dismissed).toBe(1);
  });

  it('needs four interest downvotes before hiding a whole interest', () => {
    const ideas = [idea(0, espresso()), idea(1, headphones())];

    // Three taps demote the interest but must not wipe out every idea under it
    // (that is what hid 14 coffee cards in the browser run).
    const afterThree = rankGiftIdeas(
      ideas,
      options({ ledger: voted('interest', 'coffee', 'dismissed', 3) })
    );
    expect(afterThree.ideas).toHaveLength(2);
    expect(afterThree.ideas[0].affinity).toBeLessThan(0);

    const afterFour = rankGiftIdeas(
      ideas,
      options({ ledger: voted('interest', 'coffee', 'dismissed', 4) })
    );
    expect(afterFour.ideas).toHaveLength(0);
    expect(afterFour.hidden.dismissed).toBe(2);
  });

  it('never hides a brand, only demotes it', () => {
    const ideas = [idea(0, espresso()), idea(1, headphones())];
    const result = rankGiftIdeas(
      ideas,
      options({ ledger: voted('brand', 'breville', 'dismissed', 6) })
    );
    const breville = result.ideas.find((entry) => entry.product.product.canonicalId === 'espresso');
    expect(breville).toBeDefined();
    expect(breville?.affinity).toBeLessThan(0);
    expect(result.hidden.dismissed).toBe(0);
  });
});

describe('explanations', () => {
  it('names the signals strong enough to have moved a card', () => {
    const result = rankGiftIdeas(
      [idea(0, espresso())],
      options({ ledger: voted('productKind', 'coffee-makers', 'saved', 2) })
    );
    expect(result.ideas[0].learned).toContain('Upvoted coffee makers 2×');
  });

  it('stays quiet when the votes are too weak to explain', () => {
    const result = rankGiftIdeas([idea(0, espresso())], options());
    expect(result.ideas[0].learned).toEqual([]);
  });

  it('never explains gift shape, which every card shares', () => {
    // "Downvoted gift 3×" on every tile is noise, not an explanation.
    const result = rankGiftIdeas(
      [idea(0, espresso())],
      options({ ledger: voted('productType', 'main', 'dismissed', 3) })
    );
    expect(result.ideas[0].learned).toEqual([]);
    expect(result.ideas[0].affinity).toBeLessThan(0);
  });

  it('names price bands the way a shopper would', () => {
    expect(priceBandLabel('under-25')).toBe('gifts under $25');
    expect(priceBandLabel('25-100')).toBe('$25–100 gifts');
    expect(priceBandLabel('500-plus')).toBe('$500+ gifts');

    const result = rankGiftIdeas(
      [idea(0, espresso())],
      options({ ledger: voted('priceBand', '100-250', 'dismissed', 2) })
    );
    expect(result.ideas[0].learned).toContain('Downvoted $100–250 gifts 2×');
  });

  it('carries the shared kind on the ranked idea', () => {
    const result = rankGiftIdeas([idea(0, espresso())], options());
    expect(result.ideas[0].productKind).toBe('coffee-makers');
  });
});

describe('voteTotals', () => {
  it('counts each dimension/key once', () => {
    let ledger = emptyLedger();
    ledger = recordSignal(ledger, { recipientId: 'r1', dimension: 'brand', key: 'sony', action: 'saved', at: NOW });
    ledger = recordSignal(ledger, { recipientId: 'r1', dimension: 'brand', key: 'sony', action: 'saved', at: NOW });
    ledger = recordSignal(ledger, { recipientId: 'r1', dimension: 'intent', key: 'x', action: 'dismissed', at: NOW });
    ledger = recordSignal(ledger, { recipientId: 'r2', dimension: 'brand', key: 'sony', action: 'saved', at: NOW });

    const totals = voteTotals(ledger, 'r1', NOW);
    // Decayed *vote counts*, not action weights: two saves, one dismissal.
    expect(totals.up).toBeCloseTo(2, 5);
    expect(totals.down).toBeCloseTo(1, 5);
    expect(totals.total).toBeCloseTo(3, 5);
    expect(evidence(ledger, { recipientId: 'r1', dimension: 'brand', key: 'sony' }, NOW).up).toBeCloseTo(2, 5);
  });
});

describe('exploration', () => {
  const candidates = [
    { id: 'a', kind: 'coffee-makers' },
    { id: 'b', kind: 'headphones' },
    { id: 'c', kind: 'candles' },
  ];

  it('waits for the shopper to express a view', () => {
    const ledger = voted('productKind', 'coffee-makers', 'saved', EXPLORE_MIN_VOTES - 1);
    expect(planExploration({ candidates, ledger, recipientId: 'r1', total: 12, now: NOW })).toEqual([]);
  });

  it('only proposes kinds with no votes yet', () => {
    const ledger = voted('productKind', 'coffee-makers', 'saved', 4);
    for (const pick of planExploration({ candidates, ledger, recipientId: 'r1', total: 12, now: NOW })) {
      expect(pick.kind).not.toBe('coffee-makers');
    }
  });

  it('pins the shortlist per recipient per UTC day', () => {
    const ledger = voted('productKind', 'coffee-makers', 'saved', 4);
    const morning = planExploration({ candidates, ledger, recipientId: 'r1', total: 40, now: NOW });
    const evening = planExploration({ candidates, ledger, recipientId: 'r1', total: 40, now: NOW + DAY / 3 });
    expect(evening.map((p) => p.id)).toEqual(morning.map((p) => p.id));

    // A different recipient gets its own draw (different seed, may differ).
    const other = planExploration({ candidates, ledger, recipientId: 'r2', total: 40, now: NOW });
    expect(other.every((pick) => candidates.some((c) => c.id === pick.id))).toBe(true);
  });

  it('reserves slots without dropping anything and annotates the picks', () => {
    const ledger = voted('productKind', 'coffee-makers', 'saved', 4);
    const picks = planExploration({ candidates, ledger, recipientId: 'r1', total: 12, now: NOW });
    expect(picks.length).toBeGreaterThan(0);

    const ordered = Array.from({ length: 12 }, (_, index) => ({ id: `idea-${index}` }));
    ordered[5] = { id: picks[0].id };
    const result = applyExploration(ordered, picks);

    expect(result).toHaveLength(12);
    expect(new Set(result.map((entry) => entry.id)).size).toBe(12);
    const annotated = result.find((entry) => entry.id === picks[0].id);
    expect(annotated?.exploration?.kind).toBe(picks[0].kind);
    expect(annotated?.exploration?.reason).toContain('New kind');
  });

  it('reports how many ideas were promoted in the rank result', () => {
    const ledger = voted('productKind', 'coffee-makers', 'saved', 4);
    const ideas = [
      idea(0, espresso()),
      idea(1, headphones()),
      idea(2, product('shoes', 'Running Shoes', 120)),
    ];
    const result = rankGiftIdeas(ideas, options({ ledger }));
    expect(result.explored).toBeGreaterThan(0);
    expect(result.explored).toBeLessThanOrEqual(1);
    const promoted = result.ideas.filter((entry) => entry.exploration);
    expect(promoted).toHaveLength(result.explored);
  });

  it('does nothing when every kind already has a vote', () => {
    let ledger = emptyLedger();
    for (const candidate of candidates) {
      ledger = recordSignal(ledger, {
        recipientId: 'r1',
        dimension: 'productKind',
        key: candidate.kind,
        action: 'saved',
        at: NOW,
      });
    }
    expect(planExploration({ candidates, ledger, recipientId: 'r1', total: 12, now: NOW })).toEqual([]);
  });
});
