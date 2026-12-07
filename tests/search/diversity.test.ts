// ── Row diversity tests ──────────────────────────────────────────────────
//
// Regression cover for the reported home-page problem: "the electronics
// section is all headphones and the fashion section is all shoes". The cause
// was structural — one deep retailer shelf owned a whole row — so the tests
// build that input shape and assert the painted head is mixed.
//
// The cap is a soft cap: with mixed supply the head holds at most
// `maxPerType` of a type; when the supply really is lopsided the row is still
// kept full and the leftovers are spread, so the test for that case asserts a
// spread rather than the impossible cap.

import { describe, it, expect } from 'vitest';
import {
  DEFAULT_MAX_PER_TYPE,
  diversifyRow,
  resolveProductType,
  rowDiversityStats,
} from '@/search/diversity';
import type { UnifiedProduct } from '@/types/unified';

function product(id: string, name: string): UnifiedProduct {
  return {
    id,
    name,
    image: `https://example.test/${id}.jpg`,
    productUrl: `https://example.test/${id}`,
    source: 'shopify',
  };
}

const shelf = (type: { prefix: string; name: string }, count: number): UnifiedProduct[] =>
  Array.from({ length: count }, (_, index) =>
    product(`${type.prefix}-${index}`, `${type.name} model ${index}`)
  );

const headphones = (count: number) => shelf({ prefix: 'hp', name: 'Wireless Headphones' }, count);

/** One retailer shelf taking over the row: exactly what was reported. */
const dominated = (): UnifiedProduct[] => [
  ...headphones(30),
  product('tv-1', 'Samsung 55" Smart TV'),
  product('tv-2', 'LG 65" OLED Television'),
  product('laptop-1', 'Dell XPS 13 Laptop'),
  product('speaker-1', 'JBL Bluetooth Speaker'),
];

/** What a healthy section looks like: several types with comparable supply. */
const mixed = (): UnifiedProduct[] => [
  ...headphones(6),
  ...shelf({ prefix: 'tv', name: 'Smart TV' }, 4),
  ...shelf({ prefix: 'lap', name: 'Laptop' }, 4),
  ...shelf({ prefix: 'spk', name: 'Bluetooth Speaker' }, 4),
  ...shelf({ prefix: 'mou', name: 'Wireless Mouse' }, 3),
  ...shelf({ prefix: 'kbd', name: 'Mechanical Keyboard' }, 3),
  ...shelf({ prefix: 'mon', name: 'Gaming Monitor' }, 3),
  ...shelf({ prefix: 'cam', name: 'Mirrorless Camera' }, 3),
];

describe('diversifyRow', () => {
  it('holds the cap when the section has a real mix of types', () => {
    const row = mixed();
    const head = diversifyRow(row).slice(0, 12);
    const headlineTypes = head.map((item) => resolveProductType(item));

    expect(headlineTypes.filter((type) => type === 'headphones').length).toBeLessThanOrEqual(
      DEFAULT_MAX_PER_TYPE
    );
    expect(rowDiversityStats(head).maxPerTypeInHead).toBeLessThanOrEqual(DEFAULT_MAX_PER_TYPE);
    // The first card is still the retailer's best-ranked item, not a reshuffle.
    expect(head[0].id).toBe(row[0].id);
  });

  it('spreads a lopsided row and keeps it full', () => {
    const row = dominated();
    const diversified = diversifyRow(row);
    const head = diversified.slice(0, 12);
    const stats = rowDiversityStats(head);

    // Nothing is dropped and nothing is duplicated.
    expect(diversified).toHaveLength(row.length);
    expect(new Set(diversified.map((item) => item.id)).size).toBe(row.length);
    // A single deep shelf can no longer be the entire head.
    expect(head.filter((item) => item.id.startsWith('hp-')).length).toBeLessThan(12);
    expect(stats.distinctTypes).toBeGreaterThan(1);
  });

  it('keeps a single-type row full and in order rather than minting a short row', () => {
    const row = headphones(20);
    expect(diversifyRow(row).map((item) => item.id)).toEqual(row.map((item) => item.id));
  });

  it('round-robins the types when the cap is tight', () => {
    const row = [
      ...headphones(4),
      product('tv-1', 'Smart TV'),
      product('tv-2', 'OLED Television'),
      product('lap-1', 'Gaming Laptop'),
      product('lap-2', 'Chromebook Laptop'),
      product('shoe-1', 'Running Shoes'),
    ];

    const types = diversifyRow(row, { maxPerType: 1 }).map((item) => resolveProductType(item));
    // One capped pass interleaves every type, then the overflow continues the
    // same rotation instead of dumping the remaining headphones in a block.
    expect(types.slice(0, 6)).toEqual([
      'headphones',
      'tvs',
      'laptops',
      'shoes',
      'headphones',
      'tvs',
    ]);
  });

  it('gives a third card to a type only after every other type has two', () => {
    // Measured live 2026-12-06: the home row painted three cookware sets in its
    // first twelve cards. The cause was the overflow pass resuming in type
    // order once two thin buckets ran dry (bedding and blenders held one item
    // each), so the deepest bucket backfilled the head.
    //
    // Twelve cards cannot be 2-per-type here: only four types hold three or
    // more items. Three is therefore correct — a fourth card for cookware while
    // air fryers still had stock is what regressed.
    const row = [
      ...shelf({ prefix: 'ck', name: 'Cookware Set' }, 6),
      ...shelf({ prefix: 'af', name: 'Air Fryer' }, 4),
      ...shelf({ prefix: 'vac', name: 'Robot Vacuum' }, 4),
      ...shelf({ prefix: 'bed', name: 'Bedding Set' }, 3),
      product('blend-1', 'Countertop Blender'),
      product('bat-1', 'AA Batteries 8 Pack'),
    ];

    const diversified = diversifyRow(row);
    expect(diversified).toHaveLength(row.length);

    const head = diversified.slice(0, 12);
    const counts = new Map<string, number>();
    for (const item of head) {
      const type = resolveProductType(item);
      const before = counts.get(type) ?? 0;
      counts.set(type, before + 1);
      if (before < DEFAULT_MAX_PER_TYPE) continue;

      // This card is over the cap, so no type with unused stock may still be
      // under it.
      const undersupplied = [...new Set(row.map(resolveProductType))].filter(
        (other) =>
          other !== type &&
          (counts.get(other) ?? 0) < DEFAULT_MAX_PER_TYPE &&
          row.filter((item) => resolveProductType(item) === other).length >
            (counts.get(other) ?? 0)
      );
      expect(undersupplied).toEqual([]);
    }

    expect(rowDiversityStats(head).maxPerTypeInHead).toBeLessThanOrEqual(3);
    expect(rowDiversityStats(head).distinctTypes).toBeGreaterThanOrEqual(5);
  });

  it('respects an injected type resolver', () => {
    const row = [product('a', 'Thing A'), product('b', 'Thing B'), product('c', 'Thing C')];
    expect(diversifyRow(row, { maxPerType: 1, typeOf: (item) => item.id }).map((i) => i.id)).toEqual(
      ['a', 'b', 'c']
    );
  });

  it('handles empty input without throwing', () => {
    expect(diversifyRow([])).toEqual([]);
    expect(rowDiversityStats([]).distinctTypes).toBe(0);
  });
});

describe('rowDiversityStats', () => {
  it('reports how badly a row is dominated by one type', () => {
    const broken = rowDiversityStats(headphones(12));
    expect(broken.distinctTypes).toBe(1);
    expect(broken.maxPerTypeInHead).toBe(12);

    const fixed = rowDiversityStats(diversifyRow(mixed()));
    expect(fixed.maxPerTypeInHead).toBeLessThanOrEqual(DEFAULT_MAX_PER_TYPE);
    expect(fixed.distinctTypes).toBeGreaterThan(4);
  });
});
