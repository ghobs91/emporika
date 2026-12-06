import { describe, expect, it } from 'vitest';
import { isExpired, relativeTime, saleComparisonPrice, saleLabel, timeLeft } from '@/lib/sale-label';
import type { SaleSignal } from '@/types/unified';

const NOW = new Date('2026-12-02T18:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function sale(overrides: Partial<SaleSignal> = {}): SaleSignal {
  return {
    kind: 'deal-feed',
    label: 'Hot deal',
    declaredBy: 'slickdeals',
    evidence: 'syndication-feed',
    ...overrides,
  };
}

describe('relativeTime', () => {
  it('formats minutes, hours and days', () => {
    expect(relativeTime(at(-30_000), NOW)).toBe('just now');
    expect(relativeTime(at(-12 * MINUTE), NOW)).toBe('12m ago');
    expect(relativeTime(at(-3 * HOUR), NOW)).toBe('3h ago');
    expect(relativeTime(at(-2 * DAY), NOW)).toBe('2d ago');
  });

  it('falls back to a date once the post is a week old', () => {
    expect(relativeTime(at(-10 * DAY), NOW)).toBe('Nov 22');
  });

  it('returns undefined when the source published no date', () => {
    expect(relativeTime(undefined, NOW)).toBeUndefined();
    expect(relativeTime('not-a-date', NOW)).toBeUndefined();
  });
});

describe('timeLeft', () => {
  it('formats the remaining time', () => {
    expect(timeLeft(at(45 * MINUTE), NOW)).toBe('ends in 45m');
    expect(timeLeft(at(6 * HOUR), NOW)).toBe('ends in 6h');
    expect(timeLeft(at(2 * DAY), NOW)).toBe('ends in 2d');
  });

  it('returns undefined once the promotion has ended', () => {
    expect(timeLeft(at(-MINUTE), NOW)).toBeUndefined();
    expect(timeLeft(at(0), NOW)).toBeUndefined();
    expect(timeLeft(undefined, NOW)).toBeUndefined();
  });
});

describe('isExpired', () => {
  it('is true only for a past end time', () => {
    expect(isExpired(at(-MINUTE), NOW)).toBe(true);
    expect(isExpired(at(MINUTE), NOW)).toBe(false);
    expect(isExpired(undefined, NOW)).toBe(false);
  });
});

describe('labels and comparison price', () => {
  it('prefers the merchant wording over the generic kind label', () => {
    expect(saleLabel(sale({ label: 'Rollback' }))).toBe('Rollback');
    expect(saleLabel(sale({ label: undefined }))).toBe('Deal');
    expect(saleLabel(sale({ kind: 'clearance', label: undefined }))).toBe('Clearance');
  });

  it('strikes through the merchant-declared was price, not the list price', () => {
    expect(saleComparisonPrice({ originalPrice: 120, sale: sale({ wasPrice: 100 }) })).toBe(100);
    expect(saleComparisonPrice({ originalPrice: 120 })).toBe(120);
    expect(saleComparisonPrice({})).toBeUndefined();
  });
});
