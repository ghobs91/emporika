import { describe, expect, it } from 'vitest';
import {
  effectiveStoreSelection,
  pickStoreSelection,
  storeSelectionFilter,
  toggleStoreSelection,
} from '@/lib/filters';

const ALL = ['walmart', 'bestbuy', 'target', 'ebay', 'shopify', 'lowes', 'backmarket'] as const;

describe('pickStoreSelection', () => {
  it('narrows every selected store to the one that was clicked', () => {
    expect(pickStoreSelection([...ALL], 'walmart', ALL)).toEqual(['walmart']);
  });

  it('switches an existing single-store view to the clicked store in one click', () => {
    expect(pickStoreSelection(['walmart'], 'target', ALL)).toEqual(['target']);
  });

  it('goes back to the full set when the only selected store is clicked again', () => {
    expect(pickStoreSelection(['walmart'], 'walmart', ALL)).toEqual([...ALL]);
  });

  it('does not treat a repeated value in a multi-store set as the sole store', () => {
    expect(pickStoreSelection(['walmart', 'target'], 'walmart', ALL)).toEqual([
      'walmart',
    ]);
  });

  it('returns an empty set for merchants, which means no merchant restriction', () => {
    expect(pickStoreSelection(['Target'], 'Target', [])).toEqual([]);
  });

  it('returns a fresh array so callers cannot mutate the shared all-stores list', () => {
    const all = ['walmart', 'target'];
    const next = pickStoreSelection(['walmart'], 'walmart', all);
    next.push('ebay');
    expect(all).toEqual(['walmart', 'target']);
  });
});

describe('toggleStoreSelection', () => {
  it('adds a store that was not selected', () => {
    expect(toggleStoreSelection(['walmart'], 'target')).toEqual([
      'walmart',
      'target',
    ]);
  });

  it('removes only the clicked store from a set', () => {
    expect(toggleStoreSelection([...ALL], 'walmart')).toEqual(
      ALL.filter((store) => store !== 'walmart')
    );
  });

  it('can empty the set; the caller owns the "never zero stores" rule', () => {
    expect(toggleStoreSelection(['walmart'], 'walmart')).toEqual([]);
  });

  it('removes a merchant without touching the others', () => {
    expect(toggleStoreSelection(['Target', 'Wayfair'], 'Target')).toEqual([
      'Wayfair',
    ]);
  });
});

// A merchant list is inclusion-only, so "all storefronts" is the empty list.
// The pills therefore had to read an empty list as every store being on, and
// write a selection covering all of them back as empty.
const MERCHANTS = ['Target', 'Wayfair', 'IKEA'] as const;

describe('effectiveStoreSelection', () => {
  it('treats no merchant narrowing as every storefront being on', () => {
    expect(effectiveStoreSelection([], MERCHANTS)).toEqual([...MERCHANTS]);
  });

  it('keeps a narrowed selection as the shopper set it', () => {
    expect(effectiveStoreSelection(['Wayfair'], MERCHANTS)).toEqual(['Wayfair']);
  });

  it('does not mutate the offered list it expanded from', () => {
    const all: string[] = [...MERCHANTS];
    effectiveStoreSelection([], all).push('Nordstrom');
    expect(all).toEqual([...MERCHANTS]);
  });
});

describe('storeSelectionFilter', () => {
  it('writes a narrowed selection as itself', () => {
    expect(storeSelectionFilter(['Target'], MERCHANTS)).toEqual(['Target']);
  });

  it('collapses a selection covering every store into no narrowing', () => {
    expect(storeSelectionFilter([...MERCHANTS], MERCHANTS)).toBeUndefined();
  });

  it('collapses an empty selection too, so the last store cannot be switched off', () => {
    expect(storeSelectionFilter([], MERCHANTS)).toBeUndefined();
  });

  it('keeps an arbitrary subset ("every store but Wayfair") distinct from all', () => {
    expect(storeSelectionFilter(['Target', 'IKEA'], MERCHANTS)).toEqual([
      'Target',
      'IKEA',
    ]);
  });
});
