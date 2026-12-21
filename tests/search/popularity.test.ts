import { describe, it, expect } from 'vitest';
import { orderByPopularity } from '@/lib/popularity';

type Row = { id: string; reviewCount?: number | null; rating?: number | null };

describe('orderByPopularity', () => {
  it('keeps the input order when no product publishes a review count', () => {
    const rows: Row[] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(orderByPopularity(rows, (row) => row).map((row) => row.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('treats a published zero-review count as reviewed', () => {
    const rows: Row[] = [
      { id: 'zero', reviewCount: 0, rating: 5 },
      { id: 'ten', reviewCount: 10, rating: 3 },
    ];
    // If zero were treated as unknown, the input order would have been kept.
    expect(orderByPopularity(rows, (row) => row).map((row) => row.id)).toEqual([
      'ten',
      'zero',
    ]);
  });

  it('distributes unreviewed products through the reviewed ordering', () => {
    const rows: Row[] = [
      { id: 'unknown-1' },
      { id: 'reviewed-1', reviewCount: 900, rating: 4.8 },
      { id: 'reviewed-2', reviewCount: 500, rating: 4.9 },
      { id: 'unknown-2' },
      { id: 'reviewed-3', reviewCount: 100, rating: 4.1 },
      { id: 'unknown-3' },
    ];
    expect(orderByPopularity(rows, (row) => row).map((row) => row.id)).toEqual([
      'reviewed-1',
      'unknown-1',
      'reviewed-2',
      'unknown-2',
      'reviewed-3',
      'unknown-3',
    ]);
  });

  it('places a lone unreviewed product near the middle of ten reviewed ones', () => {
    const rows: Row[] = [
      ...Array.from({ length: 10 }, (_, index) => ({
        id: `reviewed-${index + 1}`,
        reviewCount: 1000 - index,
      })),
      { id: 'unknown' },
    ];
    const ordered = orderByPopularity(rows, (row) => row).map((row) => row.id);
    expect(ordered[0]).toBe('reviewed-1');
    expect(ordered.indexOf('unknown')).toBeGreaterThan(0);
    expect(ordered.indexOf('unknown')).toBeLessThan(ordered.length - 1);
  });
});
