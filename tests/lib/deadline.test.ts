import { describe, it, expect } from 'vitest';
import { withinDeadline } from '@/lib/deadline';

describe('withinDeadline', () => {
  it('returns the value and reports no fallback when the work is quick', async () => {
    const outcome = await withinDeadline(Promise.resolve('lead'), 'catalog', 1_000);
    expect(outcome).toEqual({ value: 'lead', fellBack: false });
  });

  it('returns the fallback when the work outlives the budget', async () => {
    // Regression: a store round-trip that never settles used to hang the whole
    // /api/trending request (502 at the platform ceiling, 2026-12-07). Optional
    // work must lose to the deadline.
    const never = new Promise<string>(() => {});
    const outcome = await withinDeadline(never, 'catalog', 10);
    expect(outcome).toEqual({ value: 'catalog', fellBack: true });
  });

  it('treats an exhausted budget as an immediate fallback', async () => {
    const outcome = await withinDeadline(Promise.resolve('lead'), 'catalog', 0);
    expect(outcome).toEqual({ value: 'catalog', fellBack: true });
  });

  it('swallows a rejection instead of failing the request', async () => {
    const outcome = await withinDeadline(Promise.reject(new Error('blobs down')), 'catalog', 1_000);
    expect(outcome).toEqual({ value: 'catalog', fellBack: true });
  });

  it('clears its timer so a resolved call does not stay pending', async () => {
    // A leaked timeout keeps the invocation alive after the response is sent.
    // `withinDeadline` must return as soon as the work wins, not when the budget
    // would have expired.
    const startedAt = Date.now();
    const outcome = await withinDeadline(Promise.resolve(42), 0, 60_000);
    expect(outcome).toEqual({ value: 42, fellBack: false });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });
});
