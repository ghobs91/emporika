// ── Refresh bus ────────────────────────────────────────────────────────
//
// Pull-to-refresh fires every section that registered itself, and the gesture
// must always end. That makes three properties load-bearing: unregistering
// stops calls, one broken section cannot fail the batch, and a section that
// never resolves cannot hang the indicator.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  clearRefreshersForTests,
  refreshAllSections,
  refresherCount,
  registerRefresher,
} from '@/lib/refresh-bus';

beforeEach(() => {
  clearRefreshersForTests();
});

describe('registerRefresher', () => {
  it('runs every registered section', async () => {
    const calls = vi.fn();
    registerRefresher(() => {
      calls('popular');
    });
    registerRefresher(async () => {
      calls('deals');
    });

    await refreshAllSections();

    expect(calls).toHaveBeenCalledTimes(2);
    expect(calls).toHaveBeenCalledWith('popular');
    expect(calls).toHaveBeenCalledWith('deals');
  });

  it('stops calling a section that unregistered', async () => {
    const calls = vi.fn();
    const unregister = registerRefresher(calls);

    expect(refresherCount()).toBe(1);
    unregister();
    expect(refresherCount()).toBe(0);

    await refreshAllSections();
    expect(calls).not.toHaveBeenCalled();
  });

  it('is idempotent when the same function is unregistered twice', async () => {
    const calls = vi.fn();
    const unregister = registerRefresher(calls);
    unregister();
    unregister();

    await refreshAllSections();
    expect(calls).not.toHaveBeenCalled();
  });
});

describe('refreshAllSections', () => {
  it('does not fail the batch when one section rejects', async () => {
    const calls = vi.fn();
    registerRefresher(() => {
      throw new Error('deals route is down');
    });
    registerRefresher(calls);

    await expect(refreshAllSections()).resolves.toBeUndefined();
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('gives up on a section that never settles', async () => {
    const never = new Promise<void>(() => {
      // Deliberately never resolves: a hanging retailer request.
    });
    registerRefresher(() => never);

    const startedAt = Date.now();
    await expect(refreshAllSections(20)).resolves.toBeUndefined();
    // The timeout is what ends the gesture; without it the indicator spins
    // until the tab is closed.
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it('resolves immediately when no section registered', async () => {
    await expect(refreshAllSections()).resolves.toBeUndefined();
  });
});
