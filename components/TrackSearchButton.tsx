'use client';

// ── Track search toggle ────────────────────────────────────────────────
//
// The results page is where intent becomes concrete (query + "under $350" +
// "on sale"), so it is also where the shopper can say "keep this". One click
// snapshots the current matches and the state that produced them; the home
// page then keeps that row current.
//
// The state is the same `SearchUrlState` the URL carries, so the toggle is a
// function of the URL: narrowing a filter makes it "untracked" again, and the
// old entry stays exactly as it was rather than silently redefining itself.

import { useMemo } from 'react';
import { Bell, BellRing } from 'lucide-react';
import { useTrackedSearches } from '@/hooks/useTrackedSearches';
import { buildSearchUrl, type SearchUrlState } from '@/lib/search-url';
import { trackedSearchLabel } from '@/lib/tracked-searches';
import type { UnifiedProduct } from '@/types/unified';

interface TrackSearchButtonProps {
  state: SearchUrlState;
  /** The matches currently on screen — the first snapshot of the row. */
  items: UnifiedProduct[];
  disabled?: boolean;
}

export default function TrackSearchButton({
  state,
  items,
  disabled,
}: TrackSearchButtonProps) {
  const { searches, track, untrack } = useTrackedSearches();

  const id = useMemo(
    () => buildSearchUrl({ ...state, query: state.query.trim() }),
    [state]
  );
  const existing = searches.find((entry) => entry.id === id);
  const label = trackedSearchLabel(existing ?? { query: state.query, filters: state.filters });

  const cannotTrack = disabled || state.query.trim().length === 0;

  return (
    <button
      type="button"
      onClick={() => {
        if (existing) untrack(existing.id);
        else track(state, items);
      }}
      disabled={cannotTrack && !existing}
      aria-pressed={Boolean(existing)}
      title={
        existing
          ? `Stop showing “${label}” on your home page`
          : `Show the latest matches for “${label}” on your home page`
      }
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        existing
          ? 'border-emerald-500/60 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/20'
          : 'border-gray-200 bg-white text-gray-700 hover:border-gray-400 dark:border-[#4a4a4a] dark:bg-[#232323] dark:text-gray-100 dark:hover:border-gray-400'
      }`}
    >
      {existing ? (
        <BellRing size={14} aria-hidden="true" />
      ) : (
        <Bell size={14} aria-hidden="true" />
      )}
      <span className="hidden sm:inline">{existing ? 'Tracking' : 'Track search'}</span>
      <span className="sr-only sm:hidden">
        {existing ? 'Stop tracking this search' : 'Track this search'}
      </span>
    </button>
  );
}
