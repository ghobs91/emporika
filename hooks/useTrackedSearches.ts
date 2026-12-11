'use client';

// ── useTrackedSearches ─────────────────────────────────────────────────
//
// Thin binding over the tracked-search store. Every component that reads the
// rows (the home-page section, the results-page toggle) shares one snapshot,
// so tracking on the results page immediately re-renders the home page row
// without a reload.

import { useCallback, useSyncExternalStore } from 'react';
import {
  editTracked,
  getTrackedSearchesServerSnapshot,
  getTrackedSearchesSnapshot,
  renameTracked,
  saveTrackedSnapshot,
  subscribeTrackedSearches,
  trackSearch,
  untrackSearch,
  type TrackedSearch,
} from '@/lib/tracked-searches';
import type { SearchUrlState } from '@/lib/search-url';
import type { UnifiedProduct } from '@/types/unified';

export interface UseTrackedSearches {
  searches: TrackedSearch[];
  isTracked: (id: string) => boolean;
  track: (state: SearchUrlState, items: UnifiedProduct[]) => TrackedSearch[];
  untrack: (id: string) => TrackedSearch[];
  rename: (id: string, label: string | undefined) => TrackedSearch[];
  edit: (
    id: string,
    state: SearchUrlState,
    label?: string
  ) => TrackedSearch[];
  saveSnapshot: (id: string, fresh: UnifiedProduct[]) => TrackedSearch[];
}

export function useTrackedSearches(): UseTrackedSearches {
  const searches = useSyncExternalStore(
    subscribeTrackedSearches,
    getTrackedSearchesSnapshot,
    getTrackedSearchesServerSnapshot
  );

  const isTracked = useCallback(
    (id: string) => searches.some((entry) => entry.id === id),
    [searches]
  );

  return {
    searches,
    isTracked,
    track: trackSearch,
    untrack: untrackSearch,
    rename: renameTracked,
    edit: editTracked,
    saveSnapshot: saveTrackedSnapshot,
  };
}
