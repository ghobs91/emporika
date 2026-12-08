import { describe, expect, it } from 'vitest';
import {
  DOWN_WEIGHT,
  REASON_THRESHOLD,
  UP_WEIGHT,
  TASTE_HALF_LIFE_DAYS,
  TASTE_WEIGHT,
  buildTasteVector,
  compactVector,
  emptyLedger,
  facetsFor,
  isDownvoted,
  recordVote,
  revertVote,
  sanitizeLedgerLike,
  sanitizeVector,
  summarizeTaste,
  tasteAffinity,
  vectorIsEmpty,
} from '@/lib/taste/ledger';

const NOW = new Date('2026-12-08T12:00:00.000Z').getTime();

const headphones = { id: 'h1', name: 'Wireless Headphones', brand: 'Sony', retailer: 'bestbuy', price: 199 };
const otherHeadphones = { id: 'h2', name: 'Noise Cancelling Headphones', brand: 'Bose', retailer: 'bestbuy', price: 279 };
const toaster = { id: 't1', name: 'Stainless Toaster', brand: 'Cuisinart', retailer: 'target', price: 49 };

function facets(input: { id: string; name: string; brand?: string; retailer?: string; price?: number }) {
  return facetsFor({ ...input, type: undefined });
}

describe('taste ledger', () => {
  it('records a signed vote and derives a non-empty vector', () => {
    const ledger = recordVote(emptyLedger(), facets(headphones), 'up', { now: NOW });
    const vector = buildTasteVector(ledger);
    expect(vectorIsEmpty(vector)).toBe(false);
    expect(vector.votes).toBe(1);
    expect(vector.products.h1).toBeGreaterThan(0);
  });

  it('classifies a product into a shared product type so a vote generalises', () => {
    const a = facets(headphones);
    const b = facets(otherHeadphones);
    expect(a.type).toBe(b.type);
    expect(a.type).toBe('headphones');
  });

  it('a downvote outweighs an upvote on the same type', () => {
    const up = buildTasteVector(recordVote(emptyLedger(), facets(headphones), 'up', { now: NOW }));
    let ledger = recordVote(emptyLedger(), facets(headphones), 'up', { now: NOW });
    ledger = recordVote(ledger, facets(headphones), 'down', { now: NOW });
    const down = buildTasteVector(ledger);
    const downOnly = buildTasteVector(
      recordVote(emptyLedger(), facets(headphones), 'down', { now: NOW }),
      undefined,
      { now: NOW }
    );
    // A downvote is a stronger instruction than an upvote…
    expect(Math.abs(downOnly.types.headphones ?? 0)).toBeGreaterThan(
      Math.abs(up.types.headphones ?? 0)
    );
    // …and it cancels an earlier upvote, flipping the type negative.
    expect(down.types.headphones ?? 0).toBeLessThan(0);
    // The per-product record keeps the sign of the latest vote instead.
    expect(down.products.h1).toBe(-1);
    expect(UP_WEIGHT).toBeGreaterThan(0);
    expect(DOWN_WEIGHT).toBeLessThan(0);
  });

  it('revert removes the vote rather than adding a compensating one', () => {
    let ledger = recordVote(emptyLedger(), facets(headphones), 'up', { now: NOW });
    ledger = revertVote(ledger, facets(headphones), { now: NOW });
    const vector = buildTasteVector(ledger);
    expect(vector.products.h1 ?? 0).toBe(0);
    expect(vector.votes).toBe(0);
    expect(ledger.rows.filter((row) => row.up !== 0 || row.down !== 0)).toHaveLength(0);
  });

  it('affinity is positive for a liked type and negative for a downvoted product', () => {
    let ledger = recordVote(emptyLedger(), facets(headphones), 'up', { now: NOW });
    const liked = buildTasteVector(ledger);
    const boost = tasteAffinity(facets(otherHeadphones), liked);
    expect(boost.contribution).toBeGreaterThan(0);
    expect(boost.reasons.length).toBeGreaterThan(0);

    ledger = recordVote(emptyLedger(), facets(toaster), 'down', { now: NOW });
    const disliked = buildTasteVector(ledger);
    expect(tasteAffinity(facets(toaster), disliked).contribution).toBeLessThan(0);
    expect(isDownvoted(disliked, 't1')).toBe(true);
    expect(isDownvoted(disliked, 'h1')).toBe(false);
  });

  it('decays by whole half-lives and keeps the sign', () => {
    const old = NOW - TASTE_HALF_LIFE_DAYS * 2 * 86_400_000;
    let ledger = recordVote(emptyLedger(), facets(headphones), 'up', { now: old });
    ledger = recordVote(ledger, facets(toaster), 'down', { now: old });
    const fresh = buildTasteVector(
      recordVote(emptyLedger(), facets(headphones), 'up', { now: NOW }),
      undefined,
      { now: NOW }
    );
    const decayed = buildTasteVector(ledger, undefined, { now: NOW });
    expect(decayed.products.h1).toBe(1);
    expect(decayed.products.t1).toBe(-1);
    // Dimension weights — what actually ranks — fade on the half-life schedule.
    expect(decayed.types.headphones ?? 0).toBeLessThan(fresh.types.headphones ?? 0);
    expect(decayed.brands.sony ?? 0).toBeLessThan(fresh.brands.sony ?? 0);
  });

  it('folds implicit engagement in at half the strength of an explicit vote', () => {
    const explicit = buildTasteVector(
      recordVote(emptyLedger(), facets(headphones), 'up', { now: NOW }),
      undefined,
      { now: NOW }
    );
    const implicit = buildTasteVector(emptyLedger(), {
      productTypes: { headphones: 1 },
      brands: { Sony: 1 },
      priceBands: {},
    });
    expect(implicit.types.headphones).toBeGreaterThan(0);
    expect(implicit.types.headphones).toBeLessThan(explicit.types.headphones ?? 0);
  });

  it('summary is ordered by strength, exposes labels, and respects the reason threshold', () => {
    let ledger = emptyLedger();
    for (let i = 0; i < 3; i += 1) {
      ledger = recordVote(ledger, facets({ ...headphones, id: `h${i}` }), 'up', { now: NOW });
    }
    const summary = summarizeTaste(buildTasteVector(ledger));
    expect(summary[0]?.key).toBe('headphones');
    expect(summary[0]?.label).toBeTruthy();
    expect(summary.every((entry) => Math.abs(entry.weight) >= 0.15)).toBe(true);
    expect(REASON_THRESHOLD).toBeGreaterThan(0);
  });

  it('sanitise rejects garbage without throwing', () => {
    expect(sanitizeVector(undefined)).toEqual(expect.objectContaining({ votes: 0 }));
    expect(sanitizeVector({ types: 'nope' })).toEqual(expect.objectContaining({ votes: 0 }));
    const cleaned = sanitizeVector({
      version: 1,
      types: { headphones: 3, junk: 'x' },
      products: { h1: -2 },
      votes: 4,
      updatedAt: NOW,
    });
    // Weights are clamped to [-1, 1] at the boundary.
    expect(cleaned.types?.headphones).toBe(1);
    expect(cleaned.types?.junk).toBeUndefined();
    expect(cleaned.votes).toBe(4);
    expect(sanitizeLedgerLike({ rows: 'x' }).rows).toEqual([]);
  });

  it('compact caps each dimension so the request stays small', () => {
    let ledger = emptyLedger();
    for (let i = 0; i < 12; i += 1) {
      ledger = recordVote(ledger, facets({ ...headphones, id: `h${i}` }), 'up', { now: NOW });
    }
    const compact = compactVector(buildTasteVector(ledger), 3);
    expect(Object.keys(compact.types ?? {}).length).toBeLessThanOrEqual(3);
    expect(Object.keys(compact.products ?? {}).length).toBeLessThanOrEqual(40);
    expect(TASTE_WEIGHT.type).toBeGreaterThan(TASTE_WEIGHT.brand);
  });
});
