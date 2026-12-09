// ── Deterministic interaction-learning tests (pure functions) ────────────

import { describe, it, expect } from 'vitest';
import {
  emptyProfile,
  recordSignal,
  derivePreferences,
  mergePreferences,
  KIND_WEIGHT,
  DEFAULT_INTEREST_HALF_LIFE_DAYS,
  priceBand,
} from '@/lib/learning';

describe('recordSignal', () => {
  it('accumulates brand weight by interaction kind', () => {
    let profile = emptyProfile();
    profile = recordSignal(profile, { kind: 'click', brand: 'Nike' });
    profile = recordSignal(profile, { kind: 'click', brand: 'nike' });
    profile = recordSignal(profile, { kind: 'add_to_cart', brand: 'NIKE' });

    // Normalized to one key; weights = click + click + add_to_cart.
    expect(Object.keys(profile.brands)).toEqual(['nike']);
    expect(profile.brands.nike).toBe(KIND_WEIGHT.click * 2 + KIND_WEIGHT.add_to_cart);
  });

  it('learns no retailer affinity at all', () => {
    // Retailers are searched because the shopper asked for them, not because a
    // profile guessed — `InteractionSignal` has no provider field to write.
    const profile = recordSignal(emptyProfile(), { kind: 'purchase', brand: 'Sony' });
    expect(Object.keys(profile)).toEqual(['brands', 'productTypes', 'priceBands', 'updatedAt']);
  });

  it('ignores blank brands', () => {
    const profile = recordSignal(emptyProfile(), { kind: 'click', brand: '   ' });
    expect(Object.keys(profile.brands)).toHaveLength(0);
  });
});

describe('derivePreferences', () => {
  it('emits nothing below the minimum weight threshold', () => {
    const profile = recordSignal(emptyProfile(), { kind: 'click', brand: 'Sony' });
    expect(derivePreferences(profile)).toEqual({});
  });

  it('emits brands that clear the threshold, strongest first', () => {
    let profile = emptyProfile();
    profile = recordSignal(profile, { kind: 'purchase', brand: 'Sony' }); // 3
    profile = recordSignal(profile, { kind: 'add_to_cart', brand: 'Bose' }); // 2
    profile = recordSignal(profile, { kind: 'click', brand: 'JBL' }); // 1

    expect(derivePreferences(profile).preferredBrands).toEqual(['sony', 'bose']);
  });

  it('honors a custom maxBrands', () => {
    let profile = emptyProfile();
    for (const brand of ['a', 'b', 'c', 'd']) {
      profile = recordSignal(profile, { kind: 'add_to_cart', brand });
    }
    expect(derivePreferences(profile, { maxBrands: 2 }).preferredBrands).toHaveLength(2);
  });
});

describe('mergePreferences', () => {
  it('keeps explicit preferences and appends learned brands (deduped)', () => {
    const merged = mergePreferences(
      { preferredBrands: ['Sony'], maxResults: 50 },
      { preferredBrands: ['sony', 'Bose'] }
    );
    expect(merged.preferredBrands).toEqual(['Sony', 'Bose']);
    expect(merged.maxResults).toBe(50);
  });

  it('returns explicit preferences untouched when nothing was learned', () => {
    const explicit = { priorities: ['waterproof'] };
    expect(mergePreferences(explicit, {})).toEqual(explicit);
  });
});

// ── Interest model extension: product types, price bands, decay ──────────
//
// Brand-only learning was too blunt to fix the reported problem: a shopper who
// reads nothing but headphone pages is interested in *headphones*, and the
// home row should lean that way without collapsing into one brand. Types and
// price bands are learned alongside brands, with the same bounded-weight rules.

describe('priceBand', () => {
  it('buckets prices coarsely at the band boundaries', () => {
    expect(priceBand(0)).toBe('under-25');
    expect(priceBand(25)).toBe('under-25');
    expect(priceBand(26)).toBe('25-100');
    expect(priceBand(100)).toBe('25-100');
    expect(priceBand(249.99)).toBe('100-250');
    expect(priceBand(500)).toBe('250-500');
    expect(priceBand(5000)).toBe('500-plus');
  });

  it('returns nothing for a missing or nonsensical price', () => {
    expect(priceBand(undefined)).toBeUndefined();
    expect(priceBand(Number.NaN)).toBeUndefined();
    expect(priceBand(-10)).toBeUndefined();
  });
});

describe('recordSignal with product types', () => {
  it('accumulates type and band weight by interaction kind', () => {
    let profile = emptyProfile();
    profile = recordSignal(profile, { kind: 'click', productType: 'headphones', price: 199 });
    profile = recordSignal(profile, { kind: 'add_to_cart', productType: 'Headphones', price: 249 });
    profile = recordSignal(profile, { kind: 'purchase', productType: 'laptops', price: 1499 });

    expect(profile.productTypes).toEqual({ headphones: 3, laptops: 3 });
    expect(profile.priceBands).toEqual({ '100-250': 3, '500-plus': 3 });
  });

  it('ignores blank types and missing prices', () => {
    const profile = recordSignal(emptyProfile(), { kind: 'click', productType: '   ' });
    expect(profile.productTypes).toEqual({});
    expect(profile.priceBands).toEqual({});
  });

  it('keeps the type and band records bounded', () => {
    let profile = emptyProfile();
    for (let index = 0; index < 40; index += 1) {
      profile = recordSignal(profile, { kind: 'click', productType: `type-${index}` });
    }
    expect(Object.keys(profile.productTypes).length).toBeLessThanOrEqual(25);
  });
});

describe('interest decay', () => {
  const DAY = 86_400_000;
  const T0 = Date.UTC(2026, 0, 1);

  it('halves old interest after one half-life, in whole steps only', () => {
    const profile = recordSignal(
      emptyProfile(),
      { kind: 'purchase', productType: 'headphones' },
      { now: T0 }
    );
    expect(profile.productTypes.headphones).toBe(3);

    const oneHalfLife = recordSignal(
      profile,
      { kind: 'click', productType: 'speakers' },
      { now: T0 + DEFAULT_INTEREST_HALF_LIFE_DAYS * DAY }
    );
    expect(oneHalfLife.productTypes.headphones).toBeCloseTo(1.5, 6);
    expect(oneHalfLife.productTypes.speakers).toBe(1);

    // Inside the same half-life nothing erodes, so a burst of clicks cannot
    // silently reset a profile that was built minutes earlier.
    const aMinuteLater = recordSignal(
      profile,
      { kind: 'click', productType: 'speakers' },
      { now: T0 + 60_000 }
    );
    expect(aMinuteLater.productTypes.headphones).toBe(3);
  });

  it('drops interest that has decayed into noise', () => {
    let profile = recordSignal(
      emptyProfile(),
      { kind: 'click', productType: 'drones' },
      { now: T0 }
    );
    profile = recordSignal(
      profile,
      { kind: 'click', productType: 'shoes' },
      { now: T0 + DEFAULT_INTEREST_HALF_LIFE_DAYS * DAY * 8 }
    );
    expect(profile.productTypes.drones).toBeUndefined();
    expect(profile.productTypes.shoes).toBe(1);
  });
});

describe('derivePreferences with types and bands', () => {
  it('surfaces types above the type threshold, strongest first', () => {
    let profile = emptyProfile();
    profile = recordSignal(profile, { kind: 'purchase', productType: 'headphones' }); // 3
    profile = recordSignal(profile, { kind: 'add_to_cart', productType: 'speakers' }); // 2
    profile = recordSignal(profile, { kind: 'click', productType: 'tvs' }); // 1

    const prefs = derivePreferences(profile);
    expect(prefs.preferredProductTypes).toEqual(['headphones', 'speakers']);
  });

  it('emits no type or band preference until there is evidence', () => {
    const profile = recordSignal(emptyProfile(), { kind: 'click', productType: 'drones', price: 900 });
    const prefs = derivePreferences(profile);
    expect(prefs.preferredProductTypes).toBeUndefined();
    expect(prefs.preferredPriceBands).toBeUndefined();
  });

  it('honors a custom maxTypes', () => {
    let profile = emptyProfile();
    for (const type of ['a', 'b', 'c', 'd']) {
      profile = recordSignal(profile, { kind: 'add_to_cart', productType: type });
    }
    expect(derivePreferences(profile, { maxTypes: 2 }).preferredProductTypes).toHaveLength(2);
  });
});

describe('mergePreferences with types and bands', () => {
  it('appends learned types under explicit ones (deduped)', () => {
    const merged = mergePreferences(
      { preferredProductTypes: ['Laptops'] },
      { preferredProductTypes: ['laptops', 'headphones'] }
    );
    expect(merged.preferredProductTypes).toEqual(['Laptops', 'headphones']);
  });

  it('carries learned bands without touching explicit fields', () => {
    const merged = mergePreferences({ maxResults: 20 }, { preferredPriceBands: ['100-250'] });
    expect(merged).toEqual({ maxResults: 20, preferredPriceBands: ['100-250'] });
  });
});
