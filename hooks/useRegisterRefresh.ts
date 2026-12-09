'use client';

// ── useRegisterRefresh ─────────────────────────────────────────────────
//
// Registers the *latest* refresher for a section for as long as it is mounted.
//
// The registration effect must run once (an effect keyed on the callback would
// unregister/re-register on every render, racing the gesture), while the bus
// must always call the newest closure — otherwise a refresher that captured
// last render's filters keeps re-fetching yesterday's page.

import { useEffect, useRef } from 'react';
import { registerRefresher, type Refresher } from '@/lib/refresh-bus';

export function useRegisterRefresh(refresher: Refresher): void {
  const latest = useRef(refresher);

  useEffect(() => {
    latest.current = refresher;
  }, [refresher]);

  useEffect(() => registerRefresher(() => latest.current()), []);
}
